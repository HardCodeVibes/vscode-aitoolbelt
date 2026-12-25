// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { KeyboardEvent } from 'react';

import { visibleText } from '../../archives/visibleText';
import type { ReadyTableView } from '../../tables/protocol';
import { t } from '../strings';
import type { TableStore } from './tableStore';

export interface FooterProps {
  view: ReadyTableView;
  store: TableStore;
  /** After a click on a button, the keys work in the table again. */
  onFocusTable: () => void;
}

function rowsText({ search, shownRows, totalRows }: ReadyTableView): string {
  if (search !== '') {
    return totalRows === 1
      ? t('{0} of 1 row', shownRows)
      : t('{0} of {1} rows', shownRows, totalRows);
  }
  return totalRows === 1 ? t('1 row') : t('{0} rows', totalRows);
}

function changesText(changes: NonNullable<ReadyTableView['changes']>): string {
  if (changes.count === undefined) {
    return t('Unsaved changes');
  }
  return changes.count === 1 ? t('1 unsaved change') : t('{0} unsaved changes', changes.count);
}

function SheetTabs({ view, store, onFocusTable }: FooterProps) {
  const { sheets, sheet } = view;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const last = sheets.length - 1;
    const next = {
      ArrowRight: sheet === last ? 0 : sheet + 1,
      ArrowLeft: sheet === 0 ? last : sheet - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
      store.setSheet(next); // the focus stays: the user goes from tab to tab
    }
  };
  return (
    <div className="sheets" role="tablist" aria-label={t('Sheets')} onKeyDown={onKeyDown}>
      {sheets.map((name, index) => (
        <button
          key={index}
          type="button"
          role="tab"
          aria-selected={index === sheet}
          tabIndex={index === sheet ? 0 : -1}
          onClick={() => {
            onFocusTable();
            store.setSheet(index);
          }}
        >
          {visibleText(name)}
        </button>
      ))}
    </div>
  );
}

/** The sheets, and the line with the facts about the table. */
export function Footer({ view, store, onFocusTable }: FooterProps) {
  const [delimiter, ...details] = view.details;
  const columns = view.columns === 1 ? t('1 column') : t('{0} columns', view.columns);
  return (
    <>
      {view.sheets.length > 1 && (
        <SheetTabs view={view} store={store} onFocusTable={onFocusTable} />
      )}
      <footer className="totals">
        <span>{view.typeLabel}</span>
        {delimiter !== undefined &&
          (view.canPickDelimiter ? (
            <button
              type="button"
              title={t('Pick Delimiter')}
              onClick={() => {
                onFocusTable();
                store.send('pickDelimiter');
              }}
            >
              {delimiter}
            </button>
          ) : (
            <span>{delimiter}</span>
          ))}
        {details.map((detail) => (
          <span key={detail}>{detail}</span>
        ))}
        <span>
          <span role="status">{rowsText(view)}</span>, {columns}
        </span>
        {view.hiddenSheets > 0 && (
          <span>
            {view.hiddenSheets === 1
              ? t('1 hidden sheet')
              : t('{0} hidden sheets', view.hiddenSheets)}
          </span>
        )}
        {view.canToggleHeader && (
          <button
            type="button"
            aria-pressed={view.header !== undefined}
            onClick={() => {
              onFocusTable();
              store.setHeader(view.header === undefined);
            }}
          >
            {view.header !== undefined && (
              <span className="codicon codicon-check" aria-hidden="true" />
            )}
            {t('First Row Is Header')}
          </button>
        )}
        {view.changes && <span className="changes">{changesText(view.changes)}</span>}
      </footer>
    </>
  );
}
