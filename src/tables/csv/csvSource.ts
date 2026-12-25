// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { setImmediate as nextTurn } from 'node:timers/promises';

import { CanceledError } from '../../archives/engine/client';
import { textKind } from '../cellText';
import type { Cell, TableSource } from '../types';
import type { CsvTable } from './parse';

/** Characters to read before other work of the extension host gets a turn. */
const PART_LENGTH = 1_000_000;

function rowLength(table: CsvTable, row: number): number {
  if (table.cellsInRow(row) === 0) {
    return 0;
  }
  const { start, end } = table.rowRange(row);
  return end - start;
}

function* numbers(from: number, to: number): Generator<number> {
  for (let number = from; number < to; number++) {
    yield number;
  }
}

/** Visits rows in parts, so that a large file does not block VS Code. */
async function visitRows(
  table: CsvTable,
  rows: Iterable<number>,
  signal: AbortSignal,
  visit: (row: number) => void,
): Promise<void> {
  signal.throwIfAborted();
  let length = 0;
  for (const row of rows) {
    if (length >= PART_LENGTH) {
      length = 0;
      await nextTurn();
      signal.throwIfAborted();
    }
    visit(row);
    // Plus one: empty rows are work too.
    length += rowLength(table, row) + 1;
  }
}

/** `wanted` is in lower case. */
function hasText(table: CsvTable, row: number, wanted: string): boolean {
  // Most rows end here, without cutting out each cell. A quote can be two quotes in the file.
  if (!wanted.includes('"')) {
    const { start, end } = table.rowRange(row);
    if (!table.text.slice(start, end).toLowerCase().includes(wanted)) {
      return false;
    }
  }
  for (const column of numbers(0, table.cellsInRow(row))) {
    if (table.value(row, column).toLowerCase().includes(wanted)) {
      return true;
    }
  }
  return false;
}

/** After `dispose`, all calls reject with CanceledError, like those of a table Worker. */
export function csvSource(table: CsvTable): TableSource {
  const closed = new AbortController();
  return {
    info: {
      sheets: [{ name: '', rows: table.rowCount, columns: table.columnCount }],
      hiddenSheets: 0,
      fixedHeader: false,
    },
    async rows(_sheet, rows) {
      const result: Cell[][] = [];
      await visitRows(table, rows, closed.signal, (row) => {
        result.push(
          Array.from({ length: table.cellsInRow(row) }, (_, column) => {
            const text = table.value(row, column);
            return { text, kind: textKind(text) };
          }),
        );
      });
      return result;
    },
    async search(_sheet, text, hasHeader, signal) {
      const wanted = text.toLowerCase();
      const found: number[] = [];
      const stop = signal === undefined ? closed.signal : AbortSignal.any([closed.signal, signal]);
      await visitRows(table, numbers(hasHeader ? 1 : 0, table.rowCount), stop, (row) => {
        if (hasText(table, row, wanted)) {
          found.push(row);
        }
      });
      return found;
    },
    dispose() {
      closed.abort(new CanceledError());
    },
  };
}
