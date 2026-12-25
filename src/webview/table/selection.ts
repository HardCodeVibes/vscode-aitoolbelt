// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the selected block of the table. Places are in the shown list, they are not row numbers.

export interface CellPlace {
  place: number;
  column: number;
}

export interface Selection {
  /** The cell that the keyboard is on. */
  active: CellPlace;
  /** The other corner of the block. */
  anchor: CellPlace;
}

export interface Size {
  rows: number;
  columns: number;
}

function within(value: number, count: number): number {
  return Math.max(0, Math.min(value, count - 1));
}

function inTable({ place, column }: CellPlace, size: Size): CellPlace {
  return { place: within(place, size.rows), column: within(column, size.columns) };
}

export function selectCell(place: number, column: number): Selection {
  const cell = { place, column };
  return { active: cell, anchor: cell };
}

/** Moves the active cell and stops at the borders. With `extend` the anchor stays. */
export function moveSelection(
  selection: Selection,
  by: Size,
  size: Size,
  extend: boolean,
): Selection {
  const { active, anchor } = selection;
  const next = inTable({ place: active.place + by.rows, column: active.column + by.columns }, size);
  return { active: next, anchor: extend ? anchor : next };
}

/** After a change of the table. */
export function fitSelection({ active, anchor }: Selection, size: Size): Selection {
  return { active: inTable(active, size), anchor: inTable(anchor, size) };
}

/** `to` is not part of the block, as in the messages. */
export function blockOf({ active, anchor }: Selection): {
  from: number;
  to: number;
  column: number;
  columns: number;
} {
  const column = Math.min(active.column, anchor.column);
  return {
    from: Math.min(active.place, anchor.place),
    to: Math.max(active.place, anchor.place) + 1,
    column,
    columns: Math.max(active.column, anchor.column) + 1 - column,
  };
}
