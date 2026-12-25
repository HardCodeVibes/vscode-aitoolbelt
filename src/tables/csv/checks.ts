// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { MAX_WRITE_BYTES } from '../limits';
import { type CsvTable } from './parse';

/** Why a CSV or TSV file can only be read. */
export type WriteProblem =
  | {
      reason:
        | 'place'
        | 'size'
        | 'empty'
        | 'encoding'
        | 'lineEnds'
        | 'delimiter'
        | 'trimWhitespace'
        | 'trimFinalNewlines'
        | 'formatter';
    }
  | { reason: 'quotes' | 'uneven'; row: number };

/** Settings of VS Code that remove something on save. */
export interface SaveSettings {
  trimsWhitespace: boolean;
  trimsFinalNewlines: boolean;
}

export interface WriteQuery extends SaveSettings {
  isWritable: boolean;
  bytes: Uint8Array; // of the file on the disk
  decodedText: string; // of "bytes", with the encoding of the document
  encodedAgain: Uint8Array; // "decodedText" with the same encoding
  table: CsvTable;
  isDelimiterClear: boolean; // also true when the user picked it
  formatterChanges: boolean;
}

/** Native, because a callback for each byte can block VS Code for seconds in a large file. */
function isSame(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.compare(a, b) === 0;
}

/** Could a setting remove cells or rows of this text on save? */
export function findSettingProblem(text: string, settings: SaveSettings): WriteProblem | undefined {
  if (settings.trimsWhitespace) {
    return { reason: 'trimWhitespace' };
  }
  // VS Code removes empty lines at the end. In a text of only one line end, this is the only row.
  if (settings.trimsFinalNewlines && /(^|\n)\r?\n$/.test(text)) {
    return { reason: 'trimFinalNewlines' };
  }
  return undefined;
}

/** The first problem, in the order of the reasons above. Undefined: the file can be changed. */
export function findWriteProblem(query: WriteQuery): WriteProblem | undefined {
  const { table } = query;
  if (!query.isWritable) {
    return { reason: 'place' };
  }
  if (query.bytes.length > MAX_WRITE_BYTES) {
    return { reason: 'size' };
  }
  // planEdit cannot change a table without rows.
  if (table.rowCount === 0) {
    return { reason: 'empty' };
  }
  if (!isSame(query.bytes, query.encodedAgain)) {
    return { reason: 'encoding' };
  }
  // Not table.text: the text of the document has only one kind of line end.
  if (hasMixedLineEnds(query.decodedText)) {
    return { reason: 'lineEnds' };
  }
  if (!query.isDelimiterClear) {
    return { reason: 'delimiter' };
  }
  const settingProblem = findSettingProblem(table.text, query);
  if (settingProblem !== undefined) {
    return settingProblem;
  }
  if (query.formatterChanges) {
    return { reason: 'formatter' };
  }
  // Quotes first: an open quote also makes a row uneven.
  if (table.badQuoteRow !== undefined) {
    return { reason: 'quotes', row: table.badQuoteRow };
  }
  if (table.unevenRow !== undefined) {
    return { reason: 'uneven', row: table.unevenRow };
  }
  return undefined;
}

/**
 * True for two kinds of line ends, and for a single \r. Line ends inside quoted cells count too,
 * because VS Code changes them as well.
 */
export function hasMixedLineEnds(text: string): boolean {
  return /\r(?!\n)/.test(text) || (text.includes('\r\n') && /(?<!\r)\n/.test(text));
}

/** Can the encoding hold the text? The two functions come from vscode.workspace. */
export async function canEncode(
  text: string,
  encode: (text: string) => Thenable<Uint8Array>,
  decode: (bytes: Uint8Array) => Thenable<string>,
): Promise<boolean> {
  return (await decode(await encode(text))) === text;
}
