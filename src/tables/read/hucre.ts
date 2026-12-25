// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Reads XLS, XLSB and ODS with hucre.

import { strFromU8, strToU8, zipSync } from 'fflate';
import type { CellValue as HucreValue, Sheet, Workbook } from 'hucre/xlsx' with {
  'resolution-mode': 'import',
};

import { durationCell, excelCell, spreadsheetNumber, toCell } from '../cellText';
import { MAX_GRID_CELLS } from '../limits';
import type { Cell, TableSource } from '../types';
import {
  countXlsbCells,
  countXlsbTexts,
  createCounter,
  decodeEntities,
  readEntries,
  ReadError,
  type ReadLimits,
  readRecordHeader,
} from './guard';
import { hasWorksheet, readWorkbookParts } from './parts';
import { type NamedSheet, SparseSheet, WorkbookSource } from './sparseSheet';

function toSource(
  workbook: Workbook,
  isHidden: (sheet: Sheet) => boolean,
  readCell: (value: HucreValue, formula: string | undefined) => Cell,
): WorkbookSource {
  const shown = workbook.sheets
    .filter((sheet) => !isHidden(sheet))
    .map((sheet): NamedSheet => {
      const cells = new SparseSheet();
      sheet.rows.forEach((row, rowIndex) => {
        row.forEach((value, column) => {
          const formula = sheet.cells?.get(`${rowIndex},${column}`)?.formula;
          if (value !== null || formula !== undefined) {
            cells.set(rowIndex, column, readCell(value, formula));
          }
        });
      });
      cells.clearMerged(sheet.merges ?? []);
      return { name: sheet.name, cells };
    });
  return new WorkbookSource(shown, workbook.sheets.length - shown.length);
}

function isExcelHidden(sheet: Sheet): boolean {
  return sheet.hidden === true || sheet.veryHidden === true;
}

/** An XLS sheet has at most 65,536 rows and 256 columns, so hucre can keep its empty cells. */
export async function openXls(bytes: Uint8Array, limits: ReadLimits): Promise<TableSource> {
  const { readXls } = await import('hucre/xlsx');
  const workbook = await readXls(bytes);
  const addCells = createCounter(limits.cells);
  for (const sheet of workbook.sheets) {
    for (const row of sheet.rows) {
      addCells(row.reduce<number>((count, value) => (value === null ? count : count + 1), 0));
    }
  }
  return toSource(workbook, isExcelHidden, (value) => excelCell(value));
}

// Record types of the workbook, [MS-XLSB] 2.3.
const WORKBOOK_PROPERTIES = 153;
const SHEET_RECORD = 156;

/** What hucre does not tell: the date system, and the ID of the link to each sheet. */
function readXlsbWorkbook(bytes: Uint8Array): { date1904: boolean; sheetLinks: string[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf16 = new TextDecoder('utf-16le');
  const sheetLinks: string[] = [];
  let date1904 = false;
  let at = 0;
  while (at < bytes.length) {
    const { type, size, dataStart } = readRecordHeader(bytes, at);
    if (type === WORKBOOK_PROPERTIES) {
      date1904 = (view.getUint32(dataStart, true) & 1) !== 0;
    } else if (type === SHEET_RECORD) {
      // The state and the number of the sheet (4 bytes each), then the length of the ID.
      const length = view.getUint32(dataStart + 8, true);
      const start = dataStart + 12;
      sheetLinks.push(utf16.decode(bytes.subarray(start, start + 2 * length)));
    }
    at = dataStart + size;
  }
  return { date1904, sheetLinks };
}

/** Call `checkZip` first. */
export async function openXlsb(bytes: Uint8Array, limits: ReadLimits): Promise<TableSource> {
  const { readXlsb } = await import('hucre/xlsx');
  const { workbookPath, links, entries } = readWorkbookParts(
    bytes,
    'xl/workbook.bin',
    createCounter(limits.partBytes),
  );
  // The parts can have any path in the file, so `checkZip` may not have seen all of them.
  const addCells = createCounter(limits.cells);
  const addRows = createCounter(limits.rows);
  const addTexts = createCounter(limits.cells);
  const addGrid = createCounter(MAX_GRID_CELLS);
  const partsOf = (wanted: string): Uint8Array[] => {
    const paths = links.filter(({ type }) => type === wanted).map(({ target }) => target);
    return [...new Set(paths)].map((path) => entries.get(path) ?? new Uint8Array());
  };
  partsOf('worksheet').forEach((part) => {
    countXlsbCells(addCells, addRows, addGrid)(part);
  });
  partsOf('sharedStrings').forEach((part) => {
    countXlsbTexts(addTexts)(part);
  });
  const { date1904, sheetLinks } = readXlsbWorkbook(entries.get(workbookPath) ?? new Uint8Array());
  const isTable = sheetLinks.map((id) => hasWorksheet(links, id));
  const workbook = await readXlsb(zipSync(Object.fromEntries(entries), { level: 0 }));
  const sheets = workbook.sheets.filter((_, index) => isTable[index]);
  return toSource({ ...workbook, sheets }, isExcelHidden, (value) => excelCell(value, date1904));
}

/** hucre does not say which sheets of an ODS file are hidden. */
function hiddenOdsSheets(xml: string): Set<string> {
  const hiddenStyles = new Set<string>();
  for (const [, style = '', properties = ''] of xml.matchAll(
    /<style:style(\s[^<>]*)>\s*<style:table-properties(\s[^<>]*)>/g,
  )) {
    if (/\stable:display="false"/.test(properties)) {
      hiddenStyles.add(/\sstyle:name="([^"]*)"/.exec(style)?.[1] ?? '');
    }
  }
  const names = new Set<string>();
  for (const [, table = ''] of xml.matchAll(/<table:table(\s[^<>]*)>/g)) {
    const style = /\stable:style-name="([^"]*)"/.exec(table)?.[1];
    if (style !== undefined && hiddenStyles.has(style)) {
      names.add(decodeEntities(/\stable:name="([^"]*)"/.exec(table)?.[1] ?? ''));
    }
  }
  return names;
}

