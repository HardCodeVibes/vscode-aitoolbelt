// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import {
  VscodeButton,
  VscodeIcon,
  VscodeOption,
  VscodeProgressRing,
  VscodeSingleSelect,
  VscodeTextfield,
} from '@vscode-elements/react-elements';
import { useEffect, useMemo, useState } from 'react';

import {
  SESSION_AGENT_LABELS,
  filterSessions,
  type SessionAgent,
  type SessionView,
} from '../../sessions/model';
import type { FromWebviewMessage, ToWebviewMessage } from '../../sessions/protocol';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import { SessionRow } from './SessionRow';

/** UI state that VS Code keeps when the tab is hidden and shown again. */
export interface SessionsState {
  search: string;
  agent: SessionAgent | 'all';
}

type Status =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; sessions: SessionView[]; warnings: string[] };

const AGENT_FILTERS: (SessionAgent | 'all')[] = ['all', 'claude', 'opencode', 'pi'];

export function App(props: { api: VsCodeApi<FromWebviewMessage, SessionsState> }) {
  const { api } = props;
  const saved = api.getState();
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [search, setSearch] = useState(saved?.search ?? '');
  const [agent, setAgent] = useState<SessionAgent | 'all'>(saved?.agent ?? 'all');
  const [editingKey, setEditingKey] = useState<string | undefined>();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const onMessage = (event: MessageEvent<ToWebviewMessage>): void => {
      const message = event.data;
      if (message.type === 'loading') {
        setStatus((current) => (current.kind === 'ready' ? current : { kind: 'loading' }));
      } else if (message.type === 'error') {
        setStatus({ kind: 'error', message: message.message });
      } else {
        setNow(Date.now());
        setStatus({ kind: 'ready', sessions: message.sessions, warnings: message.warnings });
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    // Keep "2 minutes ago" up to date.
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 60_000);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
    };
  }, [api]);

  useEffect(() => {
    api.setState({ search, agent });
  }, [api, search, agent]);

  const visible = useMemo(
    () => (status.kind === 'ready' ? filterSessions(status.sessions, search, agent) : []),
    [status, search, agent],
  );

  const refresh = (): void => {
    setStatus((current) => (current.kind === 'ready' ? current : { kind: 'loading' }));
    api.postMessage({ type: 'refresh' });
  };

  return (
    <main className="sessions-app">
      <header className="toolbar">
        <VscodeTextfield
          className="search"
          type="search"
          placeholder={t('Search sessions')}
          aria-label={t('Search sessions')}
          value={search}
          onInput={(event) => {
            setSearch((event.target as HTMLInputElement).value);
          }}
        >
          <VscodeIcon slot="content-before" name="search" />
        </VscodeTextfield>
        <VscodeSingleSelect
          className="agent-filter"
          aria-label={t('Filter by agent')}
          value={agent}
          onChange={(event) => {
            setAgent((event.target as HTMLSelectElement).value as SessionAgent | 'all');
          }}
        >
          {AGENT_FILTERS.map((id) => (
            <VscodeOption key={id} value={id} selected={id === agent}>
              {id === 'all' ? t('All agents') : SESSION_AGENT_LABELS[id]}
            </VscodeOption>
          ))}
        </VscodeSingleSelect>
        <VscodeIcon
          name="refresh"
          actionIcon
          label={t('Refresh')}
          title={t('Refresh')}
          onClick={refresh}
        />
      </header>

      {status.kind === 'loading' && (
        <div className="state">
          <VscodeProgressRing />
          <p>{t('Loading sessions from the container…')}</p>
        </div>
      )}

      {status.kind === 'error' && (
        <div className="state" role="alert">
          <span className="codicon codicon-error state-icon" aria-hidden="true" />
          <p>{status.message}</p>
          <VscodeButton onClick={refresh}>{t('Try Again')}</VscodeButton>
        </div>
      )}

      {status.kind === 'ready' && (
        <>
          {status.warnings.length > 0 && (
            <div className="warnings" role="status">
              {status.warnings.map((warning) => (
                <p key={warning}>
                  <span className="codicon codicon-warning" aria-hidden="true" /> {warning}
                </p>
              ))}
            </div>
          )}
          {status.sessions.length === 0 ? (
            <div className="state">
              <span className="codicon codicon-history state-icon" aria-hidden="true" />
              <p>
                {t('No sessions yet. Start an agent with "AI Tools: Open coding environment".')}
              </p>
            </div>
          ) : visible.length === 0 ? (
            <div className="state">
              <span className="codicon codicon-search state-icon" aria-hidden="true" />
              <p>{t('No sessions match your search.')}</p>
            </div>
          ) : (
            <>
              <p className="count" aria-live="polite">
                {visible.length === status.sessions.length
                  ? t('{0} sessions', visible.length)
                  : t('{0} of {1} sessions', visible.length, status.sessions.length)}
              </p>
              <ul className="session-list" aria-label={t('Sessions')}>
                {visible.map((session) => (
                  <SessionRow
                    key={session.key}
                    session={session}
                    now={now}
                    editing={editingKey === session.key}
                    onEdit={(editing) => {
                      setEditingKey(editing ? session.key : undefined);
                    }}
                    onFavorite={(favorite) => {
                      api.postMessage({ type: 'setFavorite', key: session.key, favorite });
                    }}
                    onRename={(title) => {
                      api.postMessage({ type: 'rename', key: session.key, title });
                    }}
                    onResetTitle={() => {
                      api.postMessage({ type: 'resetTitle', key: session.key });
                    }}
                    onResume={() => {
                      api.postMessage({ type: 'resume', key: session.key });
                    }}
                    onCopyId={() => {
                      api.postMessage({ type: 'copyId', key: session.key });
                    }}
                  />
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </main>
  );
}
