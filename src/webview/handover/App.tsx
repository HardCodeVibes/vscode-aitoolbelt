// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useEffect, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import type { HandoverFile } from '../../handovers/types';
import { isHttpUrl } from '../../bridge/checks';
import type { HandoverFromWebview, HandoverToWebview } from '../../handovers/protocol';
import { StatusIcon, statusLabel } from '../StatusIcon';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';

type Send = (message: HandoverFromWebview) => void;

const CHANGE_LABELS = { added: 'Added', changed: 'Changed', removed: 'Removed' } as const;

export function App({ api }: { api: VsCodeApi<HandoverFromWebview, unknown> }) {
  const [state, setState] = useState<HandoverToWebview>();

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      const message = event.data as HandoverToWebview | null;
      if (message?.type === 'handover' || message?.type === 'error') {
        setState(message);
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [api]);

  const send: Send = (message) => {
    api.postMessage(message);
  };
  if (!state) {
    return null;
  }
  if (state.type === 'error') {
    return (
      <main>
        <p>
          {state.reason === 'newer'
            ? t('This handover needs a newer version of AI ToolBelt.')
            : t('This file is not a valid handover.')}
        </p>
        <JsonButton send={send} />
      </main>
    );
  }
  return <Handover {...state} send={send} />;
}

function JsonButton({ send }: { send: Send }) {
  return (
    <VscodeButton
      secondary
      onClick={() => {
        send({ type: 'openJson' });
      }}
    >
      {t('Open as JSON')}
    </VscodeButton>
  );
}

function Handover(props: {
  file: HandoverFile;
  canContinue: boolean;
  openable: boolean[];
  send: Send;
}) {
  const { file, canContinue, openable, send } = props;
  return (
    <main>
      <h1>{file.title}</h1>
      <Facts file={file} send={send} />
      <Summary text={file.summary} send={send} />
      <div className="buttons">
        {canContinue && (
          <VscodeButton
            onClick={() => {
              send({ type: 'continue' });
            }}
          >
            {t('Continue with Agent')}
          </VscodeButton>
        )}
        <JsonButton send={send} />
      </div>

      <Section title={t('Needs your attention')} items={file.openPoints} className="attention">
        {(text) => (
          <>
            <span className="codicon codicon-bell-dot status-waiting" aria-hidden="true" />
            <div>{text}</div>
          </>
        )}
      </Section>
      <Section title={t('Changed files')} items={file.files}>
        {({ path, change, note }, index) => (
          <>
            <span className={`change is-${change}`}>{t(CHANGE_LABELS[change])}</span>
            <div>
              {openable[index] === true ? (
                <button
                  className="link path"
                  onClick={() => {
                    send({ type: 'openFile', index });
                  }}
                >
                  {path}
                </button>
              ) : (
                <span className="path">{path}</span>
              )}
              <Note text={note} />
            </div>
          </>
        )}
      </Section>
      <Section title={t('Decisions')} items={file.decisions}>
        {({ text, why }) => (
          <>
            <span className="codicon codicon-git-commit" aria-hidden="true" />
            <div>
              {text}
              <Note text={why} />
            </div>
          </>
        )}
      </Section>
      <Section title={t('Checks')} items={file.checks}>
        {({ name, result, note }) => (
          <>
            <StatusIcon status={result} />
            <div>
              {name}
              <Note text={note} />
            </div>
          </>
        )}
      </Section>
      <Section title={t('Next steps')} items={file.nextSteps}>
        {(text) => (
          <>
            <span className="codicon codicon-arrow-right" aria-hidden="true" />
            <div>{text}</div>
          </>
        )}
      </Section>
      <details>
        <summary>
          <h2>{t('All tasks ({0})', file.tasks.length)}</h2>
        </summary>
        <ul>
          {file.tasks.map(({ id, title, status, note, url }) => (
            <li key={id}>
              <StatusIcon status={status} still />
              <div>
                {url === undefined ? (
                  title
                ) : (
                  <button
                    className="link"
                    title={url}
                    onClick={() => {
                      send({ type: 'openTaskUrl', taskId: id });
                    }}
                  >
                    {title}
                  </button>
                )}
                <Note text={note} />
              </div>
            </li>
          ))}
        </ul>
      </details>
    </main>
  );
}

function Facts({ file, send }: { file: HandoverFile; send: Send }) {
  const { result, agent, openedAt, closedAt, url } = file;
  const minutes = Math.max(1, Math.floor((Date.parse(closedAt) - Date.parse(openedAt)) / 60_000));
  return (
    <div className="facts">
      <span>
        <StatusIcon status={result} />
        <span aria-hidden="true">{statusLabel(result)}</span>
      </span>
      {agent !== undefined && (
        <span>
          <span className="codicon codicon-robot" aria-hidden="true" />
          <span>{agent}</span>
        </span>
      )}
      <span>
        <span className="codicon codicon-watch" aria-hidden="true" />
        <span>{t('{0} min', minutes)}</span>
      </span>
      <span>{formatTime(closedAt)}</span>
      {url !== undefined && (
        <button
          className="link"
          title={url}
          onClick={() => {
            send({ type: 'openUrl' });
          }}
        >
          {t('Open Link')}
        </button>
      )}
    </div>
  );
}

function formatTime(iso: string): string {
  return new Intl.DateTimeFormat(document.documentElement.lang || 'en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso));
}

/** Markdown of the agent. react-markdown never renders raw HTML. */
function Summary({ text, send }: { text: string; send: Send }) {
  const components: Components = {
    a: ({ href, children }) =>
      // A button, because VS Code opens every <a href> itself, without the checks of the extension.
      href !== undefined && isHttpUrl(href) && text.includes(href) ? (
        <button
          className="link"
          title={href}
          onClick={() => {
            send({ type: 'openSummaryLink', url: href });
          }}
        >
          {children}
        </button>
      ) : (
        <span>{children}</span>
      ),
  };
  return (
    <div className="lead">
      <Markdown remarkPlugins={[remarkGfm]} components={components} disallowedElements={['img']}>
        {text}
      </Markdown>
    </div>
  );
}

function Note({ text }: { text: string | undefined }) {
  return text === undefined ? null : <div className="note">{text}</div>;
}

/** Shows nothing when the list is empty. */
function Section<T>(props: {
  title: string;
  items: readonly T[];
  className?: string;
  children: (item: T, index: number) => ReactNode;
}) {
  const { title, items, className = '', children } = props;
  return items.length === 0 ? null : (
    <section className={className} aria-label={title}>
      <h2>{title}</h2>
      <ul>
        {items.map((item, index) => (
          // The list never changes its order.
          <li key={index}>{children(item, index)}</li>
        ))}
      </ul>
    </section>
  );
}
