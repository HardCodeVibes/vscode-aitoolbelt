// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Workbook, type Worksheet } from 'exceljs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TableFormat } from '../src/tables/formats';
import { READ_LIMITS } from '../src/tables/limits';
import { checkZip, ReadError, type ReadLimits } from '../src/tables/read/guard';
import { openTable } from '../src/tables/read/open';
import type { TableSource } from '../src/tables/types';

const LAST_ROW = 1_048_575;
const LAST_COLUMN = 16_383;

afterEach(() => {
  vi.restoreAllMocks();
});

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(__dirname, 'fixtures', 'tables', name)));
}

function open(bytes: Uint8Array, format: TableFormat, limits: Partial<ReadLimits> = {}) {
  return openTable(bytes, format, { ...READ_LIMITS, ...limits });
}

/** 'opened', or the problem of the error. */
async function problem(bytes: Uint8Array, format: TableFormat, limits: Partial<ReadLimits> = {}) {
  try {
    await open(bytes, format, limits);
    return 'opened';
  } catch (error) {
    return error instanceof ReadError ? error.problem : error;
  }
}

async function texts(source: TableSource, sheet: number, rows: number[]): Promise<string[][]> {
  return (await source.rows(sheet, rows)).map((row) => row.map(({ text }) => text));
}

