// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { ReadyArchiveView } from '../../archives/protocol';
import { parentOf } from './format';

/** Which rows are selected, and which row the keyboard is on. No React here. */
export interface ListState {
  view: ReadyArchiveView;
  /** Path -> place in `view.rows`. */
  index: ReadonlyMap<string, number>;
  selected: ReadonlySet<string>;
  /** The row in the tab order. Undefined only when there are no rows. */
  active: string | undefined;
  /** Where a selection with Shift starts. */
  anchor: string | undefined;
}

export type SelectMode = 'only' | 'toggle' | 'range';

const NOTHING: ReadonlySet<string> = new Set();

export function startList(view: ReadyArchiveView): ListState {
  const index = new Map(view.rows.map(({ path }, place) => [path, place]));
  const wanted = new Set(view.select?.paths);
  const found = view.rows.filter(({ path }) => wanted.has(path)).map(({ path }) => path);
  return {
    view,
    index,
    selected: found.length === 0 ? NOTHING : new Set(found),
    active: found[0] ?? view.rows[0]?.path,
    anchor: found[0],
  };
}

/** Takes a new view. Paths that still exist stay selected, except when the view selects others. */
export function updateList(state: ListState, view: ReadyArchiveView): ListState {
  const next = startList(view);
  if (next.selected.size > 0) {
    return next;
  }
  const { index } = next;
  const { anchor } = state;
  return {
    ...next,
    selected: new Set([...state.selected].filter((path) => index.has(path))),
    active: nextActive(state, next) ?? next.active,
    anchor: anchor !== undefined && index.has(anchor) ? anchor : undefined,
  };
}

function nextActive(state: ListState, { view, index }: ListState): string | undefined {
  const { active, view: before } = state;
  if (active !== undefined && index.has(active)) {
    return active;
  }
  if (view.search !== '' || before.search !== '') {
    return undefined;
  }
  if (view.folder !== before.folder) {
    return folderBelow(view.folder, before.folder);
  }
  if (active === undefined) {
    return undefined;
  }
  // The row is gone: take the next one that is still there, else the one before.
  const place = state.index.get(active) ?? 0;
  const isThere = ({ path }: { path: string }): boolean => index.has(path);
  return (before.rows.slice(place).find(isThere) ?? before.rows.slice(0, place).findLast(isThere))
    ?.path;

  /** After going up: the folder that the user came from. */
  function folderBelow(folder: string, child: string): string | undefined {
    let path = child;
    while (path !== '' && !(parentOf(path) === folder && index.has(path))) {
      path = parentOf(path);
    }
    return path === '' ? undefined : path;
  }
}

export function selectRow(state: ListState, path: string, mode: SelectMode): ListState {
  if (mode === 'range') {
    const from = state.index.get(state.anchor ?? state.active ?? path) ?? 0;
    const to = state.index.get(path) ?? 0;
    const rows = state.view.rows.slice(Math.min(from, to), Math.max(from, to) + 1);
    return {
      ...state,
      selected: new Set(rows.map((row) => row.path)),
      active: path,
      anchor: state.view.rows[from]?.path,
    };
  }
  const selected = new Set(mode === 'only' ? [] : state.selected);
  if (!selected.delete(path)) {
    selected.add(path);
  }
  return { ...state, selected, active: path, anchor: path };
}

export function selectAll(state: ListState): ListState {
  return { ...state, selected: new Set(state.index.keys()) };
}

export function selectNothing(state: ListState): ListState {
  return { ...state, selected: NOTHING, anchor: undefined };
}

/** Moves the keyboard row. The selection stays. */
export function activate(state: ListState, path: string): ListState {
  return { ...state, active: path };
}
