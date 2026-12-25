// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Limits that are checked before a library reads the file. A small file can unpack to many gigabytes,
// and a library can make one object for each empty cell.

import { crc32 } from 'node:zlib';

import { strFromU8, Unzip, UnzipInflate } from 'fflate';

import type { TableFormat } from '../formats';
import { MAX_GRID_CELLS } from '../limits';

export type ReadProblem = 'tooLarge' | 'password' | 'damaged' | 'empty';

export class ReadError extends Error {
  readonly problem: ReadProblem;

  constructor(problem: ReadProblem, options?: ErrorOptions) {
    super(`Cannot read the table: ${problem}`, options);
    this.name = 'ReadError';
    this.problem = problem;
  }
}

/** An error of a library means that the file is damaged. */
export function asReadError(error: unknown): ReadError {
  return error instanceof ReadError ? error : new ReadError('damaged', { cause: error });
}

export interface ReadLimits {
  unpackedBytes: number;
  cells: number; // also the limit of the shared texts
  rows: number; // the row tags in the file
  parquetRows: number;
  parquetCells: number;
  partBytes: number;
}

/** Counts something in the parts of one ZIP entry. */
type PartCounter = (part: Uint8Array) => void;

/** One part of the packed data can become about 1,000 times larger. */
const PACKED_PART_BYTES = 16 * 1024;
/** No real tag is longer. A longer one would be searched again and again. */
const MAX_XLSX_TAG_LENGTH = 64 * 1024;
/** A cell of ODS can have its whole text in an attribute, and a shared text can be one CDATA. */
const MAX_TEXT_TAG_LENGTH = 4 * 1024 * 1024;

const OLE2_HEADER = [0xd0, 0xcf, 0x11, 0xe0];

/** Some programs start the name with a slash. */
function entryName(name: string): string {
  return name.replace(/^\//, '');
}

/** Unpacks in parts. `open` gives the function for the parts of an entry, or undefined to skip it. */
function unzip(bytes: Uint8Array, open: (name: string) => PartCounter | undefined): void {
  const zip = new Unzip((entry) => {
    const onPart = open(entryName(entry.name));
    if (onPart === undefined) {
      return;
    }
    entry.ondata = (error, part) => {
      if (error !== null) {
        throw error;
      }
      onPart(part);
    };
    entry.start();
  });
  zip.register(UnzipInflate);
  for (let start = 0; start < bytes.length; start += PACKED_PART_BYTES) {
    const end = start + PACKED_PART_BYTES;
    zip.push(bytes.subarray(start, end), end >= bytes.length);
  }
}

interface DirectoryEntry {
  crc: number;
  size: number; // unpacked
}

const END_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_END_SIGNATURE = 0x06064b50;
const DIRECTORY_SIGNATURE = 0x02014b50;
/** This number says that the real one is in the ZIP64 fields. */
const ZIP64_MARK = 0xffffffff;
const END_LENGTH = 22;

/** The real unpacked size of an entry with ZIP64. It is the first number in its extra field. */
function zip64Size(view: DataView, start: number, end: number): number {
  for (let at = start; at + 4 <= end; at += 4 + view.getUint16(at + 2, true)) {
    if (view.getUint16(at, true) === 1) {
      return Number(view.getBigUint64(at + 4, true));
    }
  }
  return ZIP64_MARK;
}

/** The list at the end of a ZIP file. It is missing in a file that is cut. */
function readDirectory(bytes: Uint8Array): Map<string, DirectoryEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const firstEnd = Math.max(0, bytes.length - END_LENGTH - 0xffff); // a comment can follow
  let end = bytes.length - END_LENGTH;
  while (end >= firstEnd && view.getUint32(end, true) !== END_SIGNATURE) {
    end--;
  }
  if (end < firstEnd) {
    throw new ReadError('damaged');
  }
  let count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const locator = end - 20;
  if (locator >= 0 && view.getUint32(locator, true) === ZIP64_LOCATOR_SIGNATURE) {
    const zip64End = Number(view.getBigUint64(locator + 8, true));
    if (view.getUint32(zip64End, true) !== ZIP64_END_SIGNATURE) {
      throw new ReadError('damaged');
    }
    count = Number(view.getBigUint64(zip64End + 32, true));
    at = Number(view.getBigUint64(zip64End + 48, true));
  }
  const entries = new Map<string, DirectoryEntry>();
  for (let index = 0; index < count; index++) {
    if (view.getUint32(at, true) !== DIRECTORY_SIGNATURE) {
      throw new ReadError('damaged');
    }
    const isUtf8 = (view.getUint16(at + 8, true) & 0x800) !== 0;
    const size = view.getUint32(at + 24, true);
    const nameEnd = at + 46 + view.getUint16(at + 28, true);
    const extraEnd = nameEnd + view.getUint16(at + 30, true);
    entries.set(entryName(strFromU8(bytes.subarray(at + 46, nameEnd), !isUtf8)), {
      crc: view.getUint32(at + 16, true),
      size: size === ZIP64_MARK ? zip64Size(view, nameEnd, extraEnd) : size,
    });
    at = extraEnd + view.getUint16(at + 32, true);
  }
  return entries;
}

