// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: what the user did and the extension has not done yet.

import type { TableEdit } from '../../tables/csv/edit';
import type { ReadyTableView, TableFromWebview } from '../../tables/protocol';
import { editRows, editView, type LoadedRows } from './localEdit';

export type CopyMessage = Omit<Extract<TableFromWebview, { type: 'copy' }>, 'version'>;

interface OpenStep {
  id: number;
  /** Only the first step is on its way. The others wait for its answer. */
  isSent?: true;
  /** The table changed since it was sent, so its row numbers can be wrong now. */
  isOutdated?: true;
}

/** What the user did and the extension has not done yet, in this order. */
export type Step =
  | (OpenStep & { kind: 'edit'; edit: TableEdit })
  | (OpenStep & { kind: 'paste'; row: number; column: number })
  | (OpenStep & { kind: 'copy'; message: CopyMessage });

export function editOf(step: Step): TableEdit | undefined {
  return step.kind === 'edit' && !step.isOutdated ? step.edit : undefined;
}

/** True when the edit gives rows or columns other numbers. */
export function isMoving(step: Step): boolean {
  return step.kind === 'edit' && step.edit.kind !== 'setCells';
}

export function messageOf(step: Step, version: number): TableFromWebview {
  switch (step.kind) {
    case 'edit':
      return { type: 'edit', id: step.id, version, edit: step.edit };
    case 'paste':
      return {
        type: 'paste',
        id: step.id,
        version,
        row: step.row,
        column: step.column,
      };
    case 'copy':
      return { ...step.message, version };
  }
}

/** The whole text that an open edit writes into a cell. In the rows, a long text is cut. */
export function openText(steps: readonly Step[], row: number, column: number): string | undefined {
  const last = steps.findLastIndex(isMoving);
  for (const step of steps.slice(last + 1).toReversed()) {
    const edit = editOf(step);
    if (edit?.kind === 'setCells') {
      const text = edit.values[row - edit.row]?.[column - edit.column];
      if (text !== undefined) {
        return text;
      }
    }
  }
  return undefined;
}

/** The table of the extension with the open steps on top of it. */
export function withSteps(
  table: ReadyTableView,
  sentRows: LoadedRows,
  steps: readonly Step[],
): { view: ReadyTableView; rows: LoadedRows } {
  let view = table;
  let rows = sentRows;
  for (const step of steps) {
    const edit = editOf(step);
    if (edit) {
      rows = editRows(rows, view, edit);
      view = editView(view, edit);
    }
  }
  return { view, rows };
}
