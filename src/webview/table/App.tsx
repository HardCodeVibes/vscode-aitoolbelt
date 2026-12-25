// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeProgressRing } from '@vscode-elements/react-elements';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { visibleLines } from '../../archives/visibleText';
import type { ReadyTableView, TableFromWebview } from '../../tables/protocol';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import type { Command } from './commands';
import { Footer } from './Footer';
import { ContextMenu, type MenuKind } from './Menu';
import { TableGrid, type TableGridHandle } from './TableGrid';
import type { TableState } from './tableState';
import { TableStore } from './tableStore';
import { Toolbar } from './Toolbar';

export function App(props: { api: VsCodeApi<TableFromWebview, unknown> }) {
  const [store] = useState(() => new TableStore(props.api));
  const state = useSyncExternalStore(store.subscribe, store.getState);
  useEffect(() => store.connect(), [store]);

  const { view } = state;
  switch (view.kind) {
    case 'loading':
      return (
        <main className="state">
          <VscodeProgressRing />
          <p role="status">{t('Loading table...')}</p>
          <VscodeButton
            secondary
            onClick={() => {
              store.send('cancel');
            }}
          >
            {t('Cancel')}
          </VscodeButton>
        </main>
      );
    case 'error':
      return (
        <main className="state">
          <span className="codicon codicon-error state-icon" aria-hidden="true" />
          <p role="alert">{visibleLines(view.message)}</p>
          {view.canRetry && (
            <VscodeButton
              onClick={() => {
                store.send('retry');
              }}
            >
              {t('Try Again')}
            </VscodeButton>
          )}
        </main>
      );
    case 'ready':
      return <OpenTable store={store} state={state} view={view} />;
  }
}

interface OpenMenu {
  kind: MenuKind;
  x: number;
  y: number;
  column: number;
  /** The mode when it was opened. It has other entries in the other mode, so it closes then. */
  write: boolean;
}

/** An open table: toolbar, notes, table and footer. */
function OpenTable(props: { store: TableStore; state: TableState; view: ReadyTableView }) {
  const { store, state, view } = props;
  const [menu, setMenu] = useState<OpenMenu>();
  const grid = useRef<TableGridHandle>(null);
  if (menu && menu.write !== view.write) {
    setMenu(undefined);
  }

  const focusGrid = (): void => {
    // Before the menu goes away: the keyboard focus must not get lost.
    grid.current?.focus();
    setMenu(undefined);
  };
  const run = (command: Command): void => {
    focusGrid();
    store.run(command);
  };

  return (
    <main className="table-app">
      <Toolbar store={store} state={state} view={view} onRun={run} onFocusTable={focusGrid} />
      {state.note !== undefined && (
        <p className="note" role="alert">
          <span className="codicon codicon-warning" aria-hidden="true" />
          {t(state.note)}
        </p>
      )}
      {[view.note, view.readOnlyText].map(
        (text) =>
          text !== undefined && (
            <p key={text} className="note info" role="status">
              <span className="codicon codicon-info" aria-hidden="true" />
              <span>{visibleLines(text)}</span>
            </p>
          ),
      )}
      <TableGrid
        ref={grid}
        store={store}
        state={state}
        view={view}
        onMenu={(kind, x, y, column) => {
          setMenu({ kind, x, y, column, write: view.write });
        }}
      />
      <Footer view={view} store={store} onFocusTable={focusGrid} />
      {menu && (
        <ContextMenu
          key={`${menu.kind} ${menu.x} ${menu.y}`}
          kind={menu.kind}
          x={menu.x}
          y={menu.y}
          state={state}
          onRun={(command) => {
            if (command === 'rename') {
              // The clicked column, not the active one.
              focusGrid();
              store.editName(menu.column);
            } else {
              run(command);
            }
          }}
          onCancel={focusGrid}
          onAway={() => {
            setMenu(undefined);
          }}
        />
      )}
    </main>
  );
}
