// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Reads XLSX and XLSM with ExcelJS. ExcelJS gets a small file with only the parts that we show: this
// saves memory, and unusual drawings, comments or names of sheets cannot stop it.
//
// Security: NEVER use `stream.xlsx.WorkbookReader` of ExcelJS or its package `unzipper`. That version
// has a hole (GHSA-2756-j7rr-9464): a prepared ZIP file can write files outside of the target folder.
// `workbook.xlsx.load` does not use it. ESLint checks the imports.

import { Workbook } from 'exceljs';
import type { CellValue } from 'exceljs';
import { strToU8, zipSync } from 'fflate';

import { durationCell, excelCell } from '../cellText';
import { MAX_COLUMNS, MAX_SHOWN_ROWS } from '../limits';
import type { Cell, TableSource } from '../types';
import {
  attribute,
  countXlsxCells,
  countXlsxTexts,
  createCounter,
  decodeEntities,
  ReadError,
  type ReadLimits,
} from './guard';
import { hasWorksheet, readWorkbookParts, type WorkbookParts } from './parts';
import { columnNumber, moveFormula } from './sharedFormula';
import { type MergedRange, type NamedSheet, SparseSheet, WorkbookSource } from './sparseSheet';

/** All parts of a sheet that ExcelJS knows, but not the rows. Some make one object per cell. */
const IGNORED_NODES = [
  'sheetPr',
  'dimension',
  'sheetViews',
  'sheetFormatPr',
  'cols',
  'autoFilter',
  'mergeCells',
  'rowBreaks',
  'hyperlinks',
  'pageMargins',
  'dataValidations',
  'pageSetup',
  'headerFooter',
  'printOptions',
  'picture',
  'drawing',
  'sheetProtection',
  'tableParts',
  'conditionalFormatting',
  'extLst',
];

/** ExcelJS drops an empty formula result. This character (private use) keeps its place. */
const EMPTY_RESULT = '\u{E000}';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The start of the number format of a duration: hours that do not stop at 24. */
const DURATION_FORMAT = '[h]';

/** What ExcelJS has read, before it makes a cell object with styles for each cell. */
interface ParsedCell {
  address?: string;
  value?: CellValue;
  formula?: string;
  sharedFormula?: string; // address of the first cell with this formula
  result?: CellValue;
  style?: { numFmt?: string };
}

interface ParsedWorkbook {
  sheets: { id: number; name: string; state?: string; rId?: string }[];
  worksheets: { id?: number; rows: { number: number; cells: ParsedCell[] }[] }[];
  properties?: { date1904?: boolean };
}

function decodeText(bytes: Uint8Array | undefined): string {
  return new TextDecoder().decode(bytes);
}

/** ExcelJS does not know tags with a namespace prefix, for example `<x:row>`. */
function withoutPrefix(xml: string): string {
  const prefix = /<([\w.-]+):(?:worksheet|workbook|sst|styleSheet)[\s>]/.exec(xml)?.[1];
  return prefix === undefined
    ? xml
    : xml.replaceAll(`<${prefix}:`, '<').replaceAll(`</${prefix}:`, '</');
}

