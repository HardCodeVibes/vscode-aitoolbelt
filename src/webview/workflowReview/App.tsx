// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useEffect, useRef, useState } from 'react';

import {
  APPROVE_PAUSE_MS,
  type ReviewStep,
  type WorkflowReviewContent,
  type WorkflowReviewFromWebview,
  type WorkflowReviewState,
  type WorkflowReviewToWebview,
} from '../../workflows/reviewProtocol';
import { CodeEditor } from '../shared/CodeEditor';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import { Comparison } from './Comparison';
import { Description, Icon, Overview, stepKind, WhatItDoes } from './Overview';

type Api = VsCodeApi<WorkflowReviewFromWebview, WorkflowReviewState>;

const STATES = {
  new: 'New',
  changed: 'Changed',
  newHost: 'New Host',
  approved: 'Approved',
} as const;
const NOTICES = {
  changed:
    'The workflow or its hosts changed while this page was open. Nothing was approved. This is the new state: read it again.',
  unreadable:
    'The file cannot be read now. Nothing was approved. Correct the file, then try again.',
  untrusted: 'Trust this folder to approve workflows.',
} as const;

/** One part of the contents on the left. */
interface Part {
  id: string;
  icon: string;
  label: string;
  step?: ReviewStep;
}

function partsOf(content: WorkflowReviewContent): Part[] {
  return [
    { id: 'overview', icon: 'book', label: t('Overview') },
    ...(content.saved === undefined
      ? []
      : [{ id: 'comparison', icon: 'diff', label: t('Comparison') }]),
    ...content.steps.map((step, index) => ({
      id: 'step-' + String(index + 1),
      icon: step.type === 'request' ? 'send' : 'code',
      label: String(index + 1) + '. ' + (step.title ?? step.id),
      step,
    })),
    { id: 'complete', icon: 'json', label: t('Complete Workflow') },
  ];
}

export function App({ api }: { api: Api }) {
  const [message, setMessage] = useState<WorkflowReviewToWebview>();
  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      const data = event.data as WorkflowReviewToWebview | null;
      if (data?.type === 'show') {
        setMessage(data);
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [api]);
  // Other content starts at the overview again, and nothing of it was viewed.
  return message ? <Review key={message.version} api={api} message={message} /> : null;
}

function Review({ api, message }: { api: Api; message: WorkflowReviewToWebview }) {
  const { version, content, notice, isTrusted } = message;
  const [{ part: chosen, viewed }, setPlace] = useState<WorkflowReviewState>(() => {
    const saved = api.getState();
    return saved?.version === version ? saved : { version, part: 'overview', viewed: ['overview'] };
  });
  /** The message that the user already answered with "Approve". */
  const [answered, setAnswered] = useState<WorkflowReviewToWebview>();
  // Only for content that replaced other content: a second click must not approve it.
  const [isPaused, setPaused] = useState(version > 1);
  useEffect(() => {
    const timer = setTimeout(() => {
      setPaused(false);
    }, APPROVE_PAUSE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  const noticeBox = useRef<HTMLDivElement>(null);
  const parts = partsOf(content);
  const part = parts.find(({ id }) => id === chosen) ?? parts[0];

  // Away from "Approve": Enter must not approve something that the user did not read.
  useEffect(() => {
    if (notice !== undefined) {
      noticeBox.current?.focus();
    }
  }, [message, notice]);

  const open = (id: string): void => {
    const next = { version, part: id, viewed: [...new Set([...viewed, id])] };
    setPlace(next);
    api.setState(next);
  };

  return (
    <div className="review">
      <header>
        <Icon name="shield" />
        <h2>{t('Workflow Review')}</h2>
        <span className={'chip is-' + content.state}>
          {t(content.isServerNew ? 'New Server' : STATES[content.state])}
        </span>
        <bdi className="dim file">{content.file}</bdi>
      </header>
      {notice !== undefined && (
        <div className="note is-warning" role="alert" tabIndex={-1} ref={noticeBox}>
          {t(NOTICES[notice])}
        </div>
      )}
      <div className="main">
        <div className="side">
          <nav aria-label={t('Contents')}>
            {parts.map(({ id, icon, label }) => (
              <button
                key={id}
                type="button"
                aria-current={id === part?.id ? 'page' : undefined}
                onClick={() => {
                  open(id);
                }}
              >
                <Icon name={icon} />
                <bdi className="label">{label}</bdi>
                {viewed.includes(id) && (
                  <>
                    <Icon name="check" />
                    <span className="sr-only">{t('viewed')}</span>
                  </>
                )}
              </button>
            ))}
          </nav>
          <WhatItDoes content={content} />
        </div>
        <main key={part?.id}>
          {part?.id === 'overview' && (
            <Overview
              content={content}
              onShowHost={() => {
                api.postMessage({ type: 'showHost' });
              }}
            />
          )}
          {part?.id === 'comparison' && (
            <Comparison before={content.saved ?? ''} after={content.json} />
          )}
          {part?.step && <Step title={part.label} step={part.step} />}
          {part?.id === 'complete' && (
            <>
              <div className="bar">
                <h1>{part.label}</h1>
                <span className="dim">{t('Exactly what you approve')}</span>
              </div>
              <CodeEditor text={content.json} language="json" label={part.label} readOnly />
            </>
          )}
        </main>
      </div>
      <footer>
        {isPaused ? (
          <span role="status">{t('New content. You can approve it in a moment.')}</span>
        ) : (
          <span className="dim">
            {t(
              '{0} of {1} viewed',
              parts.filter(({ id }) => viewed.includes(id)).length,
              parts.length,
            )}
          </span>
        )}
        {!isTrusted && notice !== 'untrusted' && <span>{t(NOTICES.untrusted)}</span>}
        <span className="grow" />
        <VscodeButton
          secondary
          onClick={() => {
            api.postMessage({ type: 'cancel' });
          }}
        >
          {t('Cancel')}
        </VscodeButton>
        <VscodeButton
          disabled={!isTrusted || isPaused || answered === message}
          onClick={() => {
            setAnswered(message);
            api.postMessage({ type: 'approve', version });
          }}
        >
          <Icon name="check" /> {t('Approve')}
        </VscodeButton>
      </footer>
    </div>
  );
}

function Step({ title, step }: { title: string; step: ReviewStep }) {
  const { id, description, expectStatus, timeoutMs, continueOnError, language, line, text } = step;
  return (
    <>
      <div className="bar">
        <h1>
          <bdi>{title}</bdi>
        </h1>
        <code className="dim">{id}</code>
        <span className="chip">{stepKind(step)}</span>
        {expectStatus !== undefined && (
          // The run takes an empty list like no list.
          <span className="dim">
            {t('Expected status: {0}', expectStatus.join(', ') || t('200 to 399'))}
          </span>
        )}
        {timeoutMs !== undefined && (
          <span className="dim">{t('Time limit: {0} s', timeoutMs / 1000)}</span>
        )}
        {continueOnError === true && <span className="dim">{t('Continues on an error')}</span>}
      </div>
      {line !== undefined && (
        <code className="line">
          <bdi>{line}</bdi>
        </code>
      )}
      {description !== undefined && <Description text={description} />}
      <CodeEditor
        text={text}
        language={language ?? 'http-request'}
        label={step.title ?? id}
        readOnly
      />
    </>
  );
}
