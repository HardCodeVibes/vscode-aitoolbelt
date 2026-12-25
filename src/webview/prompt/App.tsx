// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeOption, VscodeSingleSelect } from '@vscode-elements/react-elements';
import { useEffect, useMemo, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import type { PromptFromWebview, PromptState, PromptToWebview } from '../../prompts/protocol';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import { remarkEmptyMarks } from './emptyMarks';
import { FieldRow } from './FieldRow';

type Api = VsCodeApi<PromptFromWebview, unknown>;
type Tab = 'preview' | 'text';

export function App(props: { api: Api }) {
  const { api } = props;
  const [state, setState] = useState<PromptState | undefined>();
  const [tab, setTab] = useState<Tab>('preview');
  const previewEmpty = state?.previewEmpty;
  const remarkPlugins = useMemo(
    () => [remarkGfm, remarkEmptyMarks(previewEmpty ?? [])],
    [previewEmpty],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      // Other messages (for example from VS Code itself) are ignored.
      const message = event.data as Partial<PromptToWebview> | null;
      if (message?.type === 'state' && message.state) {
        setState(message.state);
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [api]);

  if (!state) {
    return null;
  }

  const blocked = state.blockReason !== undefined;
  const send = (submit: boolean): void => {
    api.postMessage({ type: 'send', submit });
  };

  return (
    <main className="prompt-app" aria-label={t('Prompt form')}>
      <header className="toolbar">
        <VscodeButton
          disabled={blocked}
          title={state.blockReason ?? ''}
          onClick={() => {
            send(false);
          }}
        >
          <span className="codicon codicon-send" aria-hidden="true" /> {t('Send')}
        </VscodeButton>
        <VscodeButton
          disabled={blocked}
          title={state.blockReason ?? ''}
          onClick={() => {
            send(true);
          }}
        >
          <span className="codicon codicon-play" aria-hidden="true" /> {t('Submit')}
        </VscodeButton>
        <span className="target">{targetText(state)}</span>
        {state.environments && state.environments.length > 0 && (
          <VscodeSingleSelect
            className="environment"
            aria-label={t('Environment')}
            value={state.environmentKey ?? ''}
            onChange={(event) => {
              api.postMessage({
                type: 'setEnvironment',
                key: (event.target as HTMLSelectElement).value,
              });
            }}
          >
            {state.environmentKey === undefined && (
              // Nothing is selected yet: Send stays blocked until the user picks one.
              <VscodeOption value="" selected>
                {t('Choose an environment')}
              </VscodeOption>
            )}
            {state.environments.map((environment) => (
              <VscodeOption
                key={environment.key}
                value={environment.key}
                selected={environment.key === state.environmentKey}
              >
                {environment.label}
              </VscodeOption>
            ))}
          </VscodeSingleSelect>
        )}
        <span className="spacer" />
        <VscodeButton
          secondary
          onClick={() => {
            api.postMessage({ type: 'openText' });
          }}
        >
          <span className="codicon codicon-edit" aria-hidden="true" /> {t('Edit Text')}
        </VscodeButton>
      </header>

      {!state.trusted && (
        <p className="note" role="status">
          <span className="codicon codicon-shield" aria-hidden="true" />{' '}
          {t('Trust this folder to run scripts.')}
        </p>
      )}
      {state.trusted && state.hasScripts && !state.scriptsApproved && (
        <div className="note" role="status">
          <span className="codicon codicon-warning" aria-hidden="true" />{' '}
          {t('This file has scripts. They run only after you allow it.')}
          <VscodeButton
            secondary
            onClick={() => {
              api.postMessage({ type: 'approveScripts' });
            }}
          >
            {t('Always Run Scripts in This File')}
          </VscodeButton>
        </div>
      )}
      {state.templateErrors.length > 0 && (
        <div className="note error" role="alert" aria-label={t('Template errors')}>
          {state.templateErrors.map((message, index) => (
            <p key={`${index}:${message}`}>
              <span className="codicon codicon-error" aria-hidden="true" /> {message}
            </p>
          ))}
        </div>
      )}

      <div className="columns">
        <section className="fields" aria-label={t('Fields')}>
          <h2>{t('Fields')}</h2>
          {state.fields.length === 0 ? (
            <p className="empty">{t('No fields in this prompt.')}</p>
          ) : (
            state.fields.map((field, index) => (
              <FieldRow
                key={`${index}:${field.name}:${field.type}`}
                field={field}
                trusted={state.trusted}
                onValue={(name, value) => {
                  api.postMessage({ type: 'setValue', name, value });
                }}
                onChoose={(name) => {
                  api.postMessage({ type: 'choosePath', name });
                }}
                onRun={(name) => {
                  api.postMessage({ type: 'runScript', name });
                }}
                onCancel={(name) => {
                  api.postMessage({ type: 'cancelScript', name });
                }}
              />
            ))
          )}
          {state.constants.length > 0 && (
            <details className="constants">
              <summary>{t('Constants and Environment')}</summary>
              <dl>
                {state.constants.map((constant) => (
                  <div key={constant.name} className="constant">
                    <dt>{constant.name}</dt>
                    <dd>{constant.value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
        </section>

        <section className="result">
          <div className="tabs" role="tablist">
            <TabButton id="preview" current={tab} onSelect={setTab}>
              {t('Preview')}
            </TabButton>
            <TabButton id="text" current={tab} onSelect={setTab}>
              {t('Text')}
            </TabButton>
          </div>
          <div className="tab-panel" role="tabpanel">
            {tab === 'preview' ? (
              // No raw HTML. Links are shown as plain text: the form never opens them.
              <div className="markdown">
                <Markdown
                  remarkPlugins={remarkPlugins}
                  components={{
                    a: ({ children }) => <span className="inert-link">{children}</span>,
                    // A remote image would load from the internet and could leak data in its URL.
                    img: ({ alt }) => <span className="inert-image">[{alt ?? ''}]</span>,
                  }}
                >
                  {state.previewMarked}
                </Markdown>
              </div>
            ) : (
              <pre className="raw-text">{state.preview}</pre>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

function targetText(state: PromptState): string {
  if (state.target) {
    return t('Target: {0}', state.target.label);
  }
  // Several agent terminals and none is visible: Send shows a Quick Pick.
  return state.targetCount > 1 ? t('Send asks which AI agent to use.') : t('No target selected.');
}

function TabButton(props: {
  id: Tab;
  current: Tab;
  onSelect: (tab: Tab) => void;
  children: string;
}) {
  const selected = props.id === props.current;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      className={selected ? 'tab selected' : 'tab'}
      onClick={() => {
        props.onSelect(props.id);
      }}
    >
      {props.children}
    </button>
  );
}
