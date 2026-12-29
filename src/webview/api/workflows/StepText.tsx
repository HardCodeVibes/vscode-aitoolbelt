// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useEffectEvent, useMemo, useRef } from 'react';

import type { Workflow, WorkflowStep } from '../../../workflows/types';
import { CodeEditor, type CodeEditorHandle } from '../../shared/CodeEditor';
import { t } from '../../strings';
import type { WorkflowController } from './workflowController';
import {
  draftKey,
  fileText,
  isStale,
  type Part,
  shownFields,
  shownText,
  type WorkflowsState,
} from './workflowState';

interface Props {
  controller: WorkflowController;
  state: WorkflowsState;
  workflow: Workflow;
  step: WorkflowStep;
  isLocked: boolean;
  onRun: () => void;
}

/** The request or the script of the open step. */
export function StepText({ controller, state, workflow, step, isLocked, onRun }: Props) {
  const part: Part = { workflow: workflow.id, step: step.id };
  const editor = useRef<CodeEditorHandle>(null);
  const inFile = fileText(state, part, 'text') ?? '';
  const hasDraft = state.drafts[draftKey(part, 'text')] !== undefined;
  const { goTo } = state;
  const label = step.type === 'request' ? t('Request') : t('Script');
  const language = step.type === 'request' ? 'http-request' : step.language;

  // The newest state, not the one of this render: a key can be pressed in between.
  const showNewest = useEffectEvent(() => {
    editor.current?.replaceAll(shownText(controller.getState(), part, 'text'));
  });
  useEffect(() => {
    if (!hasDraft) {
      showNewest();
    }
  }, [hasDraft, inFile]);

  useEffect(() => {
    if (goTo?.step === step.id) {
      editor.current?.goToLine(goTo.line);
      controller.dispatch({ type: 'wentTo' });
    }
  }, [controller, goTo, step.id]);

  const fields = shownFields(state);
  const problems = useMemo(
    () =>
      (fields?.problems ?? [])
        .filter((problem) => problem.step === step.id)
        .map(({ line = 1, message }) => ({ line, message })),
    [fields, step.id],
  );
  const names = useMemo(() => {
    const before = workflow.steps.slice(
      0,
      workflow.steps.findIndex(({ id }) => id === step.id),
    );
    const isSecret = (type: string): boolean => type === 'secret' || type === 'env';
    const all = workflow.fields ?? [];
    return {
      steps: before.map(({ id }) => id),
      values: all
        .filter(({ type }) => !isSecret(type) && type !== 'upload')
        .map(({ name }) => name),
      secrets: all.filter(({ type }) => isSecret(type)).map(({ name }) => name),
    };
  }, [workflow, step.id]);

  return (
    <>
      <div className="wf-editor">
        <CodeEditor
          key={String(isLocked)}
          ref={editor}
          text={shownText(state, part, 'text')}
          language={language}
          readOnly={isLocked}
          label={label}
          names={names}
          problems={problems}
          onChange={(text) => {
            controller.type(part, 'text', text);
          }}
          onSubmit={onRun}
        />
      </div>
      {step.type === 'script' && !isLocked && (
        <p className="wf-hint dim">{t('Press Escape and then Tab to leave the editor.')}</p>
      )}
      {problems.length > 0 && (
        <ul className="problems" aria-label={t('Problems')}>
          {problems.map(({ line, message }, index) => (
            <li key={index}>
              <button
                type="button"
                onClick={() => {
                  editor.current?.goToLine(line);
                }}
              >
                <i className="codicon codicon-error" aria-hidden="true" />
                <span>{t('Line {0}: {1}', line, message)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {hasDraft && isStale(state, part) && (
        <>
          <h4 className="wf-heading">{t('Text of the File')}</h4>
          <div className="wf-editor">
            <CodeEditor
              key={inFile}
              text={inFile}
              language={language}
              readOnly
              label={t('Text of the File')}
            />
          </div>
        </>
      )}
    </>
  );
}