/** Removes all nodes with this name. A pattern would search from each start to the end of the file. */
function withoutNodes(xml: string, name: string): string {
  const kept: string[] = [];
  let from = 0;
  for (;;) {
    const start = xml.indexOf(`<${name}`, from);
    if (start < 0) {
      break;
    }
    kept.push(xml.slice(from, start));
    const tagEnd = xml.indexOf('>', start);
    const close = `</${name}>`;
    const end = xml[tagEnd - 1] === '/' ? tagEnd + 1 : xml.indexOf(close, start) + close.length;
    if (tagEnd < 0 || end <= start) {
      throw new ReadError('damaged');
    }
    from = end;
  }
  return from === 0 ? xml : kept.join('') + xml.slice(from);
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** ExcelJS leaves out CDATA. The patterns of this file do not know comments. */
function withPlainText(xml: string): string {
  const kept: string[] = [];
  let from = 0;
  let start = xml.indexOf('<!');
  while (start >= 0) {
    const [open, close] = xml.startsWith('<!--', start) ? ['<!--', '-->'] : ['<![CDATA[', ']]>'];
    if (!xml.startsWith(open, start)) {
      start = xml.indexOf('<!', start + 2);
      continue;
    }
    const end = xml.indexOf(close, start + open.length);
    if (end < 0) {
      throw new ReadError('damaged');
    }
    kept.push(xml.slice(from, start));
    if (open !== '<!--') {
      kept.push(escapeXml(xml.slice(start + open.length, end)));
    }
    from = end + close.length;
    start = xml.indexOf('<!', from);
  }
  return from === 0 ? xml : kept.join('') + xml.slice(from);
}

function prepareXml(xml: string): string {
  return withPlainText(withoutPrefix(xml));
}

function prepareWorkbook(xml: string): string {
  return withoutNodes(prepareXml(xml), 'definedNames').replace(/<sheet\s[^<>]*>/g, (tag) =>
    tag.replace(/\s[\w.-]+:id\s*=/, ' r:id='),
  );
}

/**
 * ExcelJS takes a number for a date when its format has a letter like d or m. It leaves out text in
 * quotes, but not one letter after \, _ or *.
 */
function prepareStyles(xml: string): string {
  return prepareXml(xml).replace(
    /\sformatCode\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
    (_all, inDouble: string | undefined, inSingle: string | undefined) => {
      const format = decodeEntities(inDouble ?? inSingle ?? '').replace(/"[^"]*"|[\\_*]./gsu, '');
      const shown = /\[(?:h+|m+|s+)\]/i.test(format) ? DURATION_FORMAT : format || '0';
      return ` formatCode="${escapeXml(shown)}"`;
    },
  );
}

function prepareSheet(xml: string): string {
  let isText = false;
  let hasFormula = false;
  return withoutNodes(prepareXml(xml), 'rPh').replace(
    /<([cfv])(?=[\s/>])([^<>]*)>([^<]*)/g,
    (all, name: string, attributes: string, text: string) => {
      if (name === 'f') {
        hasFormula = true;
        return all;
      }
      if (name === 'v') {
        if (!isText) {
          return all;
        }
        const isClosed = attributes.endsWith('/');
        if (hasFormula && (isClosed || text === '')) {
          return `<v>${EMPTY_RESULT}${isClosed ? '</v>' : ''}`;
        }
        // ExcelJS decodes this text a second time.
        return `<v${attributes}>${text.replace(/&(?:amp|#0*38|#x0*26);/gi, '&amp;amp;')}`;
      }
      const type = attribute(attributes, 't') ?? 'n';
      isText = type === 'str' || type === 'd';
      hasFormula = false;
      if (!['str', 'e', 'b', 'd'].includes(type)) {
        return all;
      }
      // With a date style, ExcelJS makes a date of every result, also of a text or an error.
      // It reads an ISO date (type d) as a number: 2026-01-02 would be 2026.
      const changed = attributes
        .replace(/\ss\s*=\s*["']\d+["']/, '')
        .replace(/\st\s*=\s*["']d["']/, ' t="str"');
      return `<c${changed}>${text}`;
    },
  );
}

/** 'B3' -> row 2, column 1 */
function parseAddress(address: string): { row: number; column: number } {
  const match = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(address);
  const column = columnNumber(match?.[1] ?? '');
  const row = Number(match?.[2]);
  if (match === null || row < 1 || row > MAX_SHOWN_ROWS || column > MAX_COLUMNS) {
    throw new Error(`Invalid cell address: ${address}`);
  }
  return { row: row - 1, column: column - 1 };
}

function mergedRanges(xml: string): MergedRange[] {
  return [...xml.matchAll(/<(?:[\w.-]+:)?mergeCell\s[^<>]*>/g)].map(([tag]) => {
    const [start = '', end = start] = (attribute(tag, 'ref') ?? '').split(':');
    const from = parseAddress(start);
    const to = parseAddress(end);
    return { startRow: from.row, startCol: from.column, endRow: to.row, endCol: to.column };
  });
}

/** ExcelJS puts all days from 1900-01-01 to 1900-02-28 one day too early. */
function fixDate(value: CellValue | undefined, date1904: boolean): CellValue | undefined {
  if (value instanceof Date && !date1904) {
    const time = value.getTime();
    if (time >= Date.UTC(1899, 11, 31) && time < Date.UTC(1900, 1, 28)) {
      return new Date(time + DAY_MS);
    }
  }
  return value;
}

/** ExcelJS gives a duration as a number of days, or as a date after day 0. */
function toDuration(value: CellValue | undefined, date1904: boolean): Cell | undefined {
  if (value instanceof Date) {
    const dayZero = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    return durationCell(value.getTime() - dayZero);
  }
  return typeof value === 'number' ? durationCell(value * DAY_MS) : undefined;
}

function toTableCell(cell: ParsedCell, formula: string | undefined, date1904: boolean): Cell {
  const isDuration = cell.style?.numFmt?.startsWith(DURATION_FORMAT) === true;
  const convert = (value: CellValue): Cell =>
    (isDuration ? toDuration(value, date1904) : undefined) ??
    excelCell(fixDate(value, date1904) ?? null, date1904);
  const { result } = cell;
  if (formula === undefined && result === undefined) {
    return convert(cell.value ?? null);
  }
  let shown: Cell;
  if (result === EMPTY_RESULT) {
    shown = { text: '', kind: 'empty' };
  } else if (result === undefined) {
    shown = { text: `=${formula ?? ''}`, kind: 'text' };
  } else {
    shown = convert(result);
  }
  return formula === undefined ? shown : { ...shown, formula };
}

function readSheet(
  rows: ParsedWorkbook['worksheets'][number]['rows'],
  date1904: boolean,
): SparseSheet {
  const sheet = new SparseSheet();
  const masters = new Map<string, { formula: string; row: number; column: number }>();
  let previousRow = -1;
  for (const { number, cells } of rows) {
    // Rows and cells without a number follow the one before.
    let row = Number.isNaN(number) ? previousRow + 1 : number - 1;
    let column = -1;
    for (const cell of cells) {
      if (cell.address === undefined) {
        column++;
      } else {
        ({ row, column } = parseAddress(cell.address));
      }
      let { formula } = cell;
      if (formula !== undefined && cell.address !== undefined) {
        masters.set(cell.address, { formula, row, column });
      }
      const master = masters.get(cell.sharedFormula ?? '');
      if (formula === undefined && master !== undefined) {
        formula = moveFormula(master.formula, row - master.row, column - master.column);
      }
      sheet.set(row, column, toTableCell(cell, formula, date1904));
    }
    previousRow = row;
  }
  return sheet;
}

async function parse(bytes: Uint8Array): Promise<ParsedWorkbook> {
  const workbook = new Workbook();
  let parsed: ParsedWorkbook | undefined;
  // `load` ends with `workbook.model = ...`. The setter of ExcelJS would copy all cells into objects
  // that need several times more memory, and it refuses names of sheets that other programs allow.
  Object.defineProperty(workbook, 'model', {
    set: (model: ParsedWorkbook) => {
      parsed = model;
    },
  });
  await workbook.xlsx.load(
    // The types of ExcelJS want their own kind of Buffer.
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) as never,
    { ignoreNodes: IGNORED_NODES },
  );
  if (parsed === undefined) {
    throw new Error('ExcelJS gave no data');
  }
  return parsed;
}

/** A small file for ExcelJS. Each part is released before the next one is made. */
function packParts(
  { workbookPath, links, entries }: WorkbookParts,
  limits: ReadLimits,
): { bytes: Uint8Array; merged: MergedRange[][] } {
  const take = (path = ''): string => {
    const text = decodeText(entries.get(path));
    entries.delete(path);
    return text;
  };
  const target = (wanted: string): string | undefined =>
    links.find(({ type }) => type === wanted)?.target;
  const strings = target('sharedStrings');
  const styles = target('styles');
  // The parts can have any path in the file, so `checkZip` may not have seen all of them.
  countXlsxTexts(createCounter(limits.cells))(entries.get(strings ?? '') ?? new Uint8Array());
  const small: Record<string, Uint8Array> = {
    'xl/workbook.xml': strToU8(prepareWorkbook(take(workbookPath))),
    // Without the list of texts, ExcelJS would show the numbers of the texts.
    'xl/sharedStrings.xml': strToU8(
      strings === undefined ? '<sst></sst>' : prepareXml(take(strings)),
    ),
  };
  if (styles !== undefined) {
    small['xl/styles.xml'] = strToU8(prepareStyles(take(styles)));
  }
  const countCells = countXlsxCells(createCounter(limits.cells), createCounter(limits.rows));
  const merged: MergedRange[][] = [];
  let newLinks = '';
  for (const link of links.filter(({ type }) => type === 'worksheet')) {
    const part = entries.get(link.target);
    if (part === undefined) {
      throw new ReadError('damaged'); // two links to the same part
    }
    countCells(part);
    const xml = take(link.target);
    merged.push(mergedRanges(xml));
    const file = `sheet${merged.length}.xml`;
    small[`xl/worksheets/${file}`] = strToU8(prepareSheet(xml));
    newLinks += `<Relationship Id="${link.id}" Target="worksheets/${file}"/>`;
  }
  small['xl/_rels/workbook.xml.rels'] = strToU8(`<Relationships>${newLinks}</Relationships>`);
  return { bytes: zipSync(small, { level: 0 }), merged };
}

/** Call `checkZip` first. */
export async function openXlsx(bytes: Uint8Array, limits: ReadLimits): Promise<TableSource> {
  const parts = readWorkbookParts(bytes, 'xl/workbook.xml', createCounter(limits.partBytes));
  const packed = packParts(parts, limits);
  const { sheets, worksheets, properties } = await parse(packed.bytes);
  const date1904 = properties?.date1904 === true;
  const shown: NamedSheet[] = [];
  let hiddenSheets = 0;
  for (const { id, name, state = 'visible', rId } of sheets) {
    if (!hasWorksheet(parts.links, rId)) {
      continue;
    }
    const index = worksheets.findIndex((worksheet) => worksheet.id === id);
    const worksheet = worksheets[index];
    if (worksheet === undefined) {
      throw new ReadError('damaged');
    }
    if (state !== 'visible') {
      hiddenSheets++;
      continue;
    }
    const cells = readSheet(worksheet.rows, date1904);
    cells.clearMerged(packed.merged[index] ?? []);
    shown.push({ name, cells });
  }
  return new WorkbookSource(shown, hiddenSheets);
}
