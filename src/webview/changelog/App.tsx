// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeCheckbox } from '@vscode-elements/react-elements';
import { useEffect, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import type { ChangelogFromWebview, ChangelogToWebview } from '../../changelog/protocol';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';

type Api = VsCodeApi<ChangelogFromWebview, unknown>;

export function App(props: { api: Api }) {
  const { api } = props;
  const [data, setData] = useState<ChangelogToWebview | undefined>();

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      // Other messages (for example from VS Code itself) are ignored.
      const message = event.data as Partial<ChangelogToWebview> | null;
      if (message?.type === 'changelog') {
        setData(message as ChangelogToWebview);
        window.scrollTo({ top: 0 });
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [api]);

  if (!data) {
    return null;
  }

  // Links never navigate the WebView; the extension opens web links in the browser.
  const components: Components = {
    a: ({ href, children }) => (
      <a
        href={href}
        title={href}
        onClick={(event) => {
          event.preventDefault();
          if (href) {
            api.postMessage({ type: 'openLink', url: href });
          }
        }}
      >
        {children}
      </a>
    ),
  };

  return (
    <main className="changelog-app">
      <header className="page-header">
        <span className="codicon codicon-sparkle header-icon" aria-hidden="true" />
        <div>
          <h1>{t("What's New in AI ToolBelt")}</h1>
          <p className="subtitle">
            {data.mode === 'update' && data.since
              ? t('Updated from {0} to {1}', data.since, data.current)
              : t('All versions')}
          </p>
        </div>
      </header>

      {data.sections.length === 0 ? (
        <p className="empty">{t('No changes to show.')}</p>
      ) : (
        data.sections.map((section) => (
          <section className="release" key={section.version} aria-label={section.version}>
            <h2>
              {t('Version {0}', section.version)}
              <span className="date">{formatDate(section.date)}</span>
            </h2>
            <div className="markdown">
              <Markdown remarkPlugins={[remarkGfm]} components={components}>
                {section.body}
              </Markdown>
            </div>
          </section>
        ))
      )}

      {data.mode === 'update' && (
        <div className="actions">
          <VscodeButton
            secondary
            onClick={() => {
              api.postMessage({ type: 'showAll' });
            }}
          >
            {t('Show All Versions')}
          </VscodeButton>
        </div>
      )}

      <footer className="page-footer">
        <VscodeCheckbox
          checked={data.showOnUpdate}
          label={t('Show after updates')}
          onChange={(event) => {
            const value = (event.target as HTMLInputElement).checked;
            api.postMessage({ type: 'setShowOnUpdate', value });
          }}
        />
        <p className="hint">{t('Open the changelog any time with "AI Tools: Show changelog".')}</p>
      </footer>
    </main>
  );
}

/** "2026-12-19" as a date in the language of VS Code. */
export function formatDate(date: string): string {
  const time = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(time)) {
    return date;
  }
  return new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(time);
}
