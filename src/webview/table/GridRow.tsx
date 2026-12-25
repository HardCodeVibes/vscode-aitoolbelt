// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { Fragment, memo, type ReactNode } from 'react';

import type { ShownCell, ShownRow } from '../../tables/protocol';
import { visibleLines, visibleText } from '../../archives/visibleText';
import { t } from '../strings';

/** Same as in table.css. */
export const ROW_HEIGHT = 24;

/** One line: a line break is shown as an icon. Many fonts have no sign for it. */
export function shownText(text: string): ReactNode {
  const lines = text.split(/\r?\n/);
  if (lines.length === 1) {
    return visibleText(text);
  }
  return lines.map((line, index) => (
    <Fragment key={index}>
      {index > 0 && <span className="codicon codicon-newline" aria-hidden="true" />}
      {/* The space keeps the words apart for screen readers. */}
      {index > 0 && ' '}
      {visibleText(line)}
    </Fragment>
  ));
}

export function cellTitle(cell: ShownCell): string | undefined {
  const lines = [
    ...(cell.text === '' ? [] : [visibleLines(cell.text) + (cell.isCut ? '...' : '')]),
    ...(cell.formula === undefined ? [] : [t('Formula: {0}', `=${visibleLines(cell.formula)}`)]),
    ...(cell.isChanged ? [t('Changed')] : []),
  ];
  return lines.length === 0 ? undefined : lines.join('\n');
}

/** The parts of a text that match the search have a mark. */
function markedText(text: string, search: string): ReactNode {
  const wanted = search.toLowerCase();
  const lower = text.toLowerCase();
  // A few characters are longer in lower case. Then the places do not fit.
  if (wanted === '' || lower.length !== text.length || !lower.includes(wanted)) {
    return shownText(text);
  }
  const parts: ReactNode[] = [];
  let end = 0;
  for (let at = lower.indexOf(wanted); at !== -1; at = lower.indexOf(wanted, end)) {
    parts.push(<Fragment key={`before ${at}`}>{shownText(text.slice(end, at))}</Fragment>);
    end = at + wanted.length;
    parts.push(<mark key={at}>{shownText(text.slice(at, end))}</mark>);
  }
  parts.push(<Fragment key="end">{shownText(text.slice(end))}</Fragment>);
  return parts;
}

export interface GridRowProps {
  /** Undefined: not loaded yet. */
  row: ShownRow | undefined;
  place: number;
  /** The number that the user sees. */
  label: string;
  /** Without `toColumn`. */
  fromColumn: number;
  toColumn: number;
  borders: readonly number[];
  gutter: number;
  /** The selected columns, without `selectedTo`. */
  selectedFrom: number;
  selectedTo: number;
  /** -1: another row has the active cell. */
  activeColumn: number;
  write: boolean;
  search: string;
}

export function cellId(place: number, column: number): string {
  return `cell-${place}-${column}`;
}

export const GridRow = memo(function GridRow(props: GridRowProps) {
  const { row, place, label, borders, gutter } = props;
  const columns = Array.from(
    { length: props.toColumn - props.fromColumn },
    (_, index) => props.fromColumn + index,
  );
  return (
    <div className="row" role="row" aria-rowindex={place + 2} style={{ top: place * ROW_HEIGHT }}>
      <div
        className="row-number"
        role="rowheader"
        aria-colindex={1}
        aria-label={label === '' ? undefined : t('Row {0}', label)}
        data-place={place}
        style={{ width: gutter }}
      >
        {label}
      </div>
      {columns.map((column) => {
        const cell = row?.cells[column];
        const left = borders[column] ?? 0;
        const isSelected = column >= props.selectedFrom && column < props.selectedTo;
        const classes = [
          'cell',
          cell?.kind === 'number' && 'number',
          cell?.isChanged && 'changed',
          isSelected && 'selected',
          column === props.activeColumn && 'active',
        ];
        return (
          <div
            key={column}
            id={cellId(place, column)}
            className={classes.filter(Boolean).join(' ')}
            role="gridcell"
            aria-colindex={column + 2}
            aria-selected={isSelected}
            aria-readonly={!props.write}
            data-place={place}
            data-column={column}
            title={cell && cellTitle(cell)}
            style={{ left: gutter + left, width: (borders[column + 1] ?? left) - left }}
          >
            {cell && markedText(cell.text, props.search)}
          </div>
        );
      })}
    </div>
  );
});