/** The unpacked entries that `wanted` picks. Call `checkZip` first. */
export function readEntries(
  bytes: Uint8Array,
  wanted: (name: string) => boolean,
  addBytes: (count: number) => void,
): Map<string, Uint8Array> {
  const parts = new Map<string, Uint8Array[]>();
  unzip(bytes, (name) => {
    if (!wanted(name)) {
      return undefined;
    }
    const list: Uint8Array[] = [];
    parts.set(name, list);
    return (part) => {
      addBytes(part.length);
      list.push(part);
    };
  });
  return new Map([...parts].map(([name, list]) => [name, Buffer.concat(list)]));
}

/** Adds up and stops at the limit. */
export function createCounter(limit: number): (count: number) => void {
  let total = 0;
  return (count) => {
    total += count;
    if (total > limit) {
      throw new ReadError('tooLarge');
    }
  };
}

/** Gives the text of the parts to `scan`, and never cuts a tag into two pieces. */
function scanTags(maxTagLength: number, scan: (text: string) => void): PartCounter {
  // One character per byte: the names of the tags and their numbers are ASCII.
  const decoder = new TextDecoder('latin1');
  let rest = '';
  return (part) => {
    const text = rest + decoder.decode(part);
    const lastTag = text.lastIndexOf('<');
    const isCut = lastTag >= 0 && !/^<(?:[^<>"']|"[^"<]*"|'[^'<]*')*>/.test(text.slice(lastTag));
    rest = isCut ? text.slice(lastTag) : '';
    if (rest.length > maxTagLength) {
      throw new ReadError('damaged');
    }
    scan(isCut ? text.slice(0, lastTag) : text);
  };
}

/** Counts `<c>` and `<row>` tags, also with a namespace prefix like `<x:c>`. */
export function countXlsxCells(
  addCells: (count: number) => void,
  addRows: (count: number) => void,
): PartCounter {
  return scanTags(MAX_XLSX_TAG_LENGTH, (text) => {
    addCells(text.match(/<(?:[\w.-]+:)?c(?=[\s/>])/g)?.length ?? 0);
    addRows(text.match(/<(?:[\w.-]+:)?row(?=[\s/>])/g)?.length ?? 0);
  });
}

/** Counts the `<si>` tags of the shared texts, also with a namespace prefix. */
export function countXlsxTexts(addTexts: (count: number) => void): PartCounter {
  return scanTags(MAX_TEXT_TAG_LENGTH, (text) => {
    addTexts(text.match(/<(?:[\w.-]+:)?si(?=[\s/>])/g)?.length ?? 0);
  });
}

/** The value of an attribute, still with its entities. */
export function attribute(attributes: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
  return match?.[1] ?? match?.[2];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]{1,5}|#\d{1,6}|\w+);/gi, (all, name: string) => {
    if (!name.startsWith('#')) {
      return ENTITIES[name] ?? all;
    }
    return String.fromCodePoint(Number(name.slice(1).replace(/^x/i, '0x')));
  });
}

