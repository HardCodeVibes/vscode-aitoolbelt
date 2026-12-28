// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useId } from 'react';

import { t } from '../../strings';
import { formatWhen } from '../historyText';
import { endText, IconButton, type ShownState, StateText } from './parts';
import { StepResult } from './StepResult';
import type { WorkflowController } from './workflowController';
import { isRunning, runStepOf, shownRun, stepOf, type WorkflowsState } from './workflowState';

interface Props {
  controller: WorkflowController;
  state: WorkflowsState;
  isRaw: boolean;
  onRaw: (isRaw: boolean) => void;
}

/** A run of the selected workflow: the state of its steps, and all data of one of them. */
export function RunPane({ controller, state, isRaw, onRaw }: Props) {
  const { lines, selected = '' } = state;
  const listId = useId();
  const run = shownRun(state);
  const isActive = isRunning(state);
  const runId = run?.line?.id;
  const stepId = runStepOf(state);
  const step = run?.steps.find(({ id }) => id === stepId);
  const isStored = runId !== undefined && runId !== '';
  const canOpenStep =
    state.view === 'file' &&
    step !== undefined &&
    stepOf(state, { workflow: selected, step: step.id }) !== undefined;
  const options = [
    ...(isActive ? [{ value: 'running', label: t('Running...') }] : []),
    ...(run?.line?.id === ''
      ? [{ value: '', label: endText(run.line) + ' · ' + t('Not stored') }]
      : []),
    ...lines.map((line) => ({
      value: line.id,
      // With the agent that asked for the run.
      label: [formatWhen(line.at), endText(line), ...(line.agent ? [line.agent] : [])].join(' · '),
    })),
  ];

  return (
    <section className="wf-run" aria-label={t('Run')} aria-busy={isActive}>
      <div className="bar">
        <h2>{t('Run')}</h2>
        {options.length > 0 && (
          <select
            id={listId}
            className="grow"
            aria-label={t('Runs')}
            value={isActive ? 'running' : (runId ?? '')}
            disabled={isActive}
            onChange={({ target }) => {
              controller.post({ type: 'openRun', id: target.value });
            }}
          >
            {options.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        )}
        <span className="actions">
          {isStored && (
            <>
              <IconButton
                icon="save"
                label={t('Save Run as JSON')}
                onClick={() => {
                  controller.post({ type: 'saveRun', id: runId });
                }}
              />
              <IconButton
                icon="trash"
                label={t('Delete Run')}
                onClick={() => {
                  controller.post({ type: 'deleteRun', id: runId });
                }}
              />
            </>
          )}
          {lines.length > 0 && !isActive && (
            <IconButton
              icon="clear-all"
              label={t('Clear Runs')}
              onClick={() => {
                controller.post({ type: 'clearRuns' });
              }}
            />
          )}
        </span>
      </div>
      {isActive && <div className="progress" aria-hidden="true" />}
      <span className="sr-only" role="status">
        {isActive ? t('Running...') : run?.line ? endText(run.line) : ''}
      </span>
      {run ? (
        <>
          <ol className="wf-run-steps" aria-label={t('Steps of the run')}>
            {run.workflow.steps.map(({ id, title }, index) => {
              const item = run.steps.find((other) => other.id === id);
              const shown: ShownState | undefined = run.current === id ? 'running' : item?.state;
              return (
                <li key={id}>
                  <button
                    type="button"
                    aria-current={id === stepId ? 'true' : undefined}
                    onClick={() => {
                      controller.dispatch({ type: 'runStep', step: id });
                    }}
                  >
                    <span className="wf-number">{index + 1}</span>{' '}
                    <span className="wf-step-title">{title ?? id}</span>{' '}
                    {shown ? (
                      <StateText
                        state={shown}
                        status={shown === 'running' ? undefined : item?.status}
                      />
                    ) : (
                      <span className="dim">{t('Not run')}</span>
                    )}
                    {item && shown !== 'running' && (
                      <span className="dim wf-time">
                        {t('{0} ms', Math.round(item.durationMs))}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
          {step ? (
            <StepResult
              key={[runId ?? 'running', step.id].join('/')}
              step={step}
              isScript={run.workflow.steps.some(
                ({ id, type }) => id === step.id && type === 'script',
              )}
              isStored={isStored}
              isRaw={isRaw}
              onRaw={onRaw}
              onLine={
                canOpenStep
                  ? (line) => {
                      controller.goTo(step.id, line);
                    }
                  : undefined
              }
              onOpen={() => {
                controller.post({ type: 'openResponse', id: runId ?? '', step: step.id });
              }}
              onSave={(choice) => {
                controller.post({ type: 'saveResponse', id: runId ?? '', step: step.id, choice });
              }}
              onCopied={(text) => {
                controller.dispatch({ type: 'announce', text: ['Copied: {0}', text] });
              }}
            />
          ) : (
            stepId !== undefined && <p className="empty-state">{t('This step did not run.')}</p>
          )}
        </>
      ) : (
        <p className="empty-state">{t('No runs yet.')}</p>
      )}
    </section>
  );
}
