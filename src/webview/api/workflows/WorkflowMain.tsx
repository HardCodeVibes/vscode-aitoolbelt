// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useId, useMemo } from 'react';

import type { Workflow } from '../../../workflows/types';
import { t } from '../../strings';
import { MenuButton } from '../MenuButton';
import { Conflict, LostTexts } from './Conflict';
import type { StepKind } from './newSteps';
import { Description, DraftInput, IconButton, Note, say, useDetails } from './parts';
import { RunFields } from './RunFields';
import { StepCard } from './StepCard';
import type { WorkflowController } from './workflowController';
import {
  blockedReason,
  isRunning,
  keptDrafts,
  lockedReason,
  selectedWorkflow,
  shownRun,
  viewKey,
  type WorkflowsState,
} from './workflowState';

interface Props {
  controller: WorkflowController;
  state: WorkflowsState;
  dotenvFile: string;
  onRun: (options?: { upTo?: string | undefined; allowEmpty?: boolean }) => void;
}

/** The selected workflow with its fields and steps, or why there is none. */
export function WorkflowMain(props: Props) {
  const { controller, state } = props;
  const { view, broken, notice } = state;
  const workflow = selectedWorkflow(state);
  const locked = lockedReason(state);
  const { drafts } = state;
  const isKept = useMemo(() => keptDrafts({ drafts }).isComplete, [drafts]);
  const openJson = (
    <VscodeButton
      secondary
      onClick={() => {
        controller.post({ type: 'openJson' });
      }}
    >
      {t('Open as JSON')}
    </VscodeButton>
  );
  if (view === 'broken') {
    const { message, path, line } = broken?.problem ?? {};
    const detail = [path, message].filter(Boolean).join(': ');
    return (
      <div className="wf-empty">
        <h2>
          {broken?.reason === 'large' ? t('The file is too big.') : t('The file has an error.')}
        </h2>
        {detail !== '' && (
          <p className="dim">{line === undefined ? detail : t('Line {0}: {1}', line, detail)}</p>
        )}
        <p>{t('Correct the file as text. Then the workflows are here again.')}</p>
        {openJson}
      </div>
    );
  }
  return (
    <>
      {locked && (
        <Note kind="info">
          <p>{say(locked)}</p>
          {openJson}
        </Note>
      )}
      {notice && (
        <Note kind={notice.isError ? 'error' : 'warning'}>
          <span className="grow">
            {say(notice.text)}{' '}
            {notice.steps?.map((step) => (
              <button
                key={step}
                type="button"
                className="text-button wf-inline"
                onClick={() => {
                  controller.openStep(step);
                }}
              >
                <code>{step}</code>
              </button>
            ))}
          </span>
          <IconButton
            icon="close"
            label={t('Close')}
            onClick={() => {
              controller.dispatch({ type: 'dismiss' });
            }}
          />
        </Note>
      )}
      {!isKept && (
        <Note kind="warning">
          <p>{t('Not all texts are saved yet. Keep this tab open until they are saved.')}</p>
        </Note>
      )}
      <LostTexts controller={controller} state={state} />
      {workflow ? (
        // A new workflow starts with closed details.
        <Selected
          key={viewKey(state, { workflow: workflow.id })}
          {...props}
          workflow={workflow}
          isLocked={locked !== undefined}
        />
      ) : (
        !state.creating && (
          <div className="wf-empty">
            <h2>{t('There are no workflows yet.')}</h2>
            <p className="dim">
              {t(
                'A workflow sends several requests one after the other. Small scripts can check the results.',
              )}
            </p>
            {!locked && (
              <VscodeButton
                data-wf-focus="new-workflow"
                onClick={() => {
                  controller.dispatch({ type: 'creating' });
                }}
              >
                <i className="codicon codicon-add" aria-hidden="true" />
                {t('New Workflow')}
              </VscodeButton>
            )}
          </div>
        )
      )}
    </>
  );
}

