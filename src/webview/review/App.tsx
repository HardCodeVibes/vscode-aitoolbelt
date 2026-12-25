// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeTextarea } from '@vscode-elements/react-elements';
import { useEffect, useState } from 'react';

import type {
  FileChange,
  ReviewFromWebview,
  ReviewToWebview,
  ReviewView,
  ReviewWebviewState,
} from '../../apps/reviewProtocol';
import { MAX_COMMENT_LENGTH, reviewStateKey } from '../../apps/reviewProtocol';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';

type Api = VsCodeApi<ReviewFromWebview, ReviewWebviewState>;

function changeText(change: FileChange): string {
  switch (change) {
    case 'added':
      return t('added');
    case 'changed':
      return t('changed');
    case 'removed':
      return t('removed');
    case 'same':
      return t('unchanged');
  }
}

function stateText(review: ReviewView): string {
  switch (review.state) {
    case 'pending':
      return t('Waiting for your decision.');
    case 'changesRequested':
      return t('You asked for changes. The agent can submit the next round.');
    case 'rejected':
      return review.blocked === true
        ? t('The review was closed after too many rounds.')
        : t('You rejected the app.');
    case 'approved':
      return review.savedAs === undefined
        ? t('Approved.')
        : t('Approved and saved as {0}.', review.savedAs);
  }
}

export function App(props: { api: Api }) {
  const { api } = props;
  const [review, setReview] = useState<ReviewView | undefined>();

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      // Other messages (for example from VS Code itself) are ignored.
      const message = event.data as Partial<ReviewToWebview> | null;
      if (message?.type === 'show' && message.review) {
        setReview(message.review);
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [api]);

  if (!review) {
    return null;
  }

  const title = review.displayName ?? review.appName;

  return (
    <main className="review-app" aria-label={t('App Review')}>
      <header className="head">
        <h1>
          <span className="codicon codicon-window" aria-hidden="true" /> {title}
          {review.displayName !== undefined && review.displayName !== review.appName && (
            <span className="name"> ({review.appName})</span>
          )}
        </h1>
        <p className="meta">
          <span>{t('Round {0} of {1}', review.round, review.maxRounds)}</span>
          {review.version !== undefined && <span>{t('Version {0}', review.version)}</span>}
          {review.author !== undefined && <span>{t('By {0}', review.author)}</span>}
        </p>
        {review.description !== undefined && <p className="description">{review.description}</p>}
      </header>

      <section aria-labelledby="agent-message">
        <h2 id="agent-message">{t('Message from the Agent')}</h2>
        {review.message === undefined || review.message === '' ? (
          <p className="muted">{t('The agent sent no message.')}</p>
        ) : (
          // Plain text: the message comes from the agent and is never rendered as HTML.
          <p className="message">{review.message}</p>
        )}
      </section>

      <section aria-labelledby="files">
        <h2 id="files">{t('Files')}</h2>
        <ul className="files">
          {review.files.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                className="file"
                title={t('Open {0}', entry.path)}
                onClick={() => {
                  api.postMessage({ type: 'openFile', path: entry.path });
                }}
              >
                <span className="codicon codicon-file" aria-hidden="true" /> {entry.path}
              </button>
              {entry.change !== undefined && (
                <span className={`change change-${entry.change}`}>{changeText(entry.change)}</span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <Decision key={reviewStateKey(review.id, review.round)} api={api} review={review} />
    </main>
  );
}

/**
 * The state and the buttons. A new round gets a new instance, so the comment starts empty. The
 * comment is also kept in the WebView state: VS Code drops the hidden WebView when a file opens.
 */
function Decision(props: { api: Api; review: ReviewView }) {
  const { api, review } = props;
  const stateKey = reviewStateKey(review.id, review.round);
  const [comment, setComment] = useState(() => {
    const saved = api.getState();
    return saved?.key === stateKey ? saved.comment : '';
  });
  const round = review.round;
  const pending = review.state === 'pending';
  const trimmed = comment.trim();
  return (
    <section className="decision" aria-live="polite">
      <p className={pending ? 'state' : 'state done'} role="status">
        {review.busy ? t('Working...') : stateText(review)}
      </p>
      {!pending && review.comment !== undefined && review.comment !== '' && (
        <p className="message">{review.comment}</p>
      )}
      <div className="actions">
        <VscodeButton
          secondary
          title={t('Runs the app. Its code runs on this computer with your rights.')}
          onClick={() => {
            api.postMessage({ type: 'tryIt' });
          }}
        >
          <span className="codicon codicon-play" aria-hidden="true" /> {t('Try It')}
        </VscodeButton>
      </div>
      {pending && (
        <>
          <VscodeTextarea
            className="comment"
            aria-label={t('Comment')}
            placeholder={t('Write what the agent should change, or why you reject the app.')}
            maxlength={MAX_COMMENT_LENGTH}
            rows={5}
            value={comment}
            disabled={review.busy}
            onInput={(event) => {
              const value = (event.target as HTMLTextAreaElement).value;
              setComment(value);
              api.setState({ key: stateKey, comment: value });
            }}
          />
          <div className="actions">
            <VscodeButton
              disabled={review.busy || trimmed === ''}
              title={trimmed === '' ? t('Write a comment first.') : ''}
              onClick={() => {
                api.postMessage({ type: 'requestChanges', comment: trimmed, round });
              }}
            >
              <span className="codicon codicon-comment" aria-hidden="true" /> {t('Request Changes')}
            </VscodeButton>
            <VscodeButton
              secondary
              disabled={review.busy}
              onClick={() => {
                api.postMessage(
                  trimmed === ''
                    ? { type: 'reject', round }
                    : { type: 'reject', reason: trimmed, round },
                );
              }}
            >
              <span className="codicon codicon-close" aria-hidden="true" /> {t('Reject')}
            </VscodeButton>
            <VscodeButton
              disabled={review.busy}
              onClick={() => {
                api.postMessage({ type: 'approve', round });
              }}
            >
              <span className="codicon codicon-check" aria-hidden="true" />{' '}
              {t('Approve and Save...')}
            </VscodeButton>
          </div>
        </>
      )}
    </section>
  );
}
