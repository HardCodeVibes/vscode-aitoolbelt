// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type Ref,
} from 'react';

import { columnName } from '../../tables/cellText';
import type { ReadyTableView } from '../../tables/protocol';
import { visibleText } from '../../archives/visibleText';
import { t } from '../strings';
import { columnBorders, columnsBetween } from './columns';
import { cellId, cellTitle, GridRow, ROW_HEIGHT, shownText } from './GridRow';
import { GRID_ID, KeyField, type KeyFieldHandle } from './KeyField';
import { firstDataRow } from './localEdit';
import type { MenuKind } from './Menu';
import { measureNames } from './nameWidths';
import { blockOf, type Size } from './selection';
import { rowNumberAt, type EditorState, type TableState } from './tableState';
import type { TableStore } from './tableStore';

/** Rows that are drawn above and below the visible ones. */
const EXTRA_ROWS = 15;
/** Pixels that are drawn left and right of the visible part. */
const EXTRA_WIDTH = 200;
/** The columns are calculated again after this many pixels. */
const SCROLL_STEP = 50;
/** Until the real size is known. */
const START_SIZE = { height: 600, width: 800 };

export interface TableGridHandle {
  focus: () => void;
}

export interface TableGridProps {
  ref?: Ref<TableGridHandle>;
  store: TableStore;
  state: TableState;
  view: ReadyTableView;
  /** `column`: the column name that was clicked. */
  onMenu: (kind: MenuKind, x: number, y: number, column: number) => void;
}

type DragKind = 'cells' | 'rows' | 'columns';

function catchFocus(focus: () => void): void {
  const { activeElement } = document;
  // Without `hasFocus`, the view would take the focus from another part of VS Code.
  if (document.hasFocus() && (activeElement === null || activeElement === document.body)) {
    focus();
  }
}

/** The cell, row number or column name below the mouse. */
function hitOf(target: EventTarget): { place?: number; column?: number } | undefined {
  const element = (target as Element).closest<HTMLElement>('[data-place], [data-column]');
  if (!element || (target as Element).closest('textarea, .width-handle')) {
    return undefined;
  }
  const { place, column } = element.dataset;
  return {
    ...(place === undefined ? {} : { place: Number(place) }),
    ...(column === undefined ? {} : { column: Number(column) }),
  };
}

