// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeProgressRing } from '@vscode-elements/react-elements';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  isArchiveMessage,
  type ArchiveFromWebview,
  type ArchiveToWebview,
  type ArchiveView,
} from '../../archives/protocol';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import { ArchiveBrowser } from './ArchiveBrowser';
import { visibleLines } from './format';
import { PasswordForm } from './PasswordForm';

/** Do not search in a large archive after every key. */
const SEARCH_DELAY_MS = 150;

export function App(props: { api: VsCodeApi<ArchiveFromWebview, unknown> }) {
  const { api } = props;
  const [view, setView] = useState<ArchiveView>({ kind: 'loading' });
  const [search, setSearch] = useState('');
  const [tooLarge, setTooLarge] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** `select` is used once for each ID, also when the list was away in the meantime. */
  const lastSelect = useRef<number>(undefined);
  const searchTimer = useRef<number>(undefined);
  /** The search that the extension has not answered yet. Older answers must not change the field. */
  const openSearch = useRef<string>(undefined);

  const cancelSearch = useCallback((): void => {
    window.clearTimeout(searchTimer.current);
    searchTimer.current = undefined;
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      // Other messages (for example from VS Code itself) are ignored.
      const message = event.data as Partial<ArchiveToWebview> | null;
      if (message?.type !== 'view' || !message.view) {
        return;
      }
      const next = { ...message.view };
      if (next.kind === 'ready' && next.select) {
        if (next.select.id === lastSelect.current) {
          delete next.select;
        } else {
          lastSelect.current = next.select.id;
        }
      }
      setView(next);
      setTooLarge(false);
      if (next.kind === 'password') {
        setAttempt((count) => count + 1);
      }
      if (next.kind !== 'ready') {
        cancelSearch();
        openSearch.current = undefined;
      } else if (searchTimer.current === undefined) {
        if (openSearch.current === undefined || openSearch.current === next.search) {
          openSearch.current = undefined;
          setSearch(next.search);
        }
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
      cancelSearch();
    };
  }, [api, cancelSearch]);

  const send = (message: ArchiveFromWebview): void => {
    // The extension ignores such a message. Tell the user instead.
    const isAllowed = isArchiveMessage(message);
    setTooLarge(!isAllowed);
    if (isAllowed) {
      api.postMessage(message);
    }
  };

  const onSearch = (text: string): void => {
    setSearch(text);
    cancelSearch();
    searchTimer.current = window.setTimeout(() => {
      searchTimer.current = undefined;
      openSearch.current = text;
      send({ type: 'search', text });
    }, SEARCH_DELAY_MS);
  };

  const onOpenFolder = (path: string): void => {
    cancelSearch();
    if (search !== '') {
      openSearch.current = '';
      setSearch('');
    }
    send({ type: 'openFolder', path });
  };

  switch (view.kind) {
    case 'loading':
      return (
        <main className="state">
          <VscodeProgressRing />
          <p>
            {/* Without the percent: screen readers would read each step. */}
            <span role="status">{t('Loading archive...')}</span>
            {view.percent !== undefined && ` ${t('{0}%', Math.round(view.percent))}`}
          </p>
        </main>
      );
    case 'error':
      return (
        <main className="state">
          <span className="codicon codicon-error state-icon" aria-hidden="true" />
          <p role="alert">{visibleLines(view.message)}</p>
          <VscodeButton
            onClick={() => {
              send({ type: 'retry' });
            }}
          >
            {t('Try Again')}
          </VscodeButton>
        </main>
      );
    case 'password':
      return (
        <main>
          <PasswordForm
            wrong={view.wrong}
            attempt={attempt}
            onPassword={(value) => {
              send({ type: 'password', value });
            }}
          />
        </main>
      );
    case 'ready':
      return (
        <ArchiveBrowser
          view={view}
          search={search}
          tooLarge={tooLarge}
          onSearch={onSearch}
          onOpenFolder={onOpenFolder}
          send={send}
        />
      );
  }
}
