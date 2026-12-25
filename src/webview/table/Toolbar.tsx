// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeIcon, VscodeTextfield } from '@vscode-elements/react-elements';

import { MAX_SEARCH_LENGTH, type ReadyTableView } from '../../tables/protocol';
import { t } from '../strings';
import type { Command } from './commands';
import { MenuButton } from './Menu';
import type { TableState } from './tableState';
import type { TableStore } from './tableStore';

export interface ToolbarProps {
  store: TableStore;
  state: TableState;
  view: ReadyTableView;
  onRun: (command: Command) => void;
  onFocusTable: () => void;
}

export function Toolbar({ store, state, view, onRun, onFocusTable }: ToolbarProps) {
  const setWrite = (write: boolean): void => {
    onFocusTable();
    if (view.write !== write) {
      store.setWrite(write);
    }
  };
  return (
    <header className="toolbar">
      <VscodeTextfield
        className="search"
        type="search"
        label={t('Search')}
        placeholder={t('Search')}
        maxLength={MAX_SEARCH_LENGTH}
        value={state.search}
        onInput={(event) => {
          store.setSearch((event.target as HTMLInputElement).value);
        }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
            // For the text in this field, not for the file.
            event.stopPropagation();
          }
        }}
      >
        <VscodeIcon slot="content-before" name="search" />
      </VscodeTextfield>
      {view.write && (
        <>
          <MenuButton kind="add" icon="add" state={state} onRun={onRun} onCancel={onFocusTable} />
          <MenuButton
            kind="delete"
            icon="trash"
            state={state}
            onRun={onRun}
            onCancel={onFocusTable}
          />
        </>
      )}
      <div className="mode" role="group" aria-label={t('Mode')}>
        <button
          type="button"
          aria-pressed={!view.write}
          onClick={() => {
            setWrite(false);
          }}
        >
          <span className="codicon codicon-lock" aria-hidden="true" />
          {t('Read-only')}
        </button>
        <button
          type="button"
          className="write"
          aria-pressed={view.write}
          disabled={view.readOnlyText !== undefined}
          title={view.readOnlyText ?? t('Change cells, rows and columns')}
          onClick={() => {
            setWrite(true);
          }}
        >
          <span className="codicon codicon-edit" aria-hidden="true" />
          {t('Write')}
        </button>
      </div>
    </header>
  );
}