/** The table. Only the rows and columns in view are in the document. */
export function TableGrid({ ref, store, state, view, onMenu }: TableGridProps) {
  const { rows, selection, editor, widths } = state;
  const { active } = selection;
  const block = blockOf(selection);
  const grid = useRef<HTMLDivElement>(null);
  const keyField = useRef<KeyFieldHandle>(null);
  const dragKind = useRef<DragKind>(undefined);
  const [size, setSize] = useState(START_SIZE);
  const [firstInView, setFirstInView] = useState(() => Math.floor(store.scroll.top / ROW_HEIGHT));
  const [left, setLeft] = useState(() => store.scroll.left);

  const nameWidths = useMemo(() => measureNames(view.header ?? []), [view.header]);
  const borders = useMemo(
    () => columnBorders(view.columns, view.widthHints, nameWidths, widths),
    [view.columns, view.widthHints, nameWidths, widths],
  );
  const gutter = Math.max(46, String(view.totalRows).length * 8 + 20);
  const width = gutter + (borders.at(-1) ?? 0);

  /** In Write mode, the field over the active cell has the keys, else the table. */
  const [focusOwner] = useState(() => (): void => {
    const owner = keyField.current ?? grid.current;
    owner?.focus({ preventScroll: true });
  });
  useImperativeHandle(ref, () => ({ focus: focusOwner }));

  const readScroll = (element: HTMLElement): void => {
    store.setScroll(element.scrollTop, element.scrollLeft);
    setFirstInView(Math.floor(element.scrollTop / ROW_HEIGHT));
    setLeft(Math.floor(element.scrollLeft / SCROLL_STEP) * SCROLL_STEP);
  };

  useLayoutEffect(() => {
    // The place from before the table loaded again.
    const { top, left: x } = store.scroll;
    if (grid.current) {
      grid.current.scrollTop = top;
      grid.current.scrollLeft = x;
    }
  }, [store]);

  useEffect(() => {
    const element = grid.current;
    if (!element) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      setSize({
        height: element.clientHeight || START_SIZE.height,
        width: element.clientWidth || START_SIZE.width,
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  // The active cell moved by a key: bring it into view.
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element || !store.takeReveal()) {
      return;
    }
    const top = active.place * ROW_HEIGHT;
    // The column names cover one row.
    const height = (element.clientHeight || START_SIZE.height) - 2 * ROW_HEIGHT;
    element.scrollTop = Math.max(Math.min(element.scrollTop, top), top - height);
    const start = borders[active.column] ?? 0;
    const end = borders[active.column + 1] ?? start;
    const inView = (element.clientWidth || START_SIZE.width) - gutter;
    element.scrollLeft = Math.min(Math.max(element.scrollLeft, end - inView), start);
    readScroll(element);
  });

  // Nothing in this view has the focus: then the table has it. A menu or an editor that goes away
  // must not take the focus with it.
  useLayoutEffect(() => {
    if (keyField.current && document.activeElement === grid.current) {
      focusOwner(); // Write is on now
    }
    catchFocus(focusOwner);
  });
  useEffect(() => {
    const onFocus = (): void => {
      catchFocus(focusOwner);
    };
    const onFocusOut = (event: FocusEvent): void => {
      if (event.relatedTarget === null) {
        window.setTimeout(onFocus);
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, [focusOwner]);

  const inView = Math.ceil(size.height / ROW_HEIGHT);
  // The list can be shorter now, before the scroll position follows.
  const from = Math.max(0, Math.min(firstInView, view.shownRows - inView) - EXTRA_ROWS);
  const to = Math.min(view.shownRows, from + inView + 2 * EXTRA_ROWS);
  const { from: fromColumn, to: toColumn } = columnsBetween(
    borders,
    left - EXTRA_WIDTH,
    left + size.width + EXTRA_WIDTH,
  );

  useEffect(() => {
    store.showPlaces(from, to);
  }, [store, from, to]);

  // The mouse can leave the table while its button is down.
  useEffect(() => {
    const onMove = (event: MouseEvent): void => {
      const box = grid.current?.getBoundingClientRect();
      if (event.buttons === 0) {
        // The button went up outside of the window.
        dragKind.current = undefined;
      }
      if (dragKind.current !== 'cells' || !box || box.height === 0) {
        return;
      }
      const { clientX: x, clientY: y } = event;
      const by: Size = {
        rows: y > box.bottom ? 1 : y < box.top ? -1 : 0,
        columns: x > box.right ? 1 : x < box.left ? -1 : 0,
      };
      if (by.rows !== 0 || by.columns !== 0) {
        store.move(by, true);
      }
    };
    const onUp = (): void => {
      dragKind.current = undefined;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [store]);

  const selectHit = (hit: { place?: number; column?: number }, extend: boolean): void => {
    if (hit.place !== undefined && hit.column !== undefined) {
      store.select(hit.place, hit.column, extend);
    } else if (hit.place !== undefined) {
      store.selectRow(hit.place, extend);
    } else if (hit.column !== undefined) {
      store.selectColumn(hit.column, extend);
    }
  };

  const onMouseDown = (event: ReactMouseEvent): void => {
    const hit = hitOf(event.target);
    if (event.button !== 0 || !hit) {
      return;
    }
    dragKind.current =
      hit.place === undefined ? 'columns' : hit.column === undefined ? 'rows' : 'cells';
    selectHit(hit, event.shiftKey);
  };

  const onMouseOver = (event: ReactMouseEvent): void => {
    const kind = dragKind.current;
    if (kind === undefined) {
      return;
    }
    if (event.buttons === 0) {
      // The button went up outside of the window.
      dragKind.current = undefined;
      return;
    }
    const { place, column } = hitOf(event.target) ?? {};
    if (kind === 'rows' && place !== undefined) {
      store.selectRow(place, true);
    } else if (kind === 'columns' && column !== undefined) {
      store.selectColumn(column, true);
    } else if (kind === 'cells' && place !== undefined && column !== undefined) {
      store.select(place, column, true);
    }
  };

  const onContextMenu = (event: ReactMouseEvent): void => {
    if ((event.target as Element).closest('textarea')) {
      return;
    }
    event.preventDefault();
    const hit = hitOf(event.target);
    if (!hit) {
      return;
    }
    const { place = block.from, column = block.column } = hit;
    const isRow = place >= block.from && place < block.to;
    const isColumn = column >= block.column && column < block.column + block.columns;
    const isWhole =
      hit.place === undefined
        ? block.to - block.from >= view.shownRows
        : hit.column !== undefined || block.columns === view.columns;
    if (!isRow || !isColumn || !isWhole) {
      selectHit(hit, false);
    }
    const kind = hit.place === undefined ? 'column' : hit.column === undefined ? 'row' : 'cell';
    onMenu(kind, event.clientX, event.clientY, column);
  };

  const openMenuByKey = (): void => {
    const cell = document.getElementById(cellId(active.place, active.column));
    const box = (cell ?? grid.current)?.getBoundingClientRect();
    onMenu('cell', box?.left ?? 0, box?.bottom ?? 0, active.column);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (editor || event.nativeEvent.isComposing) {
      return; // the key field has it
    }
    const isCommand = (event.ctrlKey || event.metaKey) && !event.altKey;
    const key = event.key.toLowerCase();
    const page = Math.max(1, inView - 3);
    const ends = { rows: isCommand ? view.shownRows : 0, columns: view.columns };
    const move: Size | undefined = {
      Home: { rows: -ends.rows, columns: -ends.columns },
      End: ends,
      ...(isCommand
        ? {}
        : {
            ArrowDown: { rows: 1, columns: 0 },
            ArrowUp: { rows: -1, columns: 0 },
            ArrowLeft: { rows: 0, columns: -1 },
            ArrowRight: { rows: 0, columns: 1 },
            PageDown: { rows: page, columns: 0 },
            PageUp: { rows: -page, columns: 0 },
          }),
    }[event.key];
    if (move && !event.altKey) {
      store.move(move, event.shiftKey);
    } else if (isCommand && key === 'c') {
      event.stopPropagation(); // else VS Code copies the selected text of the page
      store.copy();
    } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      openMenuByKey();
    } else if (!view.write) {
      return;
    } else if (isCommand && key === 'v') {
      event.stopPropagation();
      store.paste();
    } else if (isCommand || event.altKey) {
      return;
    } else if (event.key === 'Tab' && state.isPaused) {
      // The rest of an input that got lost. It must not go to a button either.
      store.refuse();
    } else if (event.key === 'Escape') {
      store.resume();
    } else if (event.key === 'F2') {
      store.editByKey();
    } else if (event.key === 'Enter') {
      store.editActive();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      store.clearCells();
    } else {
      return;
    }
    event.preventDefault();
  };

  const isActiveDrawn =
    active.place >= from &&
    active.place < to &&
    active.column >= fromColumn &&
    active.column < toColumn;
  const numberOffset = 1 - firstDataRow(view);
  const nameEditor = editor?.place === undefined ? editor : undefined;
  const cellEditor = editor?.place === undefined ? undefined : editor;
  const styleAt = (place: number, column: number): CSSProperties => ({
    top: place * ROW_HEIGHT,
    left: gutter + (borders[column] ?? 0),
    minWidth: (borders[column + 1] ?? 0) - (borders[column] ?? 0),
  });
  const onRefuse = (): void => {
    store.refuse();
  };
  const closeWith =
    ({ id }: EditorState) =>
    (value: string | undefined, by: Size | undefined): void => {
      store.closeEditor(id, value, by);
      if (by) {
        focusOwner();
      }
    };
  /** What a screen reader says for the active cell. */
  const activeLabel = (): string => {
    const name = view.header?.[active.column]?.text ?? '';
    const number = rowNumberAt(view, rows, active.place);
    const text = rows.get(active.place)?.row.cells[active.column]?.text ?? '';
    return t(
      '{0}, row {1}: {2}',
      name === '' ? columnName(active.column) : visibleText(name),
      number === undefined ? '' : number + numberOffset,
      visibleText(text),
    );
  };

  return (
    <div className="table">
      <div
        ref={grid}
        id={GRID_ID}
        className="grid"
        role="grid"
        tabIndex={view.write ? -1 : 0}
        aria-label={t('Table')}
        aria-multiselectable
        aria-readonly={!view.write}
        aria-rowcount={view.shownRows + 1}
        aria-colcount={view.columns + 1}
        aria-activedescendant={isActiveDrawn ? cellId(active.place, active.column) : undefined}
        // The menu of VS Code has Copy and Paste entries that do not know the table.
        data-vscode-context='{"preventDefaultContextMenuItems": true}'
        onScroll={(event) => {
          readScroll(event.currentTarget);
        }}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          if (event.target === event.currentTarget) {
            keyField.current?.focus();
          }
        }}
        onMouseDown={onMouseDown}
        onMouseOver={onMouseOver}
        onContextMenu={onContextMenu}
        onDoubleClick={(event) => {
          const { place, column } = hitOf(event.target) ?? {};
          if (place !== undefined && column !== undefined) {
            // The list can be another one than at the first click.
            store.select(place, column, false);
            store.editActive();
          } else if (column !== undefined) {
            store.editName(column);
          }
        }}
      >
        <div className="head" role="row" aria-rowindex={1} style={{ width }}>
          <div className="corner" role="columnheader" aria-colindex={1} style={{ width: gutter }} />
          {Array.from({ length: toColumn - fromColumn }, (_, index) => {
            const column = fromColumn + index;
            const start = borders[column] ?? 0;
            const columnWidth = (borders[column + 1] ?? start) - start;
            const name = view.header?.[column];
            const text = view.header ? (name?.text ?? '') : columnName(column);
            return (
              <div
                key={column}
                className={name?.isChanged ? 'column-name changed' : 'column-name'}
                role="columnheader"
                aria-colindex={column + 2}
                aria-label={text === '' ? t('Column {0}', columnName(column)) : undefined}
                data-column={column}
                title={name && cellTitle(name)}
                style={{ left: gutter + start, width: columnWidth }}
              >
                <span className="column-text">{shownText(text)}</span>
                <WidthHandle
                  width={columnWidth}
                  onWidth={(next) => {
                    store.setWidth(column, next);
                  }}
                />
              </div>
            );
          })}
          {nameEditor && (
            <KeyField
              key={nameEditor.id}
              editor={nameEditor}
              style={{ ...styleAt(0, nameEditor.column), top: 0 }}
              onRefuse={onRefuse}
              onClose={closeWith(nameEditor)}
            />
          )}
        </div>
        <div
          className="rows"
          role="rowgroup"
          style={{ width, height: view.shownRows * ROW_HEIGHT }}
        >
          {Array.from({ length: Math.max(0, to - from) }, (_, index) => {
            const place = from + index;
            const isSelected = place >= block.from && place < block.to;
            const number = rowNumberAt(view, rows, place);
            return (
              <GridRow
                key={place}
                row={rows.get(place)?.row}
                place={place}
                label={number === undefined ? '' : String(number + numberOffset)}
                fromColumn={fromColumn}
                toColumn={toColumn}
                borders={borders}
                gutter={gutter}
                selectedFrom={isSelected ? block.column : 0}
                selectedTo={isSelected ? block.column + block.columns : 0}
                activeColumn={place === active.place ? active.column : -1}
                write={view.write}
                search={view.search}
              />
            );
          })}
          {view.write && (
            <KeyField
              ref={keyField}
              editor={cellEditor}
              style={styleAt(
                cellEditor?.place ?? active.place,
                cellEditor?.column ?? active.column,
              )}
              cell={{
                id: isActiveDrawn ? cellId(active.place, active.column) : undefined,
                label: activeLabel(),
              }}
              onStart={() => store.startTyping()}
              onPaste={() => {
                store.paste();
              }}
              onCopy={() => {
                store.copy();
              }}
              onRefuse={onRefuse}
              onClose={(value, by) => {
                if (cellEditor) {
                  closeWith(cellEditor)(value, by);
                }
              }}
            />
          )}
        </div>
      </div>
      {view.shownRows === 0 && (
        <p className="empty" role="status">
          {view.search === '' ? t('This table is empty.') : t('No rows match your search.')}
        </p>
      )}
    </div>
  );
}

/** The right border of a column name. */
function WidthHandle(props: { width: number; onWidth: (width: number) => void }) {
  return (
    <span
      className="width-handle"
      aria-hidden="true"
      onMouseDown={(event) => {
        if (event.button !== 0) {
          return;
        }
        const start = event.clientX;
        const { width, onWidth } = props;
        const onMove = (move: MouseEvent): void => {
          onWidth(width + move.clientX - start);
        };
        const onUp = (): void => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      }}
    />
  );
}
