// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { CellValue } from 'exceljs';

import type { Cell } from './types';

const EMPTY: Cell = { text: '', kind: 'empty' };

/** UTC parts only, so the time zone of the computer changes nothing. */
function dateCell(date: Date): Cell {
  if (Number.isNaN(date.getTime())) {
    return { text: '', kind: 'error' };
  }
  const iso = date.toISOString();
  const [day = '', time = ''] = iso.split('T');
  const text = time === '00:00:00.000Z' ? day : `${day} ${time.slice(0, 8)}`;
  return { text, kind: 'date' };
}

/** Longer binary values are cut. */
const MAX_HEX_BYTES = 1000;

function hex(bytes: Uint8Array): string {
  const shown = Array.from(bytes.subarray(0, MAX_HEX_BYTES), (byte) =>
    byte.toString(16).padStart(2, '0'),
  );
  return `0x${shown.join('')}${bytes.length > MAX_HEX_BYTES ? '...' : ''}`;
}

/** Nested values of Parquet. JSON has no bigint and no bytes. */
function json(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === 'bigint') {
      return item.toString();
    }
    return item instanceof Uint8Array ? hex(item) : item;
  });
}

/** The kind of a text in a CSV file. Only for the look: the text stays as it is in the file. */
export function textKind(text: string): 'empty' | 'number' | 'text' {
  if (text === '') {
    return 'empty';
  }
  return /^-?\d+(\.\d+)?$/.test(text) ? 'number' : 'text';
}

/**
 * A number of an Excel or ODS file. Excel shows at most 15 digits, so 3.3000000000000003 is 3.3.
 * Whole numbers stay exact: they can be long IDs of other programs.
 */
export function spreadsheetNumber(value: number): Cell {
  const shown = Number.isInteger(value) ? value : Number(value.toPrecision(15));
  return { text: shown.toString(), kind: 'number' };
}

/** A plain value of hucre or hyparquet. */
export function toCell(value: unknown): Cell {
  if (value === null || value === undefined || value === '') {
    return { ...EMPTY };
  }
  if (typeof value === 'string') {
    return { text: value, kind: 'text' };
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return { text: value.toString(), kind: 'number' };
  }
  if (typeof value === 'boolean') {
    return { text: value ? 'TRUE' : 'FALSE', kind: 'boolean' };
  }
  if (value instanceof Date) {
    return dateCell(value);
  }
  return { text: value instanceof Uint8Array ? hex(value) : json(value), kind: 'text' };
}

/** Day 0 of Excel: ExcelJS and hucre do not use the same one. */
const DAYS_ZERO: readonly string[] = ['1899-12-30', '1899-12-31'];
/** Day 0 of the 1904 date system. It is a real date too, so only a time makes it day 0. */
const DAY_ZERO_1904 = '1904-01-01';

/** A time without a date comes as a time on day 0. */
function excelDateCell(date: Date, date1904: boolean): Cell {
  const cell = dateCell(date);
  const [day = '', time] = cell.text.split(' ');
  if (date1904) {
    return day === DAY_ZERO_1904 && time !== undefined ? { ...cell, text: time } : cell;
  }
  return DAYS_ZERO.includes(day) ? { ...cell, text: time ?? '00:00:00' } : cell;
}

/** A time that can be longer than a day or below zero, for example 40:00:00. */
export function durationCell(milliseconds: number): Cell {
  const seconds = Math.floor(Math.round(Math.abs(milliseconds)) / 1000);
  if (!Number.isFinite(seconds)) {
    return { text: '', kind: 'error' };
  }
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const text = parts.map((part) => part.toString().padStart(2, '0')).join(':');
  return { text: milliseconds < 0 && seconds > 0 ? `-${text}` : text, kind: 'date' };
}

/**
 * A cell value of an Excel file, from ExcelJS or hucre. A formula shows its stored result, or itself
 * without one. `date1904`: the workbook counts its days from 1904.
 */
export function excelCell(value: CellValue, date1904 = false): Cell {
  if (value instanceof Date) {
    return excelDateCell(value, date1904);
  }
  if (typeof value === 'number') {
    return spreadsheetNumber(value);
  }
  if (value === null || typeof value !== 'object') {
    return toCell(value);
  }
  if ('error' in value) {
    return { text: value.error, kind: 'error' };
  }
  if ('richText' in value) {
    return toCell(value.richText.map((part) => part.text).join(''));
  }
  if ('hyperlink' in value) {
    // The text of a link can be rich text, although the types say string.
    return excelCell(value.text, date1904);
  }
  // `sharedFormula` is only the address of the first cell with this formula.
  const { formula, result } = value;
  if (result === undefined) {
    return formula === undefined ? { ...EMPTY } : { text: `=${formula}`, kind: 'text', formula };
  }
  const cell = excelCell(result, date1904);
  return formula === undefined ? cell : { ...cell, formula };
}

/** 0 -> 'A', 25 -> 'Z', 26 -> 'AA' */
export function columnName(index: number): string {
  const letter = String.fromCharCode('A'.charCodeAt(0) + (index % 26));
  return index < 26 ? letter : columnName(Math.floor(index / 26) - 1) + letter;
}
