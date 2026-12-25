// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

import type { TableString } from '../../tables/protocol';
import { t } from '../strings';
import { findProblem, type Command } from './commands';
import { blockOf } from './selection';
import type { TableState } from './tableState';

export type MenuKind = 'add' | 'delete' | 'cell' | 'row' | 'column';

const INSERT_ROWS: readonly Command[] = ['insertRowAbove', 'insertRowBelow'];
const INSERT_COLUMNS: readonly Command[] = ['insertColumnLeft', 'insertColumnRight'];
const ROW_GROUPS = [INSERT_ROWS, ['moveRowUp', 'moveRowDown'], ['deleteRows']] as const;

/** The groups have a line between them. */
const GROUPS: Readonly<Record<MenuKind, readonly (readonly Command[])[]>> = {
  add: [INSERT_ROWS, INSERT_COLUMNS],
  delete: [['deleteRows', 'deleteColumns']],
  cell: [['copy', 'paste'], ...ROW_GROUPS],
  row: [['copy'], ...ROW_GROUPS],
  column: [['copy'], ['rename'], INSERT_COLUMNS, ['deleteColumns']],
};

const MENU_TEXTS: Readonly<Record<MenuKind, TableString>> = {
  add: 'Add',
  delete: 'Delete',
  cell: 'Cell Actions',
  row: 'Row Actions',
  column: 'Column Actions',
};

function commandText(command: Command, state: TableState): string {
  const { from, to, columns } = blockOf(state.selection);
  switch (command) {
    case 'copy':
      return t('Copy');
    case 'paste':
      return t('Paste');
    case 'insertRowAbove':
      return t('Insert Row Above');
    case 'insertRowBelow':
      return t('Insert Row Below');
    case 'insertColumnLeft':
      return t('Insert Column Left');
    case 'insertColumnRight':
      return t('Insert Column Right');
    case 'moveRowUp':
      return t('Move Row Up');
    case 'moveRowDown':
      return t('Move Row Down');
    case 'deleteRows':
      return to - from > 1 ? t('Delete Rows') : t('Delete Row');
    case 'deleteColumns':
      return columns > 1 ? t('Delete Columns') : t('Delete Column');
    case 'rename':
      return t('Rename');
  }
}

/** In Read-only mode, only Copy is possible. */
function isShown(command: Command, { view }: TableState): boolean {
  if (command === 'copy' || view.kind !== 'ready') {
    return command === 'copy';
  }
  return view.write && (command !== 'rename' || view.header !== undefined);
}

export interface MenuProps {
  kind: MenuKind;
  state: TableState;
  onRun: (command: Command) => void;
  /** The user closed the menu with a key. */
  onCancel: () => void;
}

export function Menu({ kind, state, onRun, onCancel }: MenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const items = (): HTMLElement[] => [
    ...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []),
  ];

  useLayoutEffect(() => {
    // All entries can be disabled.
    (items()[0] ?? menu.current)?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const all = items();
    const index = all.findIndex((item) => item === document.activeElement);
    const last = all.length - 1;
    const next = {
      ArrowDown: index === last ? 0 : index + 1,
      ArrowUp: index <= 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next !== undefined) {
      all[next]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      onCancel();
    } else if (!event.repeat || (event.key !== 'Enter' && event.key !== ' ')) {
      return; // else the user still holds the key that opened the menu
    }
    event.preventDefault();
  };

  const groups = GROUPS[kind]
    .map((group) => group.filter((command) => isShown(command, state)))
    .filter((group) => group.length > 0);
  return (
    <div
      ref={menu}
      className="menu"
      role="menu"
      aria-label={t(MENU_TEXTS[kind])}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
    >
      {groups.map((group, index) => (
        <div key={group[0]} role="none" className="menu-group">
          {index > 0 && <hr />}
          {group.map((command) => {
            const problem = findProblem(state, command);
            return (
              <button
                key={command}
                type="button"
                role="menuitem"
                disabled={problem !== undefined}
                title={problem ? t(problem) : undefined}
                onClick={() => {
                  onRun(command);
                }}
              >
                {commandText(command, state)}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The menu of a right click. */
export function ContextMenu(props: MenuProps & { x: number; y: number; onAway: () => void }) {
  const { x, y, onAway, ...menuProps } = props;
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (element) {
      // The menu must not leave the window.
      element.style.left = `${Math.max(0, Math.min(x, window.innerWidth - element.offsetWidth - 4))}px`;
      element.style.top = `${Math.max(0, Math.min(y, window.innerHeight - element.offsetHeight - 4))}px`;
    }
  }, [x, y]);
  return (
    <div
      ref={box}
      className="context-menu"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          onAway();
        }
      }}
    >
      <Menu {...menuProps} />
    </div>
  );
}

/** **Add** and **Delete** in the toolbar. */
export function MenuButton(props: MenuProps & { icon: string }) {
  const { icon, kind } = props;
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div
      className="menu-button"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setIsOpen(false);
        }
      }}
    >
      <VscodeButton
        secondary
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onKeyDown={(event) => {
          // The button opens the menu on keydown. The rest of this key press must not reach the
          // first entry, which has the focus then.
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
          }
        }}
        onClick={() => {
          setIsOpen(!isOpen);
        }}
      >
        <span className={`codicon codicon-${icon}`} aria-hidden="true" /> {t(MENU_TEXTS[kind])}
        <span className="codicon codicon-chevron-down" aria-hidden="true" />
      </VscodeButton>
      {isOpen && (
        <Menu
          kind={kind}
          state={props.state}
          onRun={(command) => {
            props.onRun(command);
            setIsOpen(false);
          }}
          onCancel={() => {
            props.onCancel();
            setIsOpen(false);
          }}
        />
      )}
    </div>
  );
}
