// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react';

import type { HistoryLine } from '../../api/types';
import { t } from '../strings';
import { Method } from './EndpointBar';
import { formatWhen, shortUrl, statusClass } from './historyText';
import { useKeptFocus } from './useKeptFocus';
import type { ViewState } from './viewState';

interface Props {
  lines: HistoryLine[];
  selectedId: string | undefined;
  focusRow: ViewState['focusRow'];
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
}

export function History({ lines, selectedId, focusRow, onOpen, onDelete, onClear }: Props) {
  const section = useRef<HTMLElement>(null);
  const [focusedId, setFocusedId] = useState<string>();
  const keptFocus = useKeptFocus(() => {
    section.current?.focus();
  });
  // Only one row is a stop for the Tab key.
  const stop =
    [focusedId, selectedId].find((id) => lines.some((line) => line.id === id)) ?? lines[0]?.id;

  useEffect(() => {
    // Not while the user works in the request.
    if (focusRow && !document.activeElement?.closest('.request')) {
      (rowsOf(section.current)[focusRow.index] ?? section.current)?.focus();
    }
  }, [focusRow]);

  const idOf = ({ target }: { target: EventTarget }): string | undefined =>
    target instanceof Element
      ? target.closest<HTMLElement>('[data-entry]')?.dataset['entry']
      : undefined;

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const id = idOf(event);
    if (id === undefined || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const rows = rowsOf(event.currentTarget);
    const index = lines.findIndex((line) => line.id === id);
    const next = {
      ArrowDown: Math.min(index + 1, rows.length - 1),
      ArrowUp: Math.max(index - 1, 0),
      Home: 0,
      End: rows.length - 1,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      rows[next]?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(id);
    } else if (event.key === 'Delete') {
      event.preventDefault();
      onDelete(id);
    }
  };

  return (
    <section
      ref={section}
      className="history"
      aria-label={t('History')}
      tabIndex={-1}
      {...keptFocus}
    >
      <div className="history-head">
        <h2>{t('History')}</h2>
        <button
          type="button"
          className="icon-button"
          title={t('Clear History')}
          aria-label={t('Clear History')}
          disabled={lines.length === 0}
          onClick={onClear}
        >
          <i className="codicon codicon-clear-all" aria-hidden="true" />
        </button>
      </div>
      {lines.length === 0 ? (
        <p className="empty-state">{t('No requests yet.')}</p>
      ) : (
        <div
          className="history-rows"
          role="listbox"
          aria-label={t('History')}
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            setFocusedId(idOf(event));
          }}
          onClick={(event: MouseEvent) => {
            const id = idOf(event);
            if (id !== undefined) {
              onOpen(id);
            }
          }}
        >
          {lines.map((line) => (
            <div
              key={line.id}
              role="option"
              className="history-row"
              data-entry={line.id}
              tabIndex={line.id === stop ? 0 : -1}
              aria-selected={line.id === selectedId}
              title={line.url}
            >
              <Result line={line} />
              <Method method={line.method} />
              <span className="path">{shortUrl(line)}</span>
              <span className="when">{formatWhen(line.at)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Result({ line }: { line: HistoryLine }) {
  const { status, error } = line;
  if (status !== undefined) {
    return <span className={statusClass(line)}>{status}</span>;
  }
  const isCancelled = error?.id === 'cancelled';
  const text = isCancelled ? t('Cancelled') : t('Failed');
  return (
    <span className={statusClass(line)} role="img" aria-label={text} title={text}>
      <i className={'codicon codicon-' + (isCancelled ? 'circle-slash' : 'error')} />
    </span>
  );
}

const rowsOf = (parent: HTMLElement | null): HTMLElement[] => [
  ...(parent?.querySelectorAll<HTMLElement>('[data-entry]') ?? []),
];