function Selected(props: Props & { workflow: Workflow; isLocked: boolean }) {
  const { controller, state, workflow, isLocked, dotenvFile, onRun } = props;
  const { id, title, description, steps } = workflow;
  const part = { workflow: id };
  const [hasDetails, setHasDetails] = useDetails(state, part);
  const reasonId = useId();
  const isActive = isRunning(state);
  const isWaiting = state.wish !== undefined;
  const blocked =
    blockedReason(state) ?? (steps.length === 0 ? (['Add a step first.'] as const) : undefined);
  const approval = state.file?.approvals[id] ?? 'approved';
  const run = shownRun(state);
  const common = { controller, state, part, isLocked };

  const addItem = (kind: StepKind, label: string) => ({
    key: kind,
    label,
    onChoose: () => {
      controller.addNewStep(kind);
    },
  });

  return (
    <>
      <header className="wf-head">
        <h2 tabIndex={-1} data-wf-focus="workflow" title={title}>
          {title}
        </h2>
        <code className="dim">{id}</code>
        <span className="grow" />
        {!isLocked && (
          <>
            <IconButton
              icon="edit"
              label={t('Edit Title, ID and Description')}
              isPressed={hasDetails}
              onClick={() => {
                setHasDetails(!hasDetails);
              }}
            />
            <IconButton
              icon="copy"
              label={t('Copy Workflow')}
              onClick={() => {
                controller.apply({ op: 'copyWorkflow', id });
              }}
            />
            <IconButton
              icon="trash"
              label={t('Delete Workflow')}
              onClick={() => {
                controller.apply({ op: 'deleteWorkflow', id });
              }}
            />
          </>
        )}
        <VscodeButton
          className="send"
          data-wf-focus="run"
          secondary={isActive}
          aria-disabled={!isActive && (blocked !== undefined || isWaiting)}
          aria-describedby={blocked && !isActive ? reasonId : undefined}
          title={isActive || blocked ? '' : t('Ctrl+Enter or Cmd+Enter')}
          onClick={(event) => {
            if (!isActive) {
              onRun();
            } else if (event.detail < 2) {
              // A double-click on Run must not cancel.
              controller.cancel();
            }
          }}
        >
          <i
            className={'codicon codicon-' + (isActive ? 'debug-stop' : 'play')}
            aria-hidden="true"
          />
          {isActive ? t('Cancel') : t('Run')}
        </VscodeButton>
      </header>
      <p className="wf-server">
        <span className="dim">{t('Server')}</span> <code>{state.file?.server ?? t('Not set')}</code>
      </p>
      {blocked && !isActive && (
        <p id={reasonId} className="wf-reason dim">
          {say(blocked)}
        </p>
      )}
      {isActive && (
        <p id={reasonId} className="sr-only">
          {t('This workflow runs now. Wait for its end, or cancel it.')}
        </p>
      )}
      {approval !== 'approved' && (
        <Note kind="warning">
          <span className="grow">
            {approval === 'newHost'
              ? t('This workflow would call a new host. Review it before it runs.')
              : approval === 'changed'
                ? t('This workflow or its server is not reviewed yet. Review it before it runs.')
                : t('This workflow is new. Review it before it runs.')}
          </span>
          <VscodeButton
            secondary
            onClick={() => {
              controller.post({ type: 'review', workflow: id });
            }}
          >
            {t('Review')}
          </VscodeButton>
        </Note>
      )}
      <Conflict controller={controller} state={state} part={part} />
      {hasDetails && !isLocked ? (
        <div className="wf-details">
          <DraftInput {...common} field="title" label={t('Title')} />
          <DraftInput {...common} field="id" label={t('ID')} />
          <DraftInput {...common} field="description" label={t('Description')} isLong />
        </div>
      ) : (
        description !== undefined && <Description text={description} />
      )}
      <RunFields controller={controller} state={state} dotenvFile={dotenvFile} onRun={onRun} />
      <ol className="wf-steps" aria-label={t('Steps')}>
        {steps.map((step, index) => (
          <StepCard
            key={viewKey(state, { workflow: id, step: step.id })}
            controller={controller}
            state={state}
            workflow={workflow}
            step={step}
            index={index}
            isLocked={isLocked}
            run={run?.steps.find((item) => item.id === step.id)}
            isCurrent={run?.current === step.id}
            reasonId={blocked || isActive ? reasonId : undefined}
            onRun={onRun}
          />
        ))}
      </ol>
      {!isLocked && (
        <span className="wf-add" data-wf-focus="add-step">
          <MenuButton
            label={t('Add Step')}
            icon="add"
            groups={[
              {
                items: [
                  addItem('request', t('Request')),
                  addItem('typescript', t('TypeScript Script')),
                  addItem('python', t('Python Script')),
                ],
              },
            ]}
          />
        </span>
      )}
    </>
  );
}
