// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { type SubmitEvent, useId, useState } from 'react';

import type { Workflow } from '../../../workflows/types';
import { t } from '../../strings';
import { formatWhen } from '../historyText';
import { endText, IconButton, stateIcon } from './parts';
import type { WorkflowController } from './workflowController';
import { lockedReason, type MessageOf, type WorkflowsState } from './workflowState';

interface Props {
  controller: WorkflowController;
  state: WorkflowsState;
}

export function WorkflowList({ controller, state }: Props) {
  const { file, view, creating, linked } = state;
  const isLocked = view === 'broken' || lockedReason(state) !== undefined;
  return (
    <section className="wf-list" aria-label={t('Workflows')}>
      <div className="wf-list-head">
        <h2>{t('Workflows')}</h2>
        {!isLocked && (file?.workflows.length ?? 0) > 0 && (
          <IconButton
            icon="add"
            label={t('New Workflow')}
            focusId="new-workflow"
            onClick={() => {
              controller.dispatch({ type: 'creating' });
            }}
          />
        )}
      </div>
      {creating && !isLocked && <NewWorkflow controller={controller} />}
      {view !== 'broken' && (
        <ul className="wf-rows">
          {file?.workflows.map((workflow) => (
            <li key={workflow.id}>
              <Row controller={controller} state={state} workflow={workflow} />
            </li>
          ))}
        </ul>
      )}
      {view === 'file' && file && (
        <div className="wf-file dim">
          <p>{t('Saved in {0}', file.name)}</p>
          {linked?.isVisibleToAgents === false && <p>{t('Agents cannot see this file.')}</p>}
        </div>
      )}
      {linked && linked.files.length > 0 && (
        <LinkedFiles controller={controller} files={linked.files} />
      )}
    </section>
  );
}

function LinkedFiles({
  controller,
  files,
}: Pick<Props, 'controller'> & Pick<MessageOf<'linked'>, 'files'>) {
  const id = useId();
  return (
    <div className="wf-linked">
      <div className="wf-list-head">
        <h2 id={id}>{t('Linked Files')}</h2>
      </div>
      <ul className="wf-rows" aria-labelledby={id}>
        {files.map(({ name, titles, more }, index) => (
          <li key={name}>
            <button
              type="button"
              className="wf-row"
              title={t('Opens in the editor "API Workflows"')}
              onClick={() => {
                controller.openLinked(index, name);
              }}
            >
              <i className="codicon codicon-go-to-file" aria-hidden="true" />
              <span className="wf-row-text">
                {titles.length > 0 && (
                  <>
                    <span className="wf-row-title" title={titles.join('\n')}>
                      {[...titles, ...(more > 0 ? ['+' + String(more)] : [])].join(' · ')}
                    </span>{' '}
                  </>
                )}
                <span className="dim">{name}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Row({ controller, state, workflow }: Props & { workflow: Workflow }) {
  const { file, selected, running, lastRuns, drafts } = state;
  const { id, title, steps } = workflow;
  const isRunning = running?.workflow === id;
  const lastRun = lastRuns[id];
  const icon = isRunning
    ? stateIcon('running')
    : lastRun
      ? stateIcon(lastRun.state)
      : 'circle-outline';
  const count = steps.length === 1 ? t('1 step') : t('{0} steps', steps.length);
  const run = isRunning
    ? t('Running...')
    : lastRun && endText(lastRun) + ' ' + formatWhen(lastRun.at);
  const approval = file?.approvals[id] ?? 'approved';
  const isUnsaved = Object.values(drafts).some(
    ({ part, problem }) => part.workflow === id && problem !== undefined,
  );
  return (
    <button
      type="button"
      className="wf-row"
      aria-current={id === selected ? 'true' : undefined}
      onClick={() => {
        controller.select(id);
      }}
    >
      <i className={'codicon codicon-' + icon} aria-hidden="true" />
      <span className="wf-row-text">
        <span className="wf-row-title" title={title}>
          {title}
        </span>{' '}
        <span className="dim">{[count, run].filter(Boolean).join(' · ')}</span>{' '}
        {approval !== 'approved' && <span className="chip">{t('Needs a review')}</span>}{' '}
        {isUnsaved && <span className="chip">{t('Not saved')}</span>}
      </span>
    </button>
  );
}

const focusNew = (element: HTMLElement | null): void => {
  element?.focus();
};

function NewWorkflow({ controller }: Pick<Props, 'controller'>) {
  const id = useId();
  const [title, setTitle] = useState('');
  const submit = (event: SubmitEvent): void => {
    event.preventDefault();
    if (title.trim() !== '') {
      controller.createWorkflow(title.trim());
    }
  };
  return (
    <form
      className="wf-new"
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          controller.dispatch({ type: 'notCreating' });
        }
      }}
    >
      <label htmlFor={id}>{t('Title')}</label>
      <input
        id={id}
        ref={focusNew}
        type="text"
        autoComplete="off"
        value={title}
        onChange={({ target }) => {
          setTitle(target.value);
        }}
      />
      <span className="wf-new-buttons">
        <VscodeButton type="submit" disabled={title.trim() === ''}>
          {t('Create')}
        </VscodeButton>
        <VscodeButton
          secondary
          onClick={() => {
            controller.dispatch({ type: 'notCreating' });
          }}
        >
          {t('Cancel')}
        </VscodeButton>
      </span>
    </form>
  );
}
