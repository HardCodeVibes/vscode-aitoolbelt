// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The parts of the page that only a workflow has that an agent suggests.

import { VscodeButton } from '@vscode-elements/react-elements';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import {
  commentLength,
  hasComment,
  MAX_REVIEW_COMMENT_LENGTH,
  type ReviewDecision,
  type ReviewSuggestion,
  type WorkflowReviewContent,
  type WorkflowReviewState,
} from '../../workflows/reviewProtocol';
import { t } from '../strings';
import { Icon, Section } from './Overview';

export type Comments = NonNullable<WorkflowReviewState['comments']>;

export const commentOn = ({ stepComments }: Comments, step: string): string =>
  stepComments.find((item) => item.step === step)?.text ?? '';

export function withStepComment(comments: Comments, step: string, text: string): Comments {
  const others = comments.stepComments.filter((item) => item.step !== step);
  return { ...comments, stepComments: text === '' ? others : [...others, { step, text }] };
}

/** The limit is for all comments together. */
const maxLengthOf = ({ comment, stepComments }: Comments, own: string): number =>
  MAX_REVIEW_COMMENT_LENGTH - commentLength(comment, stepComments) + own.length;

export function suggestionNote(
  { agent, isInFile, unapproved }: ReviewSuggestion,
  { state }: WorkflowReviewContent,
): string {
  if (state !== 'changed') {
    return isInFile
      ? t(
          '{0} suggests a change of a workflow that you never approved. Read all of it before you save it.',
          agent,
        )
      : t('{0} suggests this new workflow. Read it before you save it.', agent);
  }
  return unapproved === undefined
    ? t(
        '{0} suggests a change of a workflow in this file. The comparison shows the changes.',
        agent,
      )
    : t(
        '{0} suggests a change of a workflow in this file. The comparison shows all changes since your last approval.',
        agent,
      );
}

/** What both sides of the comparison are. */
export const suggestionSides = ({ unapproved }: ReviewSuggestion): string =>
  t(unapproved === undefined ? 'In the file now, and suggested' : 'Approved before, and suggested');

const UNAPPROVED = {
  content:
    'You never approved the version that is in the file now. An agent or Git can have changed it.',
  host: 'You approved the version in the file before, but it would now call a host that you never approved.',
} as const;

/** For the overview: what the agent says, and what a save does. */
export function SuggestionDetails(props: {
  suggestion: ReviewSuggestion;
  content: WorkflowReviewContent;
}) {
  const { suggestion, content } = props;
  const { agent, message, isNewFile, isInFile, unapproved, openapi } = suggestion;
  const id = useId();
  return (
    <>
      {unapproved !== undefined && (
        <div className="note is-warning">
          <Icon name="warning" /> {t(UNAPPROVED[unapproved])}
        </div>
      )}
      {message !== undefined && (
        <div className="description" role="group" aria-labelledby={id}>
          <div className="dim" id={id}>
            {t('Message from {0}', agent)}
          </div>
          {/* Plain text: an agent is not trusted, and a link would look like one of this page. */}
          <div className="message" tabIndex={0}>
            <bdi>{message}</bdi>
          </div>
        </div>
      )}
      <Section title={t('Will Be Saved In')}>
        <p>
          <code>
            <bdi>{content.file}</bdi>
          </code>
        </p>
        <p>
          {t(
            isNewFile
              ? 'This file does not exist yet. It will be created.'
              : isInFile
                ? 'The workflow with this id in the file will be replaced.'
                : 'The workflow will be added to this file.',
          )}
        </p>
        {openapi !== undefined && (
          <p>
            <bdi>{t('It will be linked to this OpenAPI file: {0}', openapi)}</bdi>
          </p>
        )}
        <p>{t('Saving does not run anything.')}</p>
      </Section>
    </>
  );
}

interface StepCommentProps {
  step: string;
  comments: Comments;
  onChange: (comments: Comments) => void;
  /** The line with the title of the step. The button is at its end. */
  children: ReactNode;
}

export function StepComment({ step, comments, onChange, children }: StepCommentProps) {
  const [isOpened, setOpened] = useState(false);
  const own = commentOn(comments, step);
  const isShown = isOpened || own !== '';
  const field = useRef<HTMLTextAreaElement>(null);
  // The click took the button away. Not at once: the Enter key of the click would write a new line.
  useEffect(() => {
    const timer = isOpened ? setTimeout(() => field.current?.focus()) : undefined;
    return () => {
      clearTimeout(timer);
    };
  }, [isOpened]);
  return (
    <>
      <div className="bar">
        {children}
        <span className="grow" />
        {!isShown && (
          <VscodeButton
            secondary
            onClick={() => {
              setOpened(true);
            }}
          >
            <Icon name="comment" /> {t('Comment on Step')}
          </VscodeButton>
        )}
      </div>
      {isShown && (
        <div className="step-comment">
          <textarea
            ref={field}
            rows={2}
            aria-label={t('Comment on step {0}', step)}
            placeholder={t('Comment on step {0}', step)}
            maxLength={maxLengthOf(comments, own)}
            value={own}
            onChange={({ target }) => {
              // It stays when the text gets empty while the user types.
              setOpened(true);
              onChange(withStepComment(comments, step, target.value));
            }}
          />
        </div>
      )}
    </>
  );
}

interface DecisionProps {
  comments: Comments;
  onChange: (comments: Comments) => void;
  /** The page waits: for the pause after new content, or for the answer to a click. */
  isWaiting: boolean;
  isTrusted: boolean;
  onDecide: (decision: ReviewDecision) => void;
  /** What the user has viewed. */
  children: ReactNode;
}

export function DecisionBar(props: DecisionProps) {
  const { comments, onChange, isWaiting, isTrusted, onDecide, children } = props;
  const { comment, stepComments } = comments;
  const id = useId();
  return (
    <footer className="decision">
      <label className="sr-only" htmlFor={id}>
        {t('Comment for the agent')}
      </label>
      <textarea
        id={id}
        rows={2}
        placeholder={t('Comment for the agent. Request Changes needs a comment.')}
        maxLength={maxLengthOf(comments, comment)}
        value={comment}
        onChange={({ target }) => {
          onChange({ ...comments, comment: target.value });
        }}
      />
      {children}
      <span className="grow" />
      <VscodeButton
        secondary
        disabled={isWaiting}
        onClick={() => {
          onDecide('reject');
        }}
      >
        {t('Reject')}
      </VscodeButton>
      <VscodeButton
        secondary
        disabled={isWaiting || !hasComment(comment, stepComments)}
        onClick={() => {
          onDecide('requestChanges');
        }}
      >
        {t('Request Changes')}
      </VscodeButton>
      <VscodeButton
        disabled={isWaiting || !isTrusted}
        onClick={() => {
          onDecide('save');
        }}
      >
        <Icon name="check" /> {t('Approve and Save')}
      </VscodeButton>
    </footer>
  );
}
