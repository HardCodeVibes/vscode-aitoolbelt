// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useEffect, useRef, useState } from 'react';

import {
  APPROVE_PAUSE_MS,
  type ReviewStep,
  subjectOf,
  type WorkflowReviewContent,
  type WorkflowReviewFromWebview,
  type WorkflowReviewState,
  type WorkflowReviewToWebview,
} from '../../workflows/reviewProtocol';
import { CodeEditor } from '../shared/CodeEditor';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import { Comparison } from './Comparison';
import { ChangeChip, Description, Icon, Overview, stepKind, WhatItDoes } from './Overview';
import { RunBar, RunDetails } from './RunRequest';
import {
  type Comments,
  commentOn,
  DecisionBar,
  StepComment,
  SuggestionDetails,
  suggestionNote,
  suggestionSides,
} from './Suggestion';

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
const SUGGESTION_NOTICES = {
  changed:
    'The file or a host changed while this page was open. Nothing was saved. This is the new state: read it again.',
  unreadable: 'The file cannot be read now. Nothing was saved. Correct the file, then try again.',
  untrusted: 'Trust this folder to save workflows.',
} as const;

const RUN_NOTICES = {
  changed:
    'The workflow, a host or a value changed while this page was open. Nothing ran. This is the new state: read it again.',
  unreadable: 'The workflow cannot run now. Nothing ran.',
  untrusted: 'Trust this folder to run workflows.',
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
  const { version, content, notice, isTrusted, suggestion, runRequest } = message;
  const [place, setPlace] = useState<WorkflowReviewState>(() => {
    const saved = api.getState();
    const subject = subjectOf(message);
    const start = { subject, version, part: 'overview', viewed: ['overview'] };
    if (saved?.subject !== subject) {
      return start;
    }
    if (saved.version === version) {
      return saved;
    }
    // The file changed, but these are about the same suggestion or request.
    const { comments, detail } = saved;
    return { ...start, ...(comments && { comments }), ...(detail && { detail }) };
  });
  const { part: chosen, viewed, detail = 'steps' } = place;
  const notices = runRequest ? RUN_NOTICES : suggestion ? SUGGESTION_NOTICES : NOTICES;
  /** The page of a run is short until the user wants to see the steps. */
  const showsParts = !runRequest || place.showsSteps === true;
  /** The message that the user already answered with a decision. */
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
  const part = parts.find(({ id }) => id === chosen && showsParts) ?? parts[0];

  // Away from "Approve": Enter must not approve something that the user did not read.
  useEffect(() => {
    if (notice !== undefined) {
      noticeBox.current?.focus();
    }
    // Only for a new note: the page gets the same content again and again, for example during a run.
  }, [notice]);

  const change = (next: WorkflowReviewState): void => {
    setPlace(next);
    api.setState(next);
  };
  const open = (id: string): void => {
    change({ ...place, part: id, viewed: [...new Set([...viewed, id])] });
  };
  const comments: Comments = place.comments ?? { comment: '', stepComments: [] };
  const setComments = (next: Comments): void => {
    change({ ...place, comments: next });
  };
  const isWaiting = isPaused || answered === message;
  const status = (
    <>
      {isPaused ? (
        <span role="status">
          {t(
            suggestion || runRequest
              ? 'New content. You can decide in a moment.'
              : 'New content. You can approve it in a moment.',
          )}
        </span>
      ) : (
        !runRequest && (
          <span className="dim">
            {t(
              '{0} of {1} viewed',
              parts.filter(({ id }) => viewed.includes(id)).length,
              parts.length,
            )}
          </span>
        )
      )}
      {!isTrusted && notice !== 'untrusted' && <span>{t(notices.untrusted)}</span>}
    </>
  );

  return (
    <div className="review">
      <header>
        <Icon name={suggestion || runRequest ? 'hubot' : 'shield'} />
        <h2>
          {t(runRequest ? 'Run Request' : suggestion ? 'Workflow Suggestion' : 'Workflow Review')}
        </h2>
        {suggestion && (
          <span className="round">
            {t('from {0}', suggestion.agent)} ·{' '}
            {t('Round {0} of {1}', suggestion.round, suggestion.maxRounds)}
          </span>
        )}
        {(!runRequest || content.state !== 'approved') && (
          <span className={'chip is-' + content.state}>
            {t(content.isServerNew ? 'New Server' : STATES[content.state])}
          </span>
        )}
        <bdi className="dim file">{content.file}</bdi>
      </header>
      {notice !== undefined && (
        <div className="note is-warning" role="alert" tabIndex={-1} ref={noticeBox}>
          {t(notices[notice])}
        </div>
      )}
      <div className="main">
        {showsParts && (
          <div className="side">
            <nav aria-label={t('Contents')}>
              {parts.map(({ id, icon, label, step }) => (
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
                  {step && <ChangeChip step={step} />}
                  {step && commentOn(comments, step.id).trim() !== '' && (
                    <>
                      <Icon name="comment" />
                      <span className="sr-only">{t('has a comment')}</span>
                    </>
                  )}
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
        )}
        <main key={part?.id}>
          {part?.id === 'overview' && runRequest && (
            <RunDetails
              {...{ content, isTrusted, detail }}
              request={runRequest}
              clicked={answered}
              onDetail={(next) => {
                change({ ...place, detail: next });
              }}
              post={(next) => {
                api.postMessage(next);
              }}
            />
          )}
          {part?.id === 'overview' && !runRequest && (
            <Overview
              content={content}
              onShowHost={() => {
                api.postMessage({ type: 'showHost' });
              }}
              {...(suggestion && {
                note: suggestionNote(suggestion, content),
                approval: t(
                  'Approve and Save covers exactly this content and these hosts, and it runs nothing. After another change from outside, or with a new host, the review opens before the next run.',
                ),
              })}
            >
              {suggestion && <SuggestionDetails suggestion={suggestion} content={content} />}
            </Overview>
          )}
          {part?.id === 'comparison' && (
            <Comparison
              before={content.saved ?? ''}
              after={content.json}
              sides={suggestion ? suggestionSides(suggestion) : t('Approved before, and now')}
            />
          )}
          {part?.step && (
            <Step
              title={part.label}
              step={part.step}
              {...(suggestion && { comments, onComment: setComments })}
            />
          )}
          {part?.id === 'complete' && (
            <>
              <div className="bar">
                <h1>{part.label}</h1>
                <span className="dim">
                  {t(runRequest ? 'Exactly what runs' : 'Exactly what you approve')}
                </span>
              </div>
              <CodeEditor text={content.json} language="json" label={part.label} readOnly />
            </>
          )}
        </main>
      </div>
      {runRequest ? (
        <RunBar
          {...{ content, isWaiting, isTrusted }}
          request={runRequest}
          showsSteps={showsParts}
          onShowSteps={() => {
            change({ ...place, showsSteps: !showsParts });
          }}
          onDeny={() => {
            setAnswered(message);
            api.postMessage({ type: 'deny', version });
          }}
          onRun={() => {
            setAnswered(message);
            api.postMessage({ type: 'run', version, detail });
          }}
          post={(next) => {
            api.postMessage(next);
          }}
        >
          {status}
        </RunBar>
      ) : suggestion ? (
        <DecisionBar
          {...{ comments, isWaiting, isTrusted }}
          onChange={setComments}
          onDecide={(decision) => {
            setAnswered(message);
            const { comment, stepComments } = comments;
            api.postMessage({ type: 'decide', version, decision, comment, stepComments });
          }}
        >
          {status}
        </DecisionBar>
      ) : (
        <footer>
          {status}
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
            disabled={!isTrusted || isWaiting}
            onClick={() => {
              setAnswered(message);
              api.postMessage({ type: 'approve', version });
            }}
          >
            <Icon name="check" /> {t('Approve')}
          </VscodeButton>
        </footer>
      )}
    </div>
  );
}

interface StepProps {
  title: string;
  step: ReviewStep;
  /** Only for a suggestion. */
  comments?: Comments;
  onComment?: (comments: Comments) => void;
}

function Step({ title, step, comments, onComment }: StepProps) {
  const { id, description, expectStatus, timeoutMs, continueOnError, language, line, text } = step;
  const heading = (
    <>
      <h1>
        <bdi>{title}</bdi>
      </h1>
      <code className="dim">{id}</code>
      <span className="chip">{stepKind(step)}</span>
      <ChangeChip step={step} />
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
    </>
  );
  return (
    <>
      {comments && onComment ? (
        <StepComment step={id} comments={comments} onChange={onComment}>
          {heading}
        </StepComment>
      ) : (
        <div className="bar">{heading}</div>
      )}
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
