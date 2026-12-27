// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { type CSSProperties, useEffect, useRef } from 'react';

import { t } from '../../strings';
import { leaveField } from '../leaveField';
import { Splitter, useIsNarrow } from '../Splitter';
import { say } from './parts';
import { RunPane } from './RunPane';
import type { WorkflowController } from './workflowController';
import { WorkflowList } from './WorkflowList';
import { WorkflowMain } from './WorkflowMain';
import type { WorkflowsState } from './workflowState';

/** The part of the page state that the workflows use. VS Code keeps it for this tab. */
export interface WorkflowsLook {
  /** Percent. */
  runShare?: number;
  isRaw?: boolean;
}

const START_SHARE = 38;

interface Props {
  controller: WorkflowController;
  state: WorkflowsState;
  look: WorkflowsLook;
  onLook: (look: WorkflowsLook) => void;
  dotenvFile: string;
}

export function Workflows({ controller, state, look, onLook, dotenvFile }: Props) {
  const page = useRef<HTMLElement>(null);
  const isNarrow = useIsNarrow();
  const { view, focus, announcement, selected, lines } = state;
  const { runShare = START_SHARE, isRaw = false } = look;

  useEffect(() => {
    if (focus) {
      focusOn(page.current, focus.target);
      // Later, the user is somewhere else.
      controller.dispatch({ type: 'focused' });
    }
  }, [controller, focus]);

  if (view === 'loading') {
    return null;
  }
  const hasRuns =
    selected !== undefined &&
    (view === 'file' || (view === 'broken' && (lines.length > 0 || state.run !== undefined)));
  return (
    <main className="wf" ref={page}>
      <WorkflowList controller={controller} state={state} />
      <div className="wf-work" style={{ '--share': runShare } as CSSProperties}>
        <div className="wf-main">
          <WorkflowMain
            controller={controller}
            state={state}
            dotenvFile={dotenvFile}
            onRun={(options) => {
              runNow(controller, options);
            }}
          />
        </div>
        {hasRuns && (
          <>
            {!isNarrow && (
              <Splitter
                label={t('Size of the run')}
                orientation="vertical"
                value={runShare}
                start={START_SHARE}
                isReversed
                onChange={(share) => {
                  onLook({ runShare: share });
                }}
              />
            )}
            <RunPane
              controller={controller}
              state={state}
              isRaw={isRaw}
              onRaw={(value) => {
                onLook({ isRaw: value });
              }}
            />
          </>
        )}
      </div>
      <span className="sr-only" role="status" aria-label={t('Messages')}>
        {announcement ? say(announcement.text) : ''}
      </span>
    </main>
  );
}

/** Also the value of the field that has the focus counts. */
export function runNow(
  controller: WorkflowController,
  options?: { upTo?: string | undefined; allowEmpty?: boolean },
): void {
  leaveField();
  controller.run(options);
}

const CONTROLS = 'input, textarea, vscode-button, button';

/** See "focus" of WorkflowsState. */
function focusOn(page: HTMLElement | null, target: string): void {
  const find = (attribute: string, value: string): HTMLElement | undefined =>
    [...(page?.querySelectorAll<HTMLElement>('[' + attribute + ']') ?? [])].find(
      (element) => element.getAttribute(attribute) === value,
    );
  const isField = target.startsWith('field:');
  const element = isField
    ? find('data-field', target.slice('field:'.length))
    : find('data-wf-focus', target);
  const hasFocus = element?.matches('button, vscode-button, [tabindex]') === true;
  const control = hasFocus ? element : element?.querySelector<HTMLElement>(CONTROLS);
  control?.focus();
  if (control && !control.matches(':focus')) {
    // A new <vscode-button> cannot have the focus before its first own update.
    requestAnimationFrame(() => {
      control.focus();
    });
  }
}
