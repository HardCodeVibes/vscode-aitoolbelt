// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from 'react';

import type { Row } from '../../archives/types';
import { t } from '../strings';
import { ArchiveRow } from './ArchiveRow';
import { activate, selectAll, selectNothing, selectRow, type ListState } from './selection';

/** The same height as in archive.css. */
const ROW_HEIGHT = 24;
/** Rows that are drawn above and below the visible ones. */
const EXTRA_ROWS = 20;
/** Until the real height is known. */
const START_HEIGHT = 600;

export interface ArchiveListHandle {
  /** Puts the keyboard focus on the active row. */
  focus: () => void;
}

export interface ArchiveListProps {
  ref?: Ref<ArchiveListHandle>;
  list: ListState;
  /** Changes the selection or the active row. */
  onChange: (change: (state: ListState) => ListState) => void;
  onOpen: (row: Row) => void;
  onUp: () => void;
  onExtract: (row: Row) => void;
  onDelete: (rows: readonly Row[]) => void;
  onRestore: (row: Row) => void;
}

function focusActive(element: HTMLElement): void {
  const row = element.querySelector<HTMLElement>('[role="row"][tabindex="0"]');
  (row ?? element).focus({ preventScroll: true });
}

function isFocusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body;
}

function scrollToRow(element: HTMLElement, place: number): void {
  const top = place * ROW_HEIGHT;
  const height = element.clientHeight || START_HEIGHT;
  if (top < element.scrollTop) {
    element.scrollTop = top;
  } else if (top + ROW_HEIGHT > element.scrollTop + height) {
    element.scrollTop = top + ROW_HEIGHT - height;
  }
}

