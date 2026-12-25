// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: what stays when the extension sends a new table: open steps, editor, selection and rows.

import type { ReadyTableView } from '../../tables/protocol';
import {
  editRows,
  editView,
  firstDataRow,
  placeOfRow,
  withoutPlace,
  type LoadedRow,
  type LoadedRows,
} from './localEdit';
import { selectCell } from './selection';
import { editOf, isMoving, type Step } from './steps';
import { FILE_CHANGED, NOT_APPLIED, rowNumberAt, type TableState } from './tableState';

export interface NewTable {
  view: ReadyTableView;
  /** The table before, without the open steps. */
  before: ReadyTableView | undefined;
  sentRows: LoadedRows;
  state: TableState;
  /** The new table is the answer to this step. */
  answer: StepAnswer | undefined;
  /** The numbers of the rows are still right. */
  isSameContent: boolean;
  /** The user chose or edited a cell since the search was sent. */
  hasMoved: boolean;
  isDrawn: (place: number) => boolean;
}

export interface StepAnswer {
  step: Step;
  done: boolean;
}

type Kept = Pick<
  TableState,
  'steps' | 'editor' | 'note' | 'isPaused' | 'widths' | 'selection' | 'reveal'
> & {
  sentRows: LoadedRows;
  /** The row of the active cell can be another one now. */
  isActiveOld: boolean;
};

export function keepFor(input: NewTable): Kept {
  const { view, before, sentRows, state, answer, isSameContent, hasMoved } = input;
  const { steps, editor } = state;
  const isOutdated = answer?.step.isOutdated === true;
  const isRefused = answer?.done === false;
  /** The step that made this view, and nothing else did. */
  const done = answer?.done && !isOutdated ? answer.step : undefined;
  /** The numbers of the rows can mean other rows now. */
  const isOther = !done && !isSameContent;
  const isSameList =
    before?.sheet === view.sheet &&
    before.search === view.search &&
    firstDataRow(before) === firstDataRow(view);

  // The steps behind an outdated one are newer: they belong to the table on the screen.
  const dropsAll = isOther || (isRefused && !isOutdated);
  const open = answer ? steps.slice(1) : steps;
  const kept = dropsAll
    ? open.filter((step) => step.isSent).map((step) => ({ ...step, isOutdated: true as const }))
    : open;
  const dropped = dropsAll ? steps.filter((step) => !kept.some(({ id }) => id === step.id)) : [];
  // A refused insert: the numbers of the editor and the selection were the ones after it.
  const hasMovedBack = isRefused && dropped.some(isMoving);
  const closesEditor =
    editor !== undefined &&
    (isOther ||
      hasMovedBack ||
      (!view.write && state.view.kind === 'ready') ||
      // Another list, and there is no input to protect.
      (editor.isWaiting && !done && view.version !== before?.version));
  const hasLost =
    isRefused ||
    (closesEditor && !editor.isWaiting) ||
    dropped.some((step) => step.isSent !== true || !isOther);

  let { note } = state;
  let isPaused = state.isPaused || (hasLost && (closesEditor || isOther || hasMovedBack));
  if (hasLost) {
    note = (isOther || isOutdated) && isSameList ? FILE_CHANGED : NOT_APPLIED;
  } else if (!isPaused && (done || (before && !isSameList))) {
    note = undefined;
  }

  // During a search, the changed row can be gone from the list.
  const removed =
    done && before && isSameList && view.shownRows === before.shownRows - 1
      ? changedPlace(done, before, sentRows)
      : undefined;
  const next = selectionFor(view, before, state, isSameList);
  const isUsersCellGone = hasMoved && isSameContent && !isSameList && view.search !== '';
  if (isUsersCellGone || (removed !== undefined && state.selection.active.place === removed)) {
    isPaused = true;
  }
  const shift = <T extends { place: number | undefined }>(item: T): T => moveUp(item, removed);
  return {
    isActiveOld: isOther && before !== undefined,
    sentRows:
      state.view.kind === 'ready' && isSameList
        ? keptRows(input, before, done, isOther, removed)
        : new Map(),
    steps: kept,
    editor: closesEditor ? undefined : editor && shift(editor),
    note,
    isPaused: isPaused && view.write,
    widths:
      hasMovedBack || before?.sheet !== view.sheet || (isOther && before.columns !== view.columns)
        ? new Map()
        : state.widths,
    selection: { active: shift(next.selection.active), anchor: shift(next.selection.anchor) },
    reveal: next.reveal,
  };
}

/** The place of the row that a step changed during a search. */
function changedPlace(step: Step, view: ReadyTableView, sentRows: LoadedRows): number | undefined {
  if (view.search === '') {
    return undefined;
  }
  if (step.kind === 'edit' && step.edit.kind === 'setCells') {
    return placeOfRow(sentRows, step.edit.row);
  }
  return step.kind === 'paste' ? placeOfRow(sentRows, step.row) : undefined;
}

/** The old rows stay on the screen until the new ones come. Else the table would flicker. */
function keptRows(
  input: NewTable,
  before: ReadyTableView,
  done: Step | undefined,
  isOther: boolean,
  removed: number | undefined,
): LoadedRows {
  const { view, sentRows, isDrawn } = input;
  if (isOther && before.columns !== view.columns) {
    return new Map();
  }
  const edit = done && editOf(done);
  const edited = edit ? editRows(sentRows, before, edit) : sentRows;
  const rows = new Map<number, LoadedRow>();
  for (const [place, item] of removed === undefined ? edited : withoutPlace(edited, removed)) {
    if (place < view.shownRows && (!isOther || isDrawn(place))) {
      rows.set(place, {
        row: item.row,
        isCurrent: item.isCurrent && !isOther,
        // Nobody knows here what was in the clipboard.
        hasText: item.hasText && !isOther && done?.kind !== 'paste',
        isLoaded: false,
      });
    }
  }
  return rows;
}

function selectionFor(
  view: ReadyTableView,
  before: ReadyTableView | undefined,
  state: TableState,
  isSameList: boolean,
): Pick<TableState, 'selection' | 'reveal'> {
  const { selection, rows, reveal, steps } = state;
  const { active } = selection;
  if (before?.sheet !== view.sheet) {
    return {
      selection: selectCell(0, 0),
      reveal: before ? reveal + 1 : reveal,
    };
  }
  if (isSameList || (view.search === before.search && view.search !== '')) {
    return { selection, reveal };
  }
  if (view.search !== '') {
    return { selection: selectCell(0, active.column), reveal: reveal + 1 };
  }
  // The user stays on the row that was found.
  const shown = steps
    .map(editOf)
    .reduce((table, edit) => (edit ? editView(table, edit) : table), before);
  const row = rowNumberAt(shown, rows, active.place) ?? 0;
  return {
    selection: selectCell(Math.max(0, row - firstDataRow(view)), active.column),
    reveal: reveal + 1,
  };
}

function moveUp<T extends { place: number | undefined }>(item: T, removed: number | undefined): T {
  return removed !== undefined && item.place !== undefined && item.place > removed
    ? { ...item, place: item.place - 1 }
    : item;
}
