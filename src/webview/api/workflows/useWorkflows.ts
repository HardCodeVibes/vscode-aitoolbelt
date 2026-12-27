// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useState, useSyncExternalStore } from 'react';

import type { WorkflowsFromWebview } from '../../../workflows/protocol';
import { WorkflowController } from './workflowController';
import type { SavedDraft, WorkflowsState } from './workflowState';

/** What the user had open. VS Code keeps it for this tab. */
export interface WorkflowsPlace {
  workflow?: string | undefined;
  step?: string | undefined;
}

export interface WorkflowsKept extends WorkflowsPlace {
  /** Typed texts that are not saved. Never a value of a field: it can be a secret. */
  drafts?: SavedDraft[] | undefined;
}

/** Keys that go to another tab, with Ctrl, Cmd or Alt. */
const TAB_KEYS = /^(?:Page(?:Up|Down)|Tab|Arrow(?:Left|Right)|[\dw[\]{}])$/i;

/** The state of the workflows. Typed text goes out before VS Code can remove the page. */
export function useWorkflows(
  post: (message: WorkflowsFromWebview) => void,
  start: WorkflowsKept,
  onPlace: (place: WorkflowsPlace) => void,
  /** It must write at once, and without the state of one render. */
  onDrafts: (drafts: SavedDraft[] | undefined) => void,
): [WorkflowController, WorkflowsState] {
  const [controller] = useState(() => new WorkflowController(post, start, onDrafts));
  const state = useSyncExternalStore(controller.subscribe, controller.getState);

  useEffect(() => {
    const flush = (): void => {
      controller.flush();
    };
    const hide = (): void => {
      if (document.visibilityState === 'hidden') {
        flush();
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey || event.altKey) && TAB_KEYS.test(event.key)) {
        flush();
      }
    };
    window.addEventListener('blur', flush);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hide);
    document.addEventListener('keydown', onKey, true);
    // A click on another tab can remove the page before it loses the focus.
    document.documentElement.addEventListener('mouseleave', flush);
    return () => {
      window.removeEventListener('blur', flush);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hide);
      document.removeEventListener('keydown', onKey, true);
      document.documentElement.removeEventListener('mouseleave', flush);
    };
  }, [controller]);

  const { view, selected, openStep } = state;
  useEffect(() => {
    if (view === 'file') {
      onPlace({ workflow: selected, step: openStep });
    }
    // Only when the place changes, not with each new function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, selected, openStep]);

  return [controller, state];
}