async function xlsx(fill: (sheet: Worksheet, workbook: Workbook) => void): Promise<Uint8Array> {
  const workbook = new Workbook();
  fill(workbook.addWorksheet('Data'), workbook);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

/** Changes the text of parts of a ZIP file. */
function change(bytes: Uint8Array, parts: Record<string, (text: string) => string>): Uint8Array {
  const entries = unzipSync(bytes);
  for (const [name, edit] of Object.entries(parts)) {
    entries[name] = strToU8(edit(strFromU8(entries[name] ?? new Uint8Array())));
  }
  return zipSync(entries);
}

const SHEET = 'xl/worksheets/sheet1.xml';

/** An XLSX file with this XML in its only sheet. */
async function xlsxWith(sheetData: string, after = ''): Promise<Uint8Array> {
  const bytes = await xlsx((sheet) => (sheet.getCell('A1').value = 1));
  return change(bytes, {
    [SHEET]: (xml) =>
      xml.replace(/<sheetData>.*<\/sheetData>/s, `<sheetData>${sheetData}</sheetData>${after}`),
  });
}

/** An XLSX file with these cells of row 1, and a number format for each one. */
function formatted(cells: [value: number, format: string][], date1904 = false) {
  return xlsx((sheet, workbook) => {
    workbook.properties.date1904 = date1904;
    cells.forEach(([value, format], index) => {
      const cell = sheet.getCell(1, index + 1);
      cell.value = value;
      cell.numFmt = format;
    });
  });
}

/** Removes entries of a ZIP file. */
function without(bytes: Uint8Array, ...names: string[]): Uint8Array {
  const entries = Object.entries(unzipSync(bytes)).filter(([name]) => !names.includes(name));
  return zipSync(Object.fromEntries(entries));
}

async function timed<T>(run: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const start = performance.now();
  const result = await run();
  return { result, ms: performance.now() - start };
}

const ODS_TYPE = 'application/vnd.oasis.opendocument.spreadsheet';

function ods(tables: string, styles = ''): Uint8Array {
  const xml = `<?xml version="1.0"?><office:document-content><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`;
  return zipSync({ mimetype: strToU8(ODS_TYPE), 'content.xml': strToU8(xml) });
}

const odsText = (text: string, attributes = ''): string =>
  `<table:table-cell office:value-type="string"${attributes}><text:p>${text}</text:p></table:table-cell>`;

describe('XLSX', () => {
  it('reads text, a date, a formula and a merged range', async () => {
    const source = await open(
      await xlsx((sheet) => {
        sheet.addRow(['Name', new Date(Date.UTC(2026, 0, 2)), { formula: 'SUM(1,2)', result: 3 }]);
        sheet.addRow(['merged', 'hidden', 'c']);
        sheet.mergeCells('A2:B2');
      }),
      'xlsx',
    );
    expect(source.info).toEqual({
      sheets: [{ name: 'Data', rows: 2, columns: 3 }],
      hiddenSheets: 0,
      fixedHeader: false,
    });
    expect(await source.rows(0, [0, 1])).toEqual([
      [
        { text: 'Name', kind: 'text' },
        { text: '2026-01-02', kind: 'date' },
        { text: '3', kind: 'number', formula: 'SUM(1,2)' },
      ],
      [
        { text: 'merged', kind: 'text' },
        { text: '', kind: 'empty' },
        { text: 'c', kind: 'text' },
      ],
    ]);
  });

  it('empties a covered cell that has a value in the file', async () => {
    const rows =
      '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1"><v>3</v></c></row>';
    const source = await open(
      await xlsxWith(rows, '<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>'),
      'xlsx',
    );
    expect(await texts(source, 0, [0])).toEqual([['1', '', '3']]);
  });

  it('keeps the formula results 0, empty text and FALSE', async () => {
    const source = await open(
      await xlsx((sheet) => {
        sheet.getCell('A1').value = { formula: 'B1-B1', result: 0 };
        sheet.getCell('B1').value = { formula: 'T(1)', result: '' };
        // The types of ExcelJS do not know this result.
        sheet.getCell('C1').value = { formula: 'NOT(1)', result: false as never };
        sheet.getCell('D1').value = { formula: 'NOW()' };
      }),
      'xlsx',
    );
    expect(await source.rows(0, [0])).toEqual([
      [
        { text: '0', kind: 'number', formula: 'B1-B1' },
        { text: '', kind: 'empty', formula: 'T(1)' },
        { text: 'FALSE', kind: 'boolean', formula: 'NOT(1)' },
        { text: '=NOW()', kind: 'text', formula: 'NOW()' },
      ],
    ]);
  });

  it('gives each cell of a shared formula its own formula', async () => {
    const source = await open(
      await xlsxWith(
        '<row r="1"><c r="B1"><f t="shared" ref="B1:B2" si="0">A1*2</f><v>2</v></c></row>' +
          '<row r="2"><c r="B2"><f t="shared" si="0"/><v>0</v></c></row>',
      ),
      'xlsx',
    );
    const rows = await source.rows(0, [0, 1]);
    expect(rows.map((row) => row[1])).toEqual([
      { text: '2', kind: 'number', formula: 'A1*2' },
      { text: '0', kind: 'number', formula: 'A2*2' },
    ]);
  });

  it('keeps a text and an error in a cell with a date format', async () => {
    const source = await open(
      await xlsx((sheet) => {
        sheet.getCell('A1').value = { formula: 'T("none")', result: 'none' };
        sheet.getCell('B1').value = { formula: '1/0', result: { error: '#DIV/0!' } };
        sheet.getRow(1).eachCell((cell) => (cell.numFmt = 'yyyy-mm-dd'));
      }),
      'xlsx',
    );
    expect(await source.rows(0, [0])).toEqual([
      [
        { text: 'none', kind: 'text', formula: 'T("none")' },
        { text: '#DIV/0!', kind: 'error', formula: '1/0' },
      ],
    ]);
  });

  it.each([false, true])('shows a time without a date, date1904: %s', async (date1904) => {
    const source = await open(
      await xlsx((sheet, workbook) => {
        workbook.properties.date1904 = date1904;
        sheet.addRow([0.5625, 0, 1.25, 40000]);
        sheet.getRow(1).eachCell((cell) => (cell.numFmt = 'yyyy-mm-dd hh:mm'));
      }),
      'xlsx',
    );
    expect(await texts(source, 0, [0])).toEqual([
      date1904
        ? ['13:30:00', '1904-01-01', '1904-01-02 06:00:00', '2013-07-07']
        : ['13:30:00', '00:00:00', '1900-01-01 06:00:00', '2009-07-06'],
    ]);
  });

  it('reads an ISO date as it is', async () => {
    const source = await open(
      await xlsxWith('<row r="1"><c r="A1" t="d"><v>2026-01-02</v></c></row>'),
      'xlsx',
    );
    expect(await texts(source, 0, [0])).toEqual([['2026-01-02']]);
  });

  it('counts hidden sheets and does not show them', async () => {
    const bytes = await xlsx((sheet, workbook) => {
      sheet.addRow([1]);
      workbook.addWorksheet('Hidden', { state: 'hidden' }).addRow([2]);
      workbook.addWorksheet('Very hidden', { state: 'veryHidden' }).addRow([3]);
      workbook.addWorksheet('Last').addRow([4]);
    });
    const source = await open(bytes, 'xlsx');
    expect(source.info.hiddenSheets).toBe(2);
    expect(source.info.sheets.map(({ name }) => name)).toEqual(['Data', 'Last']);
    expect(await texts(source, 1, [0])).toEqual([['4']]);
  });

  it('opens a sheet with one value in the last cell in under 1 s', async () => {
    const bytes = await xlsx((sheet) => (sheet.getCell('XFD1048576').value = 'end'));
    const { result: source, ms } = await timed(() => open(bytes, 'xlsx'));
    expect(ms).toBeLessThan(1000);
    expect(source.info.sheets[0]).toEqual({ name: 'Data', rows: 1_048_576, columns: 16_384 });
    const [last, empty] = await source.rows(0, [LAST_ROW, 5]);
    expect(last?.[LAST_COLUMN]).toEqual({ text: 'end', kind: 'text' });
    expect(empty).toEqual([]);
    expect(await source.search(0, 'END', true)).toEqual([LAST_ROW]);
  });

  it.each([
    [
      'a data validation over a column',
      '<dataValidations count="1"><dataValidation type="whole" sqref="A1:A1048576"><formula1>1</formula1></dataValidation></dataValidations>',
      ['1', '2'],
    ],
    [
      'a merged column',
      '<mergeCells count="1"><mergeCell ref="A1:A1048576"/></mergeCells>',
      ['1', '2'],
    ],
    [
      'a merged sheet',
      '<mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>',
      ['1'],
    ],
  ])('opens %s in under 1 s', async (_name, after, first) => {
    const bytes = await xlsxWith(
      '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row>',
      after,
    );
    const { result: source, ms } = await timed(() => open(bytes, 'xlsx'));
    expect(ms).toBeLessThan(1000);
    expect(await texts(source, 0, [0])).toEqual([first]);
  });

  it('reads tags with a namespace prefix, absolute links and other file names', async () => {
    const bytes = await xlsx((sheet) => sheet.addRow(['text', 2]));
    const entries = unzipSync(bytes);
    const addPrefix = (xml: string): string =>
      xml.replace(/<(\/?)(?=[a-zA-Z])(?![\w]+:)/g, '<$1x:').replace('xmlns=', 'xmlns:x=');
    const text = (name: string): string => strFromU8(entries[name] ?? new Uint8Array());
    const source = await open(
      zipSync({
        '_rels/.rels': entries['_rels/.rels'] ?? new Uint8Array(),
        'xl/workbook.xml': strToU8(addPrefix(text('xl/workbook.xml')).replace('r:id=', 'd3:id=')),
        'xl/_rels/workbook.xml.rels': strToU8(
          text('xl/_rels/workbook.xml.rels').replace('worksheets/sheet1.xml', '/xl/tabs/first.xml'),
        ),
        'xl/sharedStrings.xml': strToU8(addPrefix(text('xl/sharedStrings.xml'))),
        'xl/styles.xml': strToU8(addPrefix(text('xl/styles.xml'))),
        'xl/tabs/first.xml': strToU8(addPrefix(text(SHEET))),
      }),
      'xlsx',
    );
    expect(await texts(source, 0, [0])).toEqual([['text', '2']]);
  });

  it('counts cells with a prefix and in sheets with another path', async () => {
    const bytes = await xlsxWith('<row r="1"><c r="A1"/><c r="B1"/><c/></row>');
    const prefixed = change(bytes, { [SHEET]: (xml) => xml.replaceAll('<c', '<x:c') });
    expect(await problem(prefixed, 'xlsx', { cells: 2 })).toBe('tooLarge');

    const { [SHEET]: sheet = new Uint8Array(), ...entries } = unzipSync(bytes);
    const moved = change(zipSync({ ...entries, 'xl/other.xml': sheet }), {
      'xl/_rels/workbook.xml.rels': (xml) => xml.replace('worksheets/sheet1.xml', 'other.xml'),
    });
    expect(await problem(moved, 'xlsx', { cells: 3 })).toBe('opened');
    expect(await problem(moved, 'xlsx', { cells: 2 })).toBe('tooLarge');
  });

  it('counts rows without cells, with a prefix and in sheets with another path', async () => {
    const bytes = await xlsxWith('<row r="1"/><row r="2"></row><row/>');
    expect(await problem(bytes, 'xlsx', { rows: 3 })).toBe('opened');
    expect(await problem(bytes, 'xlsx', { rows: 2 })).toBe('tooLarge');
    const prefixed = change(bytes, { [SHEET]: (xml) => xml.replaceAll('<row', '<x:row') });
    expect(await problem(prefixed, 'xlsx', { rows: 2 })).toBe('tooLarge');

    const { [SHEET]: sheet = new Uint8Array(), ...entries } = unzipSync(bytes);
    const moved = change(zipSync({ ...entries, 'xl/other.xml': sheet }), {
      'xl/_rels/workbook.xml.rels': (xml) => xml.replace('worksheets/sheet1.xml', 'other.xml'),
    });
    expect(await problem(moved, 'xlsx', { rows: 3 })).toBe('opened');
    expect(await problem(moved, 'xlsx', { rows: 2 })).toBe('tooLarge');
  });

  it('counts the rows of all sheets together', async () => {
    const bytes = await xlsx((sheet, workbook) => {
      sheet.addRows([[1], [2]]);
      workbook.addWorksheet('Two').addRows([[1], [2]]);
    });
    expect(await problem(bytes, 'xlsx', { rows: 4 })).toBe('opened');
    expect(await problem(bytes, 'xlsx', { rows: 3 })).toBe('tooLarge');
  });

  it('limits the shared texts like the cells, also with another path', async () => {
    const texts = ['a', 'b', 'c'];
    const TEXTS = 'xl/sharedStrings.xml';
    const bytes = change(await xlsx((sheet) => sheet.addRow([texts[0]])), {
      [TEXTS]: (xml) =>
        xml.replace(/<si>.*<\/si>/s, texts.map((text) => `<si><t>${text}</t></si>`).join('')),
    });
    expect(await problem(bytes, 'xlsx', { cells: 3 })).toBe('opened');
    expect(await problem(bytes, 'xlsx', { cells: 2 })).toBe('tooLarge');
    const { [TEXTS]: list = new Uint8Array(), ...entries } = unzipSync(bytes);
    const moved = change(zipSync({ ...entries, 'xl/texts.xml': list }), {
      'xl/_rels/workbook.xml.rels': (xml) => xml.replace('sharedStrings.xml', 'texts.xml'),
    });
    expect(await problem(moved, 'xlsx', { cells: 3 })).toBe('opened');
    expect(await problem(moved, 'xlsx', { cells: 2 })).toBe('tooLarge');
  });

  it('reads a long shared text in CDATA', async () => {
    const text = '日'.repeat(32_000);
    const bytes = change(await xlsx((sheet) => sheet.addRow(['x'])), {
      'xl/sharedStrings.xml': (xml) => xml.replace('<t>x</t>', `<t><![CDATA[${text}]]></t>`),
    });
    // Stored without packing, so the text comes in many parts.
    const source = await open(zipSync(unzipSync(bytes), { level: 0 }), 'xlsx');
    expect(await texts(source, 0, [0])).toEqual([[text]]);
  });

  it('refuses 1,048,577 rows without cells soon', async () => {
    expect(READ_LIMITS.rows).toBe(1_048_576);
    const bytes = await xlsxWith('<row/>'.repeat(1_048_577));
    const { result, ms } = await timed(() => problem(bytes, 'xlsx'));
    expect(result).toBe('tooLarge');
    expect(ms).toBeLessThan(2000);
  });

  it('shows numbers with 15 digits like Excel, and finds the shown text', async () => {
    const source = await open(
      await xlsx((sheet) => {
        sheet.addRow([3.3000000000000003, { formula: 'A1*2', result: 6.6000000000000005 }]);
        sheet.addRow([1234567890123456]);
      }),
      'xlsx',
    );
    expect(await texts(source, 0, [0, 1])).toEqual([['3.3', '6.6'], ['1234567890123456']]);
    expect(await source.search(0, '0000003', false)).toEqual([]);
    expect(await source.search(0, '3.3', false)).toEqual([0]);
  });

  it('does not show numbers when the list of texts is missing', async () => {
    const entries = Object.entries(unzipSync(await xlsx((sheet) => sheet.addRow(['text']))));
    const kept = entries.filter(([name]) => name !== 'xl/sharedStrings.xml');
    expect(await problem(zipSync(Object.fromEntries(kept)), 'xlsx')).toBe('damaged');
  });

  it('stops at tags that never end', async () => {
    const bytes = await xlsxWith('<c t="str" <f "'.repeat(200_000));
    const { result, ms } = await timed(() => problem(bytes, 'xlsx'));
    expect(result).toBe('damaged');
    expect(ms).toBeLessThan(2000);
  });

  it('finds text and leaves out the header', async () => {
    const source = await open(
      await xlsx((sheet) => sheet.addRows([['lorem'], ['Lorem ipsum'], ['x'], ['a', 'LOREM']])),
      'xlsx',
    );
    expect(await source.search(0, 'LOREM', true)).toEqual([1, 3]);
    expect(await source.search(0, 'LOREM', false)).toEqual([0, 1, 3]);
  });
});

describe('XLSX number formats', () => {
  it('keeps a number whose format has escaped or skipped letters', async () => {
    const formats = [
      '_-* #,##0.00\\ _D_M_-',
      '#,##0.00\\ _P_t_s_-',
      '0.0\\ \\m',
      '0.0\\s',
      '0.0"m"',
      '#,##0_);[Red]\\(#,##0\\)',
      '0.00_M',
      '"\\"0.0\\d',
      '\\"0.0\\m\\"',
    ];
    const source = await open(await formatted(formats.map((format) => [1234.5, format])), 'xlsx');
    expect(await source.rows(0, [0])).toEqual([
      formats.map(() => ({ text: '1234.5', kind: 'number' })),
    ]);
  });

  it('still reads real date formats', async () => {
    const formats = [
      'yyyy\\-mm\\-dd',
      'dd/mm/yyyy;@',
      '[$-409]d\\-mmm;@',
      'dd\\.mm\\.yyyy',
      'd" de "mmmm',
      'yyyy-mm-dd',
      'mm-dd-yy', // a format without a text in the file
    ];
    const source = await open(await formatted(formats.map((format) => [46024, format])), 'xlsx');
    expect(await source.rows(0, [0])).toEqual([
      formats.map(() => ({ text: '2026-01-02', kind: 'date' })),
    ]);
  });

  it.each([false, true])('shows durations of 24 h or more, date1904: %s', async (date1904) => {
    const bytes = await formatted(
      [
        [40 / 24, '[h]:mm'],
        [8.5 / 24, '[hh]:mm:ss'],
        [100 / 24, '[h]:mm:ss'], // a format without a text in the file
        [1.5, '[mm]:ss'],
        [2, '[h]'],
        [-0.5, '[h]:mm'],
        [0, '[h]:mm'],
      ],
      date1904,
    );
    const source = await open(bytes, 'xlsx');
    expect(await source.rows(0, [0])).toEqual([
      ['40:00:00', '08:30:00', '100:00:00', '36:00:00', '48:00:00', '-12:00:00', '00:00:00'].map(
        (text) => ({ text, kind: 'date' }),
      ),
    ]);
  });

  it('shows a formula with a duration', async () => {
    const bytes = await xlsx((sheet) => {
      sheet.getCell('A1').value = { formula: 'B1*2', result: 1.25 };
      sheet.getCell('A1').numFmt = '[h]:mm';
    });
    const [[cell] = []] = await (await open(bytes, 'xlsx')).rows(0, [0]);
    expect(cell).toEqual({ text: '30:00:00', kind: 'date', formula: 'B1*2' });
  });

  it('keeps the day of 1904-01-01 in the normal date system', async () => {
    const source = await open(await formatted([[1462.5625, 'yyyy-mm-dd hh:mm']]), 'xlsx');
    expect(await texts(source, 0, [0])).toEqual([['1904-01-01 13:30:00']]);
  });
});

describe('XLSX text', () => {
  it('reads CDATA and skips comments', async () => {
    const source = await open(
      await xlsxWith(
        '<!-- <c r="Z1" t="str"><v>no</v></c> --><row r="1">' +
          '<c r="A1" t="str"><v><![CDATA[a<b & c]]></v></c>' +
          '<c r="B1"><f><![CDATA[A1<2]]></f><v><![CDATA[5]]></v></c>' +
          '<c r="C1" t="inlineStr"><is><t>x<![CDATA[<y>]]>z</t></is></c></row>',
      ),
      'xlsx',
    );
    expect(await source.rows(0, [0])).toEqual([
      [
        { text: 'a<b & c', kind: 'text' },
        { text: '5', kind: 'number', formula: 'A1<2' },
        { text: 'x<y>z', kind: 'text' },
      ],
    ]);
  });

  it('decodes a text once', async () => {
    const source = await open(
      await xlsxWith(
        '<row r="1"><c r="A1" t="str"><v>a &amp;lt;b&amp;gt; &amp;amp; &lt;</v></c>' +
          '<c r="B1" t="str"><f>X1</f><v>&#38;lt; &#x26;gt;</v></c>' +
          '<c r="C1" t="inlineStr"><is><t>&amp;lt;</t></is></c></row>',
      ),
      'xlsx',
    );
    expect(await texts(source, 0, [0])).toEqual([['a &lt;b&gt; &amp; <', '&lt; &gt;', '&lt;']]);
  });

  it('leaves out phonetic text', async () => {
    const source = await open(
      await xlsxWith(
        '<row r="1"><c r="A1" t="inlineStr"><is><t>KANJI</t><rPh sb="0" eb="1"><t>PHON</t></rPh></is></c>' +
          '<c r="B1" t="inlineStr"><is><r><t>a</t></r><r><t>b</t></r><rPh sb="0" eb="1"><t>P</t></rPh></is></c></row>',
      ),
      'xlsx',
    );
    expect(await texts(source, 0, [0])).toEqual([['KANJI', 'ab']]);
  });
});

describe('XLSX parts and limits', () => {
  it.each([
    ['many attributes', '<c' + ' t="str"'.repeat(200_000) + '<row/>'],
    ['many comments', '<!--'.repeat(300_000)],
    ['much CDATA', '<![CDATA['.repeat(300_000)],
    ['much phonetic text', '<rPh>'.repeat(300_000)],
  ])('stops soon at %s without an end', async (_name, data) => {
    const bytes = await xlsxWith(data);
    const { result, ms } = await timed(() => problem(bytes, 'xlsx'));
    expect(result).toBe('damaged');
    expect(ms).toBeLessThan(2000);
  });

  it('stops soon at names that never end', async () => {
    const bytes = change(await xlsx((sheet) => sheet.addRow([1])), {
      'xl/workbook.xml': (xml) => xml.replace('<sheets>', '<definedNames>'.repeat(200_000)),
    });
    const { result, ms } = await timed(() => problem(bytes, 'xlsx'));
    expect(result).toBe('damaged');
    expect(ms).toBeLessThan(2000);
  });

  it('refuses a tag that is much too long', async () => {
    const bytes = await xlsxWith('<row r="1"><c r="A1" x="' + 'a'.repeat(300_000) + '"/></row>');
    // Stored without packing, so the tag comes in many parts.
    const stored = zipSync(unzipSync(bytes), { level: 0 });
    expect(await problem(stored, 'xlsx')).toBe('damaged');
  });

  it('limits the XML that ExcelJS gets', async () => {
    const bytes = await xlsxWith(' '.repeat(100_000));
    expect(READ_LIMITS.partBytes).toBe(200 * 1024 * 1024);
    expect(await problem(bytes, 'xlsx', { partBytes: 200_000 })).toBe('opened');
    expect(await problem(bytes, 'xlsx', { partBytes: 100_000 })).toBe('tooLarge');
  });

  it.each(['ods', 'xlsb'] as const)('limits the parts of %s that hucre gets', async (format) => {
    const bytes =
      format === 'ods'
        ? ods(`<table:table table:name="S">${' '.repeat(100_000)}</table:table>`)
        : fixture('sample.xlsb');
    const needed =
      format === 'ods'
        ? /^(?:mimetype|content\.xml)$/
        : /\.rels$|^xl\/(?:workbook|sharedStrings|styles|worksheets\/sheet\d)\.bin$/;
    const size = Object.entries(unzipSync(bytes))
      .filter(([name]) => needed.test(name))
      .reduce((sum, [, part]) => sum + part.length, 0);
    expect(await problem(bytes, format, { partBytes: size })).toBe('opened');
    expect(await problem(bytes, format, { partBytes: size - 1 })).toBe('tooLarge');
  });

  it('skips a sheet that is only a chart, and refuses other sheets without a part', async () => {
    const bytes = await xlsx((sheet, workbook) => {
      sheet.addRow([1]);
      workbook.addWorksheet('Second').addRow([2]);
    });
    const RELS = 'xl/_rels/workbook.xml.rels';
    const withType = (type: string): Uint8Array =>
      change(bytes, {
        [RELS]: (xml) =>
          xml.replace(/<Relationship [^>]*sheet2\.xml[^>]*>/, (tag) =>
            tag.replace('/worksheet"', `/${type}"`),
          ),
      });
    for (const type of ['chartsheet', 'dialogsheet', 'xlMacrosheet', 'xlIntlMacrosheet']) {
      const source = await open(withType(type), 'xlsx');
      expect(source.info.sheets.map(({ name }) => name)).toEqual(['Data']);
    }
    expect(await problem(withType('other'), 'xlsx')).toBe('damaged');
    const unlinked = change(bytes, {
      [RELS]: (xml) => xml.replace(/<Relationship [^>]*sheet2\.xml[^>]*>/, ''),
    });
    expect(await problem(unlinked, 'xlsx')).toBe('damaged');
    expect(await problem(without(bytes, 'xl/worksheets/sheet2.xml'), 'xlsx')).toBe('damaged');
    expect(await problem(without(bytes, 'xl/styles.xml'), 'xlsx')).toBe('damaged');
  });

  it('follows links with ..', async () => {
    const bytes = change(await xlsx((sheet) => sheet.addRow([7])), {
      'xl/_rels/workbook.xml.rels': (xml) =>
        xml.replace('worksheets/sheet1.xml', '../xl/./worksheets/sheet1.xml'),
    });
    expect(await texts(await open(bytes, 'xlsx'), 0, [0])).toEqual([['7']]);
  });
});

describe('XLSB parts', () => {
  const RELS = 'xl/_rels/workbook.bin.rels';

  it('refuses a file that is cut at any place', async () => {
    for (const name of ['sample.xlsb', 'date.xlsb']) {
      const bytes = fixture(name);
      for (let end = 1; end < bytes.length; end += 101) {
        expect(await problem(bytes.slice(0, end), 'xlsb')).toBe('damaged');
      }
    }
  });

  it('refuses a file without one of its parts', async () => {
    const bytes = fixture('sample.xlsb');
    const needed = Object.keys(unzipSync(bytes)).filter((name) =>
      /^xl\/(?:(?:workbook|sharedStrings|styles|worksheets\/sheet\d)\.bin|_rels\/.*)$/.test(name),
    );
    expect(needed).toHaveLength(7);
    for (const name of needed) {
      expect([name, await problem(without(bytes, name), 'xlsb')]).toEqual([name, 'damaged']);
    }
  });

  it('reads and counts a sheet with another path', async () => {
    const entries = unzipSync(fixture('sample.xlsb'));
    const { 'xl/worksheets/sheet1.bin': sheet = new Uint8Array(), ...others } = entries;
    const moved = change(zipSync({ ...others, 'xl/tabs/first.bin': sheet }), {
      [RELS]: (xml) => xml.replace('worksheets/sheet1.bin', 'tabs/first.bin'),
    });
    expect(await texts(await open(moved, 'xlsb', { cells: 29 }), 0, [0])).toEqual([
      ['Lorem', '111'],
    ]);
    expect(await problem(moved, 'xlsb', { cells: 28 })).toBe('tooLarge');
    expect(await problem(moved, 'xlsb', { rows: 14 })).toBe('tooLarge');
  });

  it('counts the shared texts in a list with another path', async () => {
    const entries = unzipSync(without(fixture('sample.xlsb'), 'xl/sharedStrings.bin'));
    // 30 texts (type 19) of 1 byte. The sheets have only 29 cells.
    const list = Uint8Array.from(Array.from({ length: 30 }, () => [19, 1, 0]).flat());
    const moved = change(zipSync({ ...entries, 'xl/texts.bin': list }), {
      [RELS]: (xml) => xml.replace('sharedStrings.bin', 'texts.bin'),
    });
    expect(await problem(moved, 'xlsb', { cells: 29 })).toBe('tooLarge');
  });

  it('skips a sheet that is only a chart, and refuses a sheet without a link', async () => {
    const bytes = fixture('sample.xlsb');
    const before = (await open(bytes, 'xlsb')).info.sheets.map(({ name }) => name);
    const edit = (next: (tag: string) => string): Uint8Array =>
      change(bytes, {
        [RELS]: (xml) => xml.replace(/<Relationship [^>]*sheet1\.bin[^>]*>/, next),
      });
    const chart = await open(
      edit((tag) => tag.replace('/worksheet"', '/chartsheet"')),
      'xlsb',
    );
    expect(chart.info.sheets.map(({ name }) => name)).toEqual(before.slice(1));
    expect(
      await problem(
        edit(() => ''),
        'xlsb',
      ),
    ).toBe('damaged');
  });
});

describe('XLS and XLSB', () => {
  it('reads XLS', async () => {
    const source = await open(fixture('SampleSS.xls'), 'xls');
    expect(source.info.sheets[0]).toEqual({ name: 'First Sheet', rows: 4, columns: 2 });
    expect(await texts(source, 0, [0, 1])).toEqual([
      ['Test spreadsheet'],
      ['2nd row', '2nd row 2nd column'],
    ]);
  });

  it('opens XLS with a value in the last cell in under 5 s', async () => {
    const bytes = fixture('SampleSS.xls');
    // The first text cell: record type 0x00FD, 10 bytes, then the row and the column.
    const at = Buffer.from(bytes).indexOf(Buffer.from([0xfd, 0, 10, 0, 0, 0, 0, 0]));
    bytes.set([0xff, 0xff, 0xff, 0], at + 4);
    const { result: source, ms } = await timed(() => open(bytes, 'xls'));
    expect(ms).toBeLessThan(5000);
    expect(source.info.sheets[0]).toMatchObject({ rows: 65_536, columns: 256 });
    expect((await texts(source, 0, [65_535]))[0]?.[255]).toBe('Test spreadsheet');
  });

  it('refuses XLS with too many cells', async () => {
    expect(await problem(fixture('SampleSS.xls'), 'xls', { cells: 5 })).toBe('tooLarge');
  });

  it('reads XLSB', async () => {
    const source = await open(fixture('sample.xlsb'), 'xlsb');
    expect(await texts(source, 0, [0])).toEqual([['Lorem', '111']]);
    const dates = await open(fixture('date.xlsb'), 'xlsb');
    expect(await dates.rows(0, [0])).toEqual([[{ text: '2013-01-12', kind: 'date' }]]);
  });

  it('counts the cells of XLSB exactly', async () => {
    // 20 cells in the first sheet, 9 in the second one, none in the third one.
    expect(await problem(fixture('sample.xlsb'), 'xlsb', { cells: 29 })).toBe('opened');
    expect(await problem(fixture('sample.xlsb'), 'xlsb', { cells: 28 })).toBe('tooLarge');
  });

  it('counts the rows and the shared texts of XLSB', async () => {
    const bytes = fixture('sample.xlsb');
    // 15 rows with a record in all sheets. One empty row has none.
    expect(await problem(bytes, 'xlsb', { rows: 15 })).toBe('opened');
    expect(await problem(bytes, 'xlsb', { rows: 14 })).toBe('tooLarge');
    // Two texts (type 19) of 1 byte.
    const texts = Uint8Array.from([19, 1, 0, 19, 1, 0]);
    const withTexts = (): void => {
      checkZip(zipSync({ 'xl/sharedStrings.bin': texts }), 'xlsb', { ...READ_LIMITS, cells: 1 });
    };
    expect(withTexts).toThrow(expect.objectContaining({ problem: 'tooLarge' }) as Error);
  });

  it('refuses XLSB with a used area that is too large', async () => {
    const entries = unzipSync(fixture('date.xlsb'));
    // A row header (type 0) and a number (type 5) in the last cell.
    const record = (type: number, numbers: number[]): number[] => [
      type,
      numbers.length * 4,
      ...new Uint8Array(new Uint32Array(numbers).buffer),
    ];
    const cells = [...record(0, [LAST_ROW]), ...record(5, [LAST_COLUMN, 0, 0, 0])];
    entries['xl/worksheets/sheet1.bin'] = new Uint8Array(cells);
    const { result, ms } = await timed(() => problem(zipSync(entries), 'xlsb'));
    expect(result).toBe('tooLarge');
    expect(ms).toBeLessThan(1000);
  });
});

describe('ODS', () => {
  it('reads every kind of time', async () => {
    const times = {
      PT30M: '00:30:00',
      '-PT1H30M00S': '-01:30:00',
      PT40H: '40:00:00',
      PT90M: '01:30:00',
      'PT13H30M05.5S': '13:30:05',
      P1DT1H: '25:00:00',
      PT0S: '00:00:00',
    };
    const cells = Object.keys(times).map(
      (time) => `<table:table-cell office:value-type="time" office:time-value="${time}"/>`,
    );
    const source = await open(
      ods(
        `<table:table table:name="S"><table:table-row>${cells.join('')}${odsText('PT30M')}</table:table-row></table:table>`,
      ),
      'ods',
    );
    expect(await source.rows(0, [0])).toEqual([
      [
        ...Object.values(times).map((text) => ({ text, kind: 'date' })),
        { text: 'PT30M', kind: 'text' }, // a text stays a text
      ],
    ]);
  });

  it('counts the row tags, and shows numbers with 15 digits', async () => {
    const number = (value: string): string =>
      `<table:table-row><table:table-cell office:value-type="float" office:value="${value}"/></table:table-row>`;
    const bytes = ods(
      `<table:table table:name="S">${number('3.3000000000000003')}${number('1234567890123456')}<table:table-row table:number-rows-repeated="1000000"/></table:table>`,
    );
    const source = await open(bytes, 'ods', { rows: 3 });
    expect(await texts(source, 0, [0, 1])).toEqual([['3.3'], ['1234567890123456']]);
    expect(await problem(bytes, 'ods', { rows: 2 })).toBe('tooLarge');
  });

  it('refuses other namespace prefixes and a file without a table', async () => {
    const table = `<table:table table:name="S"><table:table-row>${odsText('a')}</table:table-row></table:table>`;
    expect(await problem(ods(table), 'ods')).toBe('opened');
    expect(await problem(ods(''), 'ods')).toBe('damaged');
    const renamed = (from: string, to: string): Uint8Array =>
      change(ods(table), {
        'content.xml': (xml) =>
          xml
            .replaceAll(`${from}:`, `${to}:`)
            .replace(
              /<\w+:document-content/,
              `$& xmlns:${to}="urn:oasis:names:tc:opendocument:xmlns:${from}:1.0"`,
            ),
      });
    for (const prefix of ['table', 'office', 'text']) {
      expect(await problem(renamed(prefix, prefix), 'ods')).toBe('opened');
      expect(await problem(renamed(prefix, 'x'), 'ods')).toBe('damaged');
    }
  });

  it('reads the cells that were written', async () => {
    const { writeOds } = await import('hucre/ods');
    const rows = [['a', 1.5, true, new Date(Date.UTC(2026, 0, 2))], [], [null, 'b']];
    const source = await open(await writeOds({ sheets: [{ name: 'One', rows }] }), 'ods');
    expect(source.info.sheets).toEqual([{ name: 'One', rows: 3, columns: 4 }]);
    expect(await source.rows(0, [0, 1, 2])).toEqual([
      [
        { text: 'a', kind: 'text' },
        { text: '1.5', kind: 'number' },
        { text: 'TRUE', kind: 'boolean' },
        { text: '2026-01-02', kind: 'date' },
      ],
      [],
      [
        { text: '', kind: 'empty' },
        { text: 'b', kind: 'text' },
      ],
    ]);
  });

  it('reads formulas, times, repeated cells and rows in groups', async () => {
    const source = await open(
      ods(
        '<table:table table:name="S"><table:table-header-rows><table:table-row>' +
          odsText('head', ' table:number-columns-repeated="2"') +
          '</table:table-row></table:table-header-rows><table:table-row-group>' +
          '<table:table-row table:number-rows-repeated="2">' +
          '<table:table-cell table:formula="of:=[.B1]*2" office:value-type="float" office:value="4"/>' +
          '<table:table-cell office:value-type="time" office:time-value="PT13H30M00S"/>' +
          '</table:table-row></table:table-row-group></table:table>',
      ),
      'ods',
    );
    const row = [
      { text: '4', kind: 'number', formula: 'B1*2' },
      { text: '13:30:00', kind: 'date' },
    ];
    expect(await texts(source, 0, [0])).toEqual([['head', 'head']]);
    const [first, second] = await source.rows(0, [1, 2]);
    expect(first).toEqual(row);
    expect(second?.map(({ text }) => text)).toEqual(['4', '13:30:00']);
  });

  it('counts hidden sheets', async () => {
    const table = (name: string, style: string): string =>
      `<table:table table:name="${name}" table:style-name="${style}"><table:table-row>${odsText(name)}</table:table-row></table:table>`;
    const style = (name: string, display: boolean): string =>
      `<style:style style:name="${name}" style:family="table"><style:table-properties table:display="${display.toString()}"/></style:style>`;
    const source = await open(
      ods(table('A &amp; B', 'ta1') + table('C', 'ta2'), style('ta1', false) + style('ta2', true)),
      'ods',
    );
    expect(source.info.hiddenSheets).toBe(1);
    expect(source.info.sheets.map(({ name }) => name)).toEqual(['C']);
  });

  it('opens a value in the last cell in under 2 s', async () => {
    const bytes = ods(
      `<table:table table:name="S"><table:table-row table:number-rows-repeated="${LAST_ROW}"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>` +
        `<table:table-row><table:table-cell table:number-columns-repeated="${LAST_COLUMN}"/>${odsText('end')}</table:table-row></table:table>`,
    );
    const { result: source, ms } = await timed(() => open(bytes, 'ods'));
    expect(ms).toBeLessThan(2000);
    expect(source.info.sheets[0]).toMatchObject({ rows: 1_048_576, columns: 16_384 });
    expect((await texts(source, 0, [LAST_ROW]))[0]?.[LAST_COLUMN]).toBe('end');
  });

  it.each([
    [
      'repeated rows',
      `<table:table-row table:number-rows-repeated="1048576">${odsText('x')}</table:table-row>`,
    ],
    [
      'repeated empty cells before a value',
      `<table:table-row table:number-rows-repeated="100000"><table:table-cell table:number-columns-repeated="16000"/>${odsText('x')}</table:table-row>`,
    ],
    [
      'repeated spaces',
      `<table:table-row>${odsText('<text:s text:c="100000"/>'.repeat(10_000))}</table:table-row>`,
    ],
  ])('refuses %s', async (_name, rows) => {
    const bytes = ods(`<table:table table:name="S">${rows}</table:table>`);
    const { result, ms } = await timed(() => problem(bytes, 'ods'));
    expect(result).toBe('tooLarge');
    expect(ms).toBeLessThan(5000);
  });

  it('knows a file with a password', async () => {
    const bytes = zipSync({
      mimetype: strToU8(ODS_TYPE),
      'content.xml': new Uint8Array([1, 2, 3]),
      'META-INF/manifest.xml': strToU8('<manifest:encryption-data manifest:checksum="x"/>'),
    });
    expect(await problem(bytes, 'ods')).toBe('password');
  });
});

describe('Parquet', () => {
  async function parquet(codec: 'SNAPPY' | 'GZIP', rowGroupSize = 2): Promise<Uint8Array> {
    const { parquetWriteBuffer } = await import('hyparquet-writer');
    const { gzipSync } = await import('node:zlib');
    return new Uint8Array(
      parquetWriteBuffer({
        columnData: [
          { name: 'name', data: ['Lorem', 'b', 'c', 'lorem', 'e'], type: 'STRING' },
          { name: 'size', data: [1n, 2n, 3n, 4n, 5n], type: 'INT64' },
        ],
        codec,
        compressors: { GZIP: (input: Uint8Array) => new Uint8Array(gzipSync(input)) },
        rowGroupSize,
      }),
    );
  }

  it.each(['SNAPPY', 'GZIP'] as const)('reads %s', async (codec) => {
    const source = await open(await parquet(codec), 'parquet');
    expect(source.info).toEqual({
      sheets: [{ name: '', rows: 6, columns: 2 }],
      hiddenSheets: 0,
      fixedHeader: true,
    });
    expect(await source.rows(0, [5, 0, 1, 99])).toEqual([
      [
        { text: 'e', kind: 'text' },
        { text: '5', kind: 'number' },
      ],
      [
        { text: 'name', kind: 'text' },
        { text: 'size', kind: 'text' },
      ],
      [
        { text: 'Lorem', kind: 'text' },
        { text: '1', kind: 'number' },
      ],
      [],
    ]);
  });

  it('keeps every digit of a decimal', async () => {
    const { parquetWriteBuffer } = await import('hyparquet-writer');
    const decimal = { converted_type: 'DECIMAL', repetition_type: 'OPTIONAL' } as const;
    const big = 1234567890123456789012345678901234n;
    const bytes = parquetWriteBuffer({
      columnData: [
        { name: 'a', data: [1234567890123456789n, -5n, 0n, null] },
        { name: 'b', data: [-1230n, 7n, 0n, null] },
        { name: 'c', data: [big, -big, -1n, null] },
        { name: 'd', data: [big, -big, 0n, null] },
        { name: 'e', data: ['text', 'x', 'x', null] },
        { name: 'f', data: [12n, 12n, -3n, 12n] },
      ],
      schema: [
        { name: 'root', num_children: 6 },
        { name: 'a', type: 'INT64', scale: 2, precision: 19, ...decimal },
        { name: 'b', type: 'INT32', scale: 3, precision: 9, ...decimal },
        {
          name: 'c',
          type: 'FIXED_LEN_BYTE_ARRAY',
          type_length: 16,
          scale: 4,
          precision: 38,
          ...decimal,
        },
        { name: 'd', type: 'BYTE_ARRAY', scale: 1, precision: 38, ...decimal },
        { name: 'e', type: 'BYTE_ARRAY', repetition_type: 'OPTIONAL' },
        // Without a scale the numbers are whole.
        { name: 'f', type: 'INT64', precision: 18, ...decimal, repetition_type: 'REQUIRED' },
      ],
    });
    const source = await open(new Uint8Array(bytes), 'parquet');
    const rows = await source.rows(0, [1, 2, 3, 4]);
    expect(rows.map((row) => row.map(({ text }) => text))).toEqual([
      [
        '12345678901234567.89',
        '-1.230',
        '123456789012345678901234567890.1234',
        '123456789012345678901234567890123.4',
        'text',
        '12',
      ],
      [
        '-0.05',
        '0.007',
        '-123456789012345678901234567890.1234',
        '-123456789012345678901234567890123.4',
        'x',
        '12',
      ],
      ['0.00', '0.000', '-0.0001', '0.0', 'x', '-3'],
      ['', '', '', '', '', '12'],
    ]);
    expect(rows[0]?.map(({ kind }) => kind)).toEqual([
      'number',
      'number',
      'number',
      'number',
      'text',
      'number',
    ]);
  });

  it('keeps every digit of a decimal in a list, a map and a group', async () => {
    const { parquetWriteBuffer } = await import('hyparquet-writer');
    const decimal = { type: 'INT64', converted_type: 'DECIMAL', scale: 2, precision: 19 } as const;
    const value = 1234567890123456789n;
    const bytes = parquetWriteBuffer({
      columnData: [
        { name: 'list', data: [[value, null], null] },
        { name: 'group', data: [{ price: value, name: 'n' }, null] },
        { name: 'map', data: [{ k: value }, null] },
      ],
      schema: [
        { name: 'root', num_children: 3 },
        { name: 'list', converted_type: 'LIST', num_children: 1, repetition_type: 'OPTIONAL' },
        { name: 'list', num_children: 1, repetition_type: 'REPEATED' },
        { name: 'element', ...decimal, repetition_type: 'OPTIONAL' },
        { name: 'group', num_children: 2, repetition_type: 'OPTIONAL' },
        { name: 'price', ...decimal, repetition_type: 'OPTIONAL' },
        {
          name: 'name',
          type: 'BYTE_ARRAY',
          converted_type: 'UTF8',
          repetition_type: 'OPTIONAL',
        },
        { name: 'map', converted_type: 'MAP', num_children: 1, repetition_type: 'OPTIONAL' },
        { name: 'key_value', num_children: 2, repetition_type: 'REPEATED' },
        {
          name: 'key',
          type: 'BYTE_ARRAY',
          converted_type: 'UTF8',
          repetition_type: 'REQUIRED',
        },
        { name: 'value', ...decimal, repetition_type: 'OPTIONAL' },
      ],
    });
    const source = await open(new Uint8Array(bytes), 'parquet');
    expect(await texts(source, 0, [1, 2])).toEqual([
      [
        '["12345678901234567.89",null]',
        '{"price":"12345678901234567.89","name":"n"}',
        '{"k":"12345678901234567.89"}',
      ],
      ['', '', ''],
    ]);
  });

  it('never finds the header', async () => {
    const source = await open(await parquet('SNAPPY'), 'parquet');
    expect(await source.search(0, 'LOREM', true)).toEqual([1, 4]);
    expect(await source.search(0, 'name', false)).toEqual([]);
  });

  it('shows only the first rows above a limit', async () => {
    const bytes = await parquet('SNAPPY');
    for (const limits of [{ parquetRows: 3 }, { parquetCells: 7 }]) {
      const source = await open(bytes, 'parquet', limits);
      expect(source.info.sheets[0]?.rows).toBe(4);
      expect(source.info.totalRows).toBe(5);
      expect(await texts(source, 0, [3, 4])).toEqual([['c', '3'], []]);
      expect(await source.search(0, 'lorem', true)).toEqual([1]);
    }
  });

  it('reads all rows with more row groups than it keeps', async () => {
    const source = await open(await parquet('SNAPPY', 1), 'parquet');
    const twice = [1, 2, 3, 4, 5, 1, 2, 3, 4, 5];
    expect((await texts(source, 0, twice)).map((row) => row[1])).toEqual(twice.map(String));
  });

  it('refuses a row group that unpacks to too much', async () => {
    const source = await open(await parquet('SNAPPY'), 'parquet', { unpackedBytes: 3 });
    await expect(source.rows(0, [1])).rejects.toMatchObject({ problem: 'tooLarge' });
  });
});

describe('files that cannot be read', () => {
  it('knows an XLSX file with a password', async () => {
    const { writeXlsx } = await import('hucre/xlsx');
    const bytes = await writeXlsx({
      sheets: [{ name: 'S', rows: [[1]] }],
      encryption: { password: 'secret', spinCount: 10 },
    });
    expect(await problem(bytes, 'xlsx')).toBe('password');
  });

  it.each(['xlsx', 'xls', 'xlsb', 'ods', 'parquet'] as const)(
    'random bytes are a damaged %s file',
    async (format) => {
      const bytes = new Uint8Array([7, 200, 33, 91, 4, 155, 62, 18, 240, 9]);
      expect(await problem(bytes, format)).toBe('damaged');
      expect(await problem(new Uint8Array(), format)).toBe('empty');
    },
  );

  it('half of an XLSX file and an encrypted XLS file are damaged', async () => {
    const bytes = await xlsx((sheet) => sheet.addRow(['a', 'b']));
    expect(await problem(bytes.slice(0, bytes.length / 2), 'xlsx')).toBe('damaged');
    expect(await problem(fixture('password.xls'), 'xls')).toBe('damaged');
  });

  it('keeps the error of the library as the cause', async () => {
    await expect(open(fixture('password.xls'), 'xls')).rejects.toMatchObject({
      cause: { name: 'ParseError' },
    });
  });

  it('refuses too many cells before ExcelJS reads the file', async () => {
    const bytes = await xlsx((sheet) => sheet.addRow([1, 2, 3]));
    const prototype = Object.getPrototypeOf(new Workbook().xlsx) as Workbook['xlsx'];
    const load = vi.spyOn(prototype, 'load');
    expect(await problem(bytes, 'xlsx', { cells: 2 })).toBe('tooLarge');
    expect(load).not.toHaveBeenCalled();
    expect(await problem(bytes, 'xlsx', { cells: 3 })).toBe('opened');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('counts the unpacked bytes and does not trust the size in the header', () => {
    const MB = 1024 * 1024;
    const bytes = zipSync({ 'xl/big.xml': new Uint8Array(2 * MB) });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint32(22, 100, true); // unpacked size in the local header
    const directory = Buffer.from(bytes).indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
    view.setUint32(directory + 24, 100, true); // and in the central directory
    const check = (unpackedBytes: number) => (): void => {
      checkZip(bytes, 'xlsx', { ...READ_LIMITS, unpackedBytes });
    };
    expect(check(MB)).toThrow(expect.objectContaining({ problem: 'tooLarge' }));
    // The size is wrong, so the file is not opened either.
    expect(check(2 * MB)).toThrow(expect.objectContaining({ problem: 'damaged' }));
  });

  it('checks the checksums and the list of files of a ZIP file', async () => {
    const bytes = await xlsx((sheet) => sheet.addRow([1234, 5678]));
    const stored = zipSync(unzipSync(bytes), { level: 0 });
    const find = (text: string): number => Buffer.from(stored).indexOf(text);
    expect(await problem(stored, 'xlsx')).toBe('opened');

    const changed = stored.slice();
    changed.set(strToU8('9'), find('<v>1234') + 3);
    expect(await problem(changed, 'xlsx')).toBe('damaged');

    // Two bytes with the value 1, 2: the first entry of the list of files.
    const directory = find('PK' + String.fromCharCode(1, 2));
    expect(await problem(stored.slice(0, directory), 'xlsx')).toBe('damaged');
    const renamed = stored.slice();
    renamed.set(strToU8('X'), directory + 46);
    expect(await problem(renamed, 'xlsx')).toBe('damaged');
  });

  it('reads the sizes of a ZIP64 file', () => {
    const stored = zipSync({ 'a.txt': strToU8('hello') }, { level: 0 });
    const directory = Buffer.from(stored).indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
    const end = Buffer.from(stored).indexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    // The sizes and the offset move into an extra field, the end into a ZIP64 record.
    const entry = Buffer.concat([
      stored.subarray(directory, end),
      Buffer.from([1, 0, 24, 0, 5, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0]),
      Buffer.alloc(8),
    ]);
    entry.fill(0xff, 20, 28);
    entry.writeUInt16LE(28, 30);
    entry.fill(0xff, 42, 46);
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeUInt32LE(44, 4);
    record.writeUInt32LE(1, 24);
    record.writeUInt32LE(1, 32);
    record.writeUInt32LE(entry.length, 40);
    record.writeUInt32LE(directory, 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeUInt32LE(directory + entry.length, 8);
    locator.writeUInt32LE(1, 16);
    const last = Buffer.from(stored.subarray(end));
    last.fill(0xff, 8, 20);
    const zip64 = (size: number): (() => void) => {
      entry.writeUInt32LE(size, entry.length - 24);
      const bytes = Buffer.concat([stored.subarray(0, directory), entry, record, locator, last]);
      return () => {
        checkZip(new Uint8Array(bytes), 'xlsx', READ_LIMITS);
      };
    };
    expect(zip64(5)).not.toThrow();
    expect(zip64(6)).toThrow(ReadError);
  });

  it('counts cells whose tag is split between two parts', async () => {
    const count = 30_000;
    const cells = Array.from(
      { length: count },
      (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"/></row>`,
    );
    const bytes = await xlsxWith(cells.join(''));
    // Stored without packing, so the parts end at any place.
    const stored = zipSync(unzipSync(bytes), { level: 0 });
    const check = (limit: number) => (): void => {
      checkZip(stored, 'xlsx', { ...READ_LIMITS, cells: limit });
    };
    expect(check(count)).not.toThrow();
    expect(check(count - 1)).toThrow(ReadError);
  });
});
