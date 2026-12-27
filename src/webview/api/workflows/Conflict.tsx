// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';

import { t } from '../../strings';
import { Note, say } from './parts';
import type { WorkflowController } from './workflowController';
import {
  type Draft,
  draftKey,
  draftsOf,
  isStale,
  lockedReason,
  lostDrafts,
  type Part,
  samePart,
  selectedWorkflow,
  workflowOf,
  type WorkflowsState,
} from './workflowState';

interface Props {
  controller: WorkflowController;
  state: WorkflowsState;
}

/** The typed text is not in the file. The user decides which text stays. */
export function Conflict({ controller, state, part }: Props & { part: Part }) {
  const isConflict = isStale(state, part);
  const problem = state.drafts[draftKey(part, 'text')]?.problem;
  if (!isConflict && problem?.kind !== 'error') {
    return null;
  }
  const names = draftsOf(state, part)
    .filter((draft) => draft.problem?.kind === 'stale' && draft.field !== 'text')
    .map(({ text }) => text)
    .filter((text) => text.trim() !== '');
  return (
    <Note kind="error">
      <p>
        {problem?.kind === 'error'
          ? say(problem.text)
          : part.step === undefined
            ? t('Somebody else changed this workflow. Your text is not saved.')
            : t('Somebody else changed this step. Your text is not saved.')}
      </p>
      {names.length > 0 && <p className="dim">{t('Your text: {0}', names.join(', '))}</p>}
      <VscodeButton
        onClick={() => {
          controller.keepMine(part);
        }}
      >
        {isConflict ? t('Keep My Text') : t('Try Again')}
      </VscodeButton>
      <VscodeButton
        secondary
        onClick={() => {
          controller.useFile(part);
        }}
      >
        {t('Use the Text of the File')}
      </VscodeButton>
    </Note>
  );
}

/** Texts of workflows and steps that somebody else deleted or renamed while the user typed. */
export function LostTexts({ controller, state }: Props) {
  const drafts = lostDrafts(state);
  const parts = drafts
    .map(({ part }) => part)
    .filter((part, index, all) => all.findIndex((other) => samePart(other, part)) === index);
  return parts.map((part) => (
    <LostText
      key={draftKey(part, 'text')}
      controller={controller}
      state={state}
      part={part}
      drafts={drafts.filter((draft) => samePart(draft.part, part))}
    />
  ));
}

function LostText({ controller, state, part, drafts }: Props & { part: Part; drafts: Draft[] }) {
  const { workflow, step } = part;
  const isThere = workflowOf(state, workflow) !== undefined;
  const canAdd =
    step !== undefined &&
    drafts.at(-1)?.step !== undefined &&
    (isThere || selectedWorkflow(state) !== undefined) &&
    !lockedReason(state);
  const name = step === undefined || workflow === state.selected ? step : workflow + ' / ' + step;
  return (
    <Note kind="error">
      <p>
        {name === undefined
          ? t('The workflow "{0}" is no longer in the file. Your text is not saved.', workflow)
          : t('The step "{0}" is no longer in the file. Your text is not saved.', name)}
      </p>
      {drafts.map(({ field, text }) => (
        <pre key={field} className="wf-pre">
          {text}
        </pre>
      ))}
      {canAdd && (
        <VscodeButton
          onClick={() => {
            controller.addAgain(part);
          }}
        >
          {isThere ? t('Add as New Step') : t('Add to This Workflow')}
        </VscodeButton>
      )}
      <VscodeButton
        secondary
        onClick={() => {
          void navigator.clipboard
            .writeText(drafts.map(({ text }) => text).join('\n\n'))
            .then(() => {
              controller.dispatch({ type: 'announce', text: ['Copied: {0}', name ?? workflow] });
            });
        }}
      >
        {t('Copy')}
      </VscodeButton>
      <VscodeButton
        secondary
        onClick={() => {
          controller.useFile(part);
        }}
      >
        {t('Discard')}
      </VscodeButton>
    </Note>
  );
}
