// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useId } from 'react';

import type { StepRunView } from '../../../workflows/protocol';
import { WORKFLOW_LIMITS, type Workflow, type WorkflowStep } from '../../../workflows/types';
import { t } from '../../strings';
import { Conflict } from './Conflict';
import {
  Description,
  DraftInput,
  IconButton,
  type ShownState,
  StateText,
  useDetails,
} from './parts';
import { StepText } from './StepText';
import type { WorkflowController } from './workflowController';
import {
  blockedReason,
  draftsOf,
  type Part,
  shownFields,
  stepFocus,
  type WorkflowsState,
} from './workflowState';

interface Props {
  controller: WorkflowController;
  state: WorkflowsState;
  workflow: Workflow;
  step: WorkflowStep;
  index: number;
  isLocked: boolean;
  /** In the run that is shown. */
  run: StepRunView | undefined;
  isCurrent: boolean;
  /** The id of the text that says why nothing can run now. */
  reasonId: string | undefined;
  onRun: (options?: { upTo: string }) => void;
}

const LANGUAGES = { typescript: 'TypeScript', python: 'Python' } as const;

export function StepCard(props: Props) {
  const { controller, state, workflow, step, index, isLocked, run, isCurrent, reasonId, onRun } =
    props;
  const { id } = step;
  const part: Part = { workflow: workflow.id, step: id };
  const bodyId = useId();
  const [hasDetails, setHasDetails] = useDetails(state, part);
  const isOpen = state.openStep === id;
  const problems =
    shownFields(state)?.problems.filter((problem) => problem.step === id).length ?? 0;
  const isUnsaved = draftsOf(state, part).some(({ problem }) => problem !== undefined);
  const shown: ShownState | undefined = isCurrent ? 'running' : run?.state;
  const count = workflow.steps.length;
  const operation = { workflow: workflow.id, id };

  return (
    <li className={isOpen ? 'wf-step is-open' : 'wf-step'}>
      <button
        type="button"
        className="wf-step-head"
        aria-expanded={isOpen}
        aria-controls={isOpen ? bodyId : undefined}
        aria-keyshortcuts={isLocked ? undefined : 'Alt+ArrowUp Alt+ArrowDown'}
        data-wf-focus={stepFocus(id, 'head')}
        onClick={() => {
          controller.openStep(isOpen ? undefined : id);
        }}
        onKeyDown={(event) => {
          const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
          if (event.altKey && by !== undefined && !isLocked) {
            event.preventDefault();
            controller.move(id, by, 'head');
          }
        }}
      >
        <span className="wf-number dim">{index + 1}</span>{' '}
        <i
          className={'codicon codicon-' + (step.type === 'request' ? 'send' : 'code')}
          aria-hidden="true"
        />
        <span className="wf-step-title">{step.title ?? id}</span>{' '}
        {step.title !== undefined && <code className="dim wf-step-id">{id}</code>}{' '}
        <span className="grow" />
        {problems > 0 && (
          <span className="status is-error wf-state">
            <i className="codicon codicon-error" aria-hidden="true" />
            {problems === 1 ? t('1 problem') : t('{0} problems', problems)}
          </span>
        )}{' '}
        {isUnsaved && (
          <span className="wf-state wf-unsaved">
            <i className="codicon codicon-warning" aria-hidden="true" />
            {t('Not saved')}
          </span>
        )}{' '}
        <span className="chip">
          {step.type === 'request' ? t('Request') : LANGUAGES[step.language]}
        </span>{' '}
        {shown && <StateText state={shown} status={isCurrent ? undefined : run?.status} />}
        <i
          className={'codicon codicon-chevron-' + (isOpen ? 'down' : 'right')}
          aria-hidden="true"
        />
      </button>
      {isOpen && (
        <div id={bodyId} className="wf-step-body">
          <div className="wf-step-bar">
            <VscodeButton
              secondary
              aria-disabled={state.running !== undefined || blockedReason(state) !== undefined}
              aria-describedby={reasonId}
              onClick={() => {
                onRun({ upTo: id });
              }}
            >
              <i className="codicon codicon-run-below" aria-hidden="true" />
              {t('Run to Here')}
            </VscodeButton>
            <span className="grow" />
            {!isLocked && (
              <>
                <IconButton
                  icon="arrow-up"
                  label={t('Move Up')}
                  isOff={index === 0}
                  focusId={stepFocus(id, 'up')}
                  onClick={() => {
                    controller.move(id, -1, 'up');
                  }}
                />
                <IconButton
                  icon="arrow-down"
                  label={t('Move Down')}
                  isOff={index === count - 1}
                  focusId={stepFocus(id, 'down')}
                  onClick={() => {
                    controller.move(id, 1, 'down');
                  }}
                />
                <IconButton
                  icon="edit"
                  label={t('Edit Details')}
                  isPressed={hasDetails}
                  onClick={() => {
                    setHasDetails(!hasDetails);
                  }}
                />
                <IconButton
                  icon="copy"
                  label={t('Copy')}
                  onClick={() => {
                    controller.apply({ op: 'copyStep', ...operation });
                  }}
                />
                <IconButton
                  icon="trash"
                  label={t('Delete')}
                  onClick={() => {
                    controller.apply({ op: 'deleteStep', ...operation });
                  }}
                />
              </>
            )}
          </div>
          {hasDetails && !isLocked ? (
            <StepDetails {...props} part={part} />
          ) : (
            step.description !== undefined && <Description text={step.description} />
          )}
          <Conflict controller={controller} state={state} part={part} />
          <StepText
            controller={controller}
            state={state}
            workflow={workflow}
            step={step}
            isLocked={isLocked}
            onRun={() => {
              onRun();
            }}
          />
        </div>
      )}
    </li>
  );
}

function StepDetails({ controller, state, step, isLocked, part }: Props & { part: Part }) {
  const checkId = useId();
  const common = { controller, state, part, isLocked };
  return (
    <div className="wf-details">
      <DraftInput {...common} field="title" label={t('Title')} />
      <DraftInput {...common} field="id" label={t('ID')} />
      <DraftInput {...common} field="description" label={t('Description')} isLong />
      {step.type === 'request' && (
        <DraftInput
          {...common}
          field="expectStatus"
          label={t('Expected status')}
          placeholder={t('200 to 399')}
        />
      )}
      <DraftInput
        {...common}
        field="timeout"
        label={t('Time limit in seconds')}
        placeholder={String(WORKFLOW_LIMITS.stepMs / 1000)}
      />
      <span />
      <label className="wf-check" htmlFor={checkId}>
        <input
          id={checkId}
          type="checkbox"
          checked={step.continueOnError === true}
          onChange={({ target }) => {
            controller.apply({
              op: 'updateStep',
              workflow: part.workflow,
              id: step.id,
              change: { continueOnError: target.checked },
            });
          }}
        />
        {t('Continue on Error')}
      </label>
    </div>
  );
}