/** hucre gives a time as text. This character (private use) before it says that it is no other text. */
const TIME_MARK = '\u{E000}';

/** 'PT13H30M00S', '-PT30M' or 'P1DT2H' */
function odsTime(text: string): Cell | undefined {
  const match = /^(-?)P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const [days = 0, hours = 0, minutes = 0, seconds = 0] = match
    .slice(2)
    .map((part: string | undefined) => Number((part ?? '0').replace(',', '.')));
  const total = ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
  return durationCell((match[1] === '-' ? -1000 : 1000) * total);
}

function odsCell(value: HucreValue, formula: string | undefined): Cell {
  if (value === null && formula !== undefined) {
    return { text: `=${formula}`, kind: 'text', formula };
  }
  let cell = typeof value === 'number' ? spreadsheetNumber(value) : toCell(value);
  if (typeof value === 'string' && value.startsWith(TIME_MARK)) {
    const time = value.slice(TIME_MARK.length);
    cell = odsTime(time) ?? toCell(time);
  }
  return formula === undefined ? cell : { ...cell, formula };
}

/**
 * hucre knows only the usual namespace prefixes. With other ones, it would show an empty table or
 * leave out the texts.
 */
function hasUsualPrefixes(xml: string): boolean {
  const namespaces = xml.matchAll(
    /\sxmlns:([\w.-]+)\s*=\s*["']urn:oasis:names:tc:opendocument:xmlns:(table|office|text):1\.0["']/g,
  );
  return (
    /<table:table[\s/>]/.test(xml) && [...namespaces].every(([, prefix, name]) => prefix === name)
  );
}

/** Call `checkZip` first. */
export async function openOds(bytes: Uint8Array, limits: ReadLimits): Promise<TableSource> {
  const { readOds } = await import('hucre/ods');
  const entries = readEntries(
    bytes,
    (name) => ['mimetype', 'content.xml', 'META-INF/manifest.xml'].includes(name),
    createCounter(limits.partBytes),
  );
  const manifest = strFromU8(entries.get('META-INF/manifest.xml') ?? new Uint8Array());
  if (/<(?:[\w.-]+:)?encryption-data[\s>]/.test(manifest)) {
    throw new ReadError('password');
  }
  const mimetype = entries.get('mimetype');
  const content = entries.get('content.xml');
  if (mimetype === undefined || content === undefined) {
    throw new ReadError('damaged');
  }
  // hucre does not look into groups of rows, so their rows would be missing.
  const xml = new TextDecoder()
    .decode(content)
    .replace(/<\/?table:table-(?:header-rows|row-group|rows)(?:\s[^<>]*)?>/g, '')
    .replace(/\soffice:time-value\s*=\s*["']/g, (start) => start + TIME_MARK);
  if (!hasUsualPrefixes(xml)) {
    throw new ReadError('damaged');
  }
  const workbook = await readOds(
    zipSync({ mimetype, 'content.xml': strToU8(xml) }, { level: 0 }),
    // `checkZip` has counted what hucre really keeps. Its own limit refuses a value in XFD1048576.
    { maxTotalCells: Infinity },
  );
  const hidden = hiddenOdsSheets(xml);
  return toSource(workbook, (sheet) => hidden.has(sheet.name), odsCell);
}
