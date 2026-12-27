// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Small parts that the view of the workflows uses in more than one place. */

import { type ReactNode, useId, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';

import type { StepRunView } from '../../../workflows/protocol';
import type { RunLine } from '../../../workflows/runData';
import { t } from '../../strings';
import type { WorkflowController } from './workflowController';
import {
  draftKey,
  draftsOf,
  type Part,
  shownText,
  type Text,
  type TextField,
  type WorkflowsState,
} from './workflowState';

export const say = ([text, ...args]: Text): string => t(text, ...args);

interface IconButtonProps {
  icon: string;
  label: string;
  /** It keeps the focus when it is off, for example at the end of the list. */
  isOff?: boolean;
  focusId?: string;
  isPressed?: boolean;
  onClick: () => void;
}

export function IconButton(props: IconButtonProps) {
  const { icon, label, isOff = false, focusId, isPressed, onClick } = props;
  return (
    <button
      type="button"
      className="icon-button"
      title={label}
      aria-label={label}
      aria-disabled={isOff || undefined}
      aria-pressed={isPressed}
      data-wf-focus={focusId}
      onClick={() => {
        if (!isOff) {
          onClick();
        }
      }}
    >
      <i className={'codicon codicon-' + icon} aria-hidden="true" />
    </button>
  );
}

// VS Code opens every <a href> itself, and a description can come from an agent. So the address is only
// text. The page may not load pictures.
const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <span className="wf-link" title={href}>
      {children}
    </span>
  ),
  img: ({ alt }) => <span>{alt}</span>,
};

/** react-markdown shows raw HTML as text. */
export function Description({ text }: { text: string }) {
  return (
    <div className="wf-markdown">
      <Markdown components={COMPONENTS}>{text}</Markdown>
    </div>
  );
}

/**
 * If the fields of the details are open. They open when one of them has an error, and stay open while the
 * user corrects it.
 */
export function useDetails(
  state: WorkflowsState,
  part: Part,
): [boolean, (isOpen: boolean) => void] {
  const [isOpen, setIsOpen] = useState(false);
  const hasError = draftsOf(state, part).some(
    ({ field, problem }) => field !== 'text' && problem?.kind === 'error',
  );
  if (hasError && !isOpen) {
    setIsOpen(true);
  }
  return [isOpen, setIsOpen];
}

interface DraftInputProps {
  controller: WorkflowController;
  state: WorkflowsState;
  part: Part;
  field: TextField;
  label: string;
  placeholder?: string;
  isLong?: boolean;
  isLocked: boolean;
}

/** A field of the details. Its text is a draft until it is in the file. */
export function DraftInput(props: DraftInputProps) {
  const { controller, state, part, field, label, placeholder, isLong = false, isLocked } = props;
  const id = useId();
  const problem = state.drafts[draftKey(part, field)]?.problem;
  const error = problem?.kind === 'error' ? say(problem.text) : undefined;
  const common = {
    id,
    value: shownText(state, part, field),
    placeholder,
    readOnly: isLocked,
    spellCheck: isLong || field === 'title',
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': error === undefined ? undefined : id + '-error',
    onBlur: () => {
      controller.commit(part, field);
    },
  };
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <div>
        {isLong ? (
          <textarea
            {...common}
            rows={3}
            onChange={({ target }) => {
              controller.type(part, field, target.value);
            }}
          />
        ) : (
          <input
            {...common}
            type="text"
            autoComplete="off"
            className={field === 'title' ? '' : 'is-code'}
            onChange={({ target }) => {
              controller.type(part, field, target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                controller.commit(part, field);
              }
            }}
          />
        )}
        {error !== undefined && (
          <p id={id + '-error'} className="field-message error">
            {error}
          </p>
        )}
      </div>
    </>
  );
}

export function Note(props: { kind: 'error' | 'warning' | 'info'; children: ReactNode }) {
  const { kind, children } = props;
  return (
    <div
      className={'note wf-note' + (kind === 'warning' ? '' : ' is-' + kind)}
      role={kind === 'error' ? 'alert' : undefined}
    >
      {children}
    </div>
  );
}

// ---------- states of runs ----------

export type ShownState = StepRunView['state'] | 'running';

const STATES = {
  passed: { icon: 'pass', className: 'status is-ok', text: 'Passed' },
  failed: { icon: 'error', className: 'status is-error', text: 'Failed' },
  cancelled: { icon: 'circle-slash', className: 'status', text: 'Cancelled' },
  skipped: { icon: 'circle-slash', className: 'status', text: 'Skipped' },
  running: { icon: 'loading codicon-modifier-spin', className: 'status', text: 'Running...' },
} as const;

/** With the status of the answer, when there is one. */
export function StateText({ state, status }: { state: ShownState; status?: number | undefined }) {
  const { icon, className, text } = STATES[state];
  return (
    <span className={className + ' wf-state'}>
      <i className={'codicon codicon-' + icon} aria-hidden="true" />
      {status === undefined ? (
        t(text)
      ) : (
        <>
          <span className="sr-only">{t(text)} </span>
          {status}
        </>
      )}
    </span>
  );
}

export const stateIcon = (state: ShownState): string => STATES[state].icon;

export function endText({ state, failedStep }: RunLine): string {
  if (state === 'failed') {
    return failedStep === undefined ? t('failed') : t('failed in step {0}', failedStep + 1);
  }
  return state === 'passed' ? t('passed') : t('cancelled');
}