/** The rows of a folder or a search. Only the rows in view are in the document. */
export function ArchiveList({ ref, ...props }: ArchiveListProps) {
  const { list, onChange } = props;
  const { view, active } = list;
  const { rows, write } = view;
  const activePlace = active === undefined ? -1 : (list.index.get(active) ?? -1);
  const scroller = useRef<HTMLDivElement>(null);
  /** Also true while another part of VS Code has the focus and the list gets it back. */
  const hadFocus = useRef(false);
  /** The keyboard moved: scroll to the active row and focus it. */
  const moved = useRef(false);
  const shownPlace = useRef<string>(undefined);
  const shownSelect = useRef(view.select);
  const [firstInView, setFirstInView] = useState(0);
  const [height, setHeight] = useState(START_HEIGHT);
  /** Width of the scroll bar. The header leaves this space free, so its columns fit the rows. */
  const [barWidth, setBarWidth] = useState(0);

  useImperativeHandle(ref, () => ({
    focus: () => {
      if (scroller.current) {
        focusActive(scroller.current);
      }
    },
  }));

  useEffect(() => {
    const element = scroller.current;
    if (!element) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      setHeight(element.clientHeight || START_HEIGHT);
      setBarWidth(element.offsetWidth - element.clientWidth);
    });
    observer.observe(element);
    // A row can go away while a dialog of VS Code is open.
    const onWindowFocus = (): void => {
      if (hadFocus.current && isFocusLost()) {
        focusActive(element);
      }
    };
    window.addEventListener('focus', onWindowFocus);
    return () => {
      observer.disconnect();
      window.removeEventListener('focus', onWindowFocus);
    };
  }, []);

  // After every change: a removed row must not take the scroll position or the focus with it.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) {
      return;
    }
    const place = JSON.stringify([view.folder, view.search]);
    const isNewPlace = shownPlace.current !== place;
    if (shownPlace.current === undefined && isFocusLost()) {
      hadFocus.current = true;
    }
    shownPlace.current = place;
    if (isNewPlace) {
      element.scrollTop = 0;
    }
    // New entries are selected: show the first one.
    const isNewSelect =
      view.select !== shownSelect.current &&
      active !== undefined &&
      view.select?.paths.includes(active) === true;
    shownSelect.current = view.select;
    if (isNewSelect) {
      moved.current = true;
    }
    if (isNewPlace || moved.current) {
      scrollToRow(element, Math.max(activePlace, 0));
      setFirstInView(Math.floor(element.scrollTop / ROW_HEIGHT));
    }
    // The list itself had the focus when the folder was empty.
    const needsRow = moved.current || isFocusLost() || document.activeElement === element;
    if (hadFocus.current && document.hasFocus() && needsRow) {
      focusActive(element);
    }
    moved.current = false;
    // "list" is new after every change, also when the keyboard stays on the same row.
  }, [list, view.folder, view.search, view.select, active, activePlace]);

  const inView = Math.ceil(height / ROW_HEIGHT);
  // The list can be shorter now, before the scroll position follows.
  const first = Math.max(0, Math.min(firstInView, rows.length - inView) - EXTRA_ROWS);
  const last = Math.min(rows.length, first + inView + 2 * EXTRA_ROWS + 1);
  const places = Array.from({ length: Math.max(last - first, 0) }, (_, index) => first + index);
  if (activePlace >= 0 && activePlace < first) {
    places.unshift(activePlace);
  } else if (activePlace >= last) {
    // Else the keyboard focus gets lost when the user scrolls.
    places.push(activePlace);
  }

  const move = (place: number, extend: boolean): void => {
    const path = rows[Math.max(0, Math.min(place, rows.length - 1))]?.path;
    if (path !== undefined) {
      moved.current = true;
      onChange((state) => (extend ? selectRow(state, path, 'range') : activate(state, path)));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.altKey || (event.target as Element).closest('.actions')) {
      return;
    }
    const command = event.ctrlKey || event.metaKey;
    const row = rows[activePlace];
    const page = Math.max(1, inView - 2);
    const target = {
      ArrowDown: activePlace + 1,
      ArrowUp: activePlace - 1,
      PageDown: activePlace + page,
      PageUp: activePlace - page,
      Home: 0,
      End: rows.length - 1,
    }[event.key];
    if (target !== undefined) {
      move(target, event.shiftKey);
    } else if (command) {
      if (event.key.toLowerCase() !== 'a') {
        return;
      }
      onChange(selectAll);
    } else if (event.key === 'Backspace') {
      props.onUp();
    } else if (event.key === 'Escape') {
      onChange(selectNothing);
    } else if (event.key === 'Enter' && row) {
      props.onOpen(row);
    } else if (event.key === ' ' && row) {
      onChange((state) => selectRow(state, row.path, 'toggle'));
    } else if (event.key === 'Delete' && row && write) {
      props.onDelete(
        list.selected.size === 0 ? [row] : rows.filter(({ path }) => list.selected.has(path)),
      );
    } else {
      return;
    }
    event.preventDefault();
  };

  const isEmpty = rows.length === 0;
  const header = (
    <div
      className="head"
      role={isEmpty ? undefined : 'row'}
      aria-rowindex={isEmpty ? undefined : 1}
      aria-hidden={isEmpty}
      style={{ marginRight: barWidth }}
    >
      <span role={isEmpty ? undefined : 'columnheader'}>{t('Name')}</span>
      <span role={isEmpty ? undefined : 'columnheader'} aria-label={t('Change')} />
      <span role={isEmpty ? undefined : 'columnheader'} className="number">
        {t('Size')}
      </span>
      <span role={isEmpty ? undefined : 'columnheader'} className="modified">
        {t('Modified')}
      </span>
      <span role={isEmpty ? undefined : 'columnheader'} aria-label={t('Actions')} />
    </div>
  );

  return (
    <div
      className="table"
      {...(isEmpty
        ? {}
        : {
            role: 'grid',
            'aria-label': t('Files in the archive'),
            'aria-multiselectable': true,
            'aria-rowcount': rows.length + 1,
          })}
    >
      {header}
      <div
        ref={scroller}
        className="list"
        role={isEmpty ? 'group' : 'rowgroup'}
        // An empty folder needs the focus too: Backspace goes up.
        tabIndex={isEmpty ? 0 : -1}
        aria-label={isEmpty ? t('Files in the archive') : undefined}
        onScroll={(event) => {
          setFirstInView(Math.floor(event.currentTarget.scrollTop / ROW_HEIGHT));
        }}
        onFocus={() => {
          hadFocus.current = true;
        }}
        onBlur={(event) => {
          // When the window loses the focus, the element stays the active one.
          hadFocus.current = document.activeElement === event.target;
        }}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            onChange(selectNothing);
          }
        }}
      >
        {isEmpty ? (
          <p className="empty" role="status">
            {view.search !== ''
              ? t('No files match your search.')
              : view.folder === ''
                ? t('This archive is empty.')
                : t('This folder is empty.')}
          </p>
        ) : (
          <div className="rows" role="presentation" style={{ height: rows.length * ROW_HEIGHT }}>
            {places.map((place) => {
              const row = rows[place];
              return (
                row && (
                  <ArchiveRow
                    key={row.path}
                    row={row}
                    place={place}
                    top={place * ROW_HEIGHT}
                    selected={list.selected.has(row.path)}
                    active={place === activePlace}
                    write={write}
                    showFolder={view.search !== ''}
                    onSelect={(event) => {
                      const mode = event.shiftKey
                        ? 'range'
                        : event.ctrlKey || event.metaKey
                          ? 'toggle'
                          : 'only';
                      onChange((state) => selectRow(state, row.path, mode));
                    }}
                    onActivate={() => {
                      onChange((state) => activate(state, row.path));
                    }}
                    onOpen={() => {
                      props.onOpen(row);
                    }}
                    onExtract={() => {
                      props.onExtract(row);
                    }}
                    onDelete={() => {
                      props.onDelete([row]);
                    }}
                    onRestore={() => {
                      props.onRestore(row);
                    }}
                  />
                )
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
