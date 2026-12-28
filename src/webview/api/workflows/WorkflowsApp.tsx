// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useEffectEvent, useState } from 'react';

import type {
  GoToRun,
  WorkflowsFromWebview,
  WorkflowsToWebview,
} from '../../../workflows/protocol';
import { t } from '../../strings';
import type { VsCodeApi } from '../../vscodeApi';
import { isInCodeEditor, pageKey } from '../pageKeys';
import { useWorkflows, type WorkflowsKept } from './useWorkflows';
import { runNow, Workflows, type WorkflowsLook } from './Workflows';

/** Kept by VS Code for this tab. Of the user, it has only typed texts that are not saved. */
export type WorkflowsPage = WorkflowsLook & WorkflowsKept;

/** The page of the own editor of .http-workflows files: the workflows without the client. */
export function WorkflowsApp({ api }: { api: VsCodeApi<WorkflowsFromWebview, WorkflowsPage> }) {
  const [page, setPage] = useState<WorkflowsPage>(() => api.getState() ?? {});
  // The newest state, not the one of this render: it has the drafts.
  const keep = (change: WorkflowsPage): void => {
    api.setState({ ...api.getState(), ...change });
  };
  const changePage = (change: WorkflowsPage): void => {
    setPage((before) => ({ ...before, ...change }));
    keep(change);
  };
  const [controller, state] = useWorkflows(
    (message) => {
      api.postMessage(message);
    },
    page,
    changePage,
    (drafts) => {
      keep({ drafts });
    },
  );

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const key = pageKey(event);
    if (key === 'enter') {
      event.stopPropagation();
      // The code editor knows this key itself.
      if (!event.defaultPrevented && !isInCodeEditor(event)) {
        event.preventDefault();
        if (!event.repeat) {
          runNow(controller);
        }
      }
    } else if (key !== undefined && isInText(event)) {
      // The undo of a text. Everywhere else, VS Code undoes the last change of the file.
      event.stopPropagation();
    }
  });

  useEffect(() => {
    const listener = ({ data }: MessageEvent<WorkflowsToWebview | GoToRun>): void => {
      if (data.type === 'goToRun') {
        controller.goToRun(data);
      } else {
        controller.receive(data);
      }
    };
    const keyListener = (event: KeyboardEvent): void => {
      onKeyDown(event);
    };
    window.addEventListener('message', listener);
    document.addEventListener('keydown', keyListener);
    controller.open();
    return () => {
      window.removeEventListener('message', listener);
      document.removeEventListener('keydown', keyListener);
    };
  }, [controller]);

  return (
    <div className="api-app">
      <h1 className="sr-only">{t('API Workflows')}</h1>
      <Workflows
        controller={controller}
        state={state}
        look={page}
        onLook={changePage}
        dotenvFile=".env"
      />
    </div>
  );
}

const isInText = (event: Event): boolean =>
  isInCodeEditor(event) ||
  (event.target instanceof Element && event.target.matches('input:not([type=checkbox]), textarea'));