/** The number of a repeat or span attribute. A number that makes no sense counts as 1. */
function repeat(attributes: string, name: string): number {
  const count = Number(attribute(attributes, name) ?? '1');
  return count > 1 ? Math.min(count, 1_048_576) : 1;
}

/** Multiplies the repeat attributes. A cell counts when it has a value, a formula or a span. */
function countOdsCells(
  addCells: (count: number) => void,
  addRows: (count: number) => void,
  addGrid: (count: number) => void,
  addBytes: (count: number) => void,
): PartCounter {
  const tags =
    /<(\/?)(?:[\w.-]+:)?(table|table-row|table-cell|covered-table-cell|p|s)(?=[\s/>])((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/g;
  let emptyRows = 0;
  let row = { repeat: 1, column: 0, used: 0, values: 0 };
  let cell: { repeat: number; hasValue: boolean } | undefined;

  const endCell = (): void => {
    if (cell === undefined) {
      return;
    }
    row.column += cell.repeat;
    if (cell.hasValue) {
      row.values += cell.repeat;
      row.used = row.column;
    }
    cell = undefined;
  };
  const endRow = (): void => {
    if (row.used === 0) {
      emptyRows += row.repeat;
      return;
    }
    addCells(row.values * row.repeat);
    // hucre keeps the empty rows and cells before a value.
    addGrid(emptyRows + row.used * row.repeat);
    emptyRows = 0;
  };
  const open = (name: string, attributes: string): void => {
    if (name === 'table') {
      emptyRows = 0;
    } else if (name === 'table-row') {
      addRows(1);
      const count = repeat(attributes, 'table:number-rows-repeated');
      row = { repeat: count, column: 0, used: 0, values: 0 };
    } else if (name === 'covered-table-cell') {
      row.column += repeat(attributes, 'table:number-columns-repeated');
    } else if (name === 'table-cell') {
      cell = {
        repeat: repeat(attributes, 'table:number-columns-repeated'),
        hasValue:
          /\s(?:office|calcext):value-type\s*=|\stable:formula\s*=/.test(attributes) ||
          repeat(attributes, 'table:number-columns-spanned') > 1 ||
          repeat(attributes, 'table:number-rows-spanned') > 1,
      };
    } else if (name === 'p' && cell !== undefined) {
      cell.hasValue = true;
    } else if (name === 's') {
      // <text:s text:c="100000"/> is a short tag for a long text.
      addBytes(repeat(attributes, 'text:c'));
    }
  };

  return scanTags(MAX_TEXT_TAG_LENGTH, (text) => {
    for (const [, slash, name = '', attributes = ''] of text.matchAll(tags)) {
      const isClosed = slash === '/' || attributes.endsWith('/');
      if (slash !== '/') {
        open(name, attributes);
      }
      if (isClosed && name === 'table-cell') {
        endCell();
      } else if (isClosed && name === 'table-row') {
        endRow();
      }
    }
  });
}

// Record types of XLSB, [MS-XLSB] 2.3.
const ROW_HEADER = 0;
const SHARED_TEXT = 19;
/** Cells with a value. Type 1 and 12 are empty cells with a style. */
const isXlsbValue = (type: number): boolean =>
  (type >= 2 && type <= 11) || (type >= 13 && type <= 18);
const isShortCell = (type: number): boolean => type >= 12 && type <= 18;

/** The header of an XLSB record. It has at most 6 bytes: 7 bits of a number in each byte. */
export function readRecordHeader(
  bytes: Uint8Array,
  start: number,
): { type: number; size: number; dataStart: number } {
  let at = start;
  let type = bytes[at++] ?? 0;
  if (type >= 0x80) {
    type = (type & 0x7f) | (((bytes[at++] ?? 0) & 0x7f) << 7);
  }
  let size = 0;
  for (let shift = 0; shift < 28; shift += 7) {
    const byte = bytes[at++] ?? 0;
    size |= (byte & 0x7f) << shift;
    if (byte < 0x80) {
      break;
    }
  }
  return { type, size, dataStart: at };
}

/** Counts the rows, the cells and the used area of an XLSB sheet: hucre keeps the whole area. */
export function countXlsbCells(
  addCells: (count: number) => void,
  addRows: (count: number) => void,
  addGrid: (count: number) => void,
): PartCounter {
  let row = 0;
  let column = -1;
  let rows = 0;
  let columns = 0;
  let grid = 0;

  return scanRecords((type, firstNumber) => {
    if (type === ROW_HEADER) {
      addRows(1);
      column = -1;
      row = firstNumber;
      return;
    }
    if (type >= 1 && type <= 18) {
      column = isShortCell(type) ? column + 1 : firstNumber;
    }
    if (isXlsbValue(type)) {
      addCells(1);
      rows = Math.max(rows, row + 1);
      columns = Math.max(columns, column + 1);
      addGrid(rows * columns - grid);
      grid = rows * columns;
    }
  });
}

/** Counts the shared texts of an XLSB file. */
export function countXlsbTexts(addTexts: (count: number) => void): PartCounter {
  return scanRecords((type) => {
    if (type === SHARED_TEXT) {
      addTexts(1);
    }
  });
}

/** Gives the type and the first number of each XLSB record to `useRecord`. */
function scanRecords(useRecord: (type: number, firstNumber: number) => void): PartCounter {
  let rest: Uint8Array = new Uint8Array(0);
  let skip = 0;
  return (part) => {
    let bytes = part;
    if (rest.length > 0) {
      bytes = new Uint8Array(rest.length + part.length);
      bytes.set(rest);
      bytes.set(part, rest.length);
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0;
    for (;;) {
      const skipped = Math.min(skip, bytes.length - at);
      at += skipped;
      skip -= skipped;
      const { type, size, dataStart } = readRecordHeader(bytes, at);
      const needed = dataStart + Math.min(size, 4);
      if (skip > 0 || at >= bytes.length || needed > bytes.length) {
        break;
      }
      useRecord(type, size >= 4 ? view.getUint32(dataStart, true) : 0);
      at = dataStart;
      skip = size;
    }
    rest = bytes.slice(at);
  };
}

/**
 * ZIP formats: unpacks in parts, compares with the checksums, counts, keeps nothing. Sheets with an
 * unusual path are counted when they are read. Throws ReadError.
 */
export function checkZip(bytes: Uint8Array, format: TableFormat, limits: ReadLimits): void {
  if (format !== 'ods' && OLE2_HEADER.every((byte, index) => bytes[index] === byte)) {
    throw new ReadError('password');
  }
  const addBytes = createCounter(limits.unpackedBytes);
  const addCells = createCounter(limits.cells);
  const addRows = createCounter(limits.rows);
  const addTexts = createCounter(limits.cells);
  const addGrid = createCounter(MAX_GRID_CELLS);
  const partCounter = (name: string): PartCounter | undefined => {
    if (format === 'ods') {
      return name === 'content.xml'
        ? countOdsCells(addCells, addRows, addGrid, addBytes)
        : undefined;
    }
    if (format === 'xlsb') {
      if (name === 'xl/sharedStrings.bin') {
        return countXlsbTexts(addTexts);
      }
      return /^xl\/worksheets\/[^/]+\.bin$/.test(name)
        ? countXlsbCells(addCells, addRows, addGrid)
        : undefined;
    }
    if (name === 'xl/sharedStrings.xml') {
      return countXlsxTexts(addTexts);
    }
    return /^xl\/worksheets\/[^/]+\.xml$/.test(name)
      ? countXlsxCells(addCells, addRows)
      : undefined;
  };
  try {
    const directory = readDirectory(bytes);
    const found: { name: string; crc: number; size: number }[] = [];
    unzip(bytes, (name) => {
      const entry = { name, crc: 0, size: 0 };
      found.push(entry);
      const countPart = partCounter(name);
      return (part) => {
        addBytes(part.length);
        entry.crc = crc32(part, entry.crc);
        entry.size += part.length;
        countPart?.(part);
      };
    });
    const isWhole = found.every(({ name, crc, size }) => {
      const entry = directory.get(name);
      return entry?.crc === crc && entry.size === size;
    });
    if (found.length === 0 || found.length !== directory.size || !isWhole) {
      throw new ReadError('damaged');
    }
  } catch (error) {
    throw asReadError(error);
  }
}
