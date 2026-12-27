// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { t } from '../../strings';
import { MenuButton } from '../MenuButton';
import { lockedReason, type WorkflowsState } from './workflowState';

export interface AddActions {
  onLoad: () => void;
  /** Undefined: a new workflow. */
  onAdd: (workflow: string | undefined) => void;
  onShow: () => void;
}

interface Props extends AddActions {
  state: WorkflowsState;
  disabled: boolean;
}

/** Adds the request of the client as the last step of a workflow. */
export function AddToWorkflow({ state, disabled, onLoad, onAdd, onShow }: Props) {
  const isLocked = state.view === 'broken' || lockedReason(state) !== undefined;
  const workflows = state.file?.workflows ?? [];
  return (
    <MenuButton
      label={t('Add to Workflow')}
      icon="add"
      disabled={disabled}
      onOpen={onLoad}
      groups={
        isLocked
          ? // The view says why nothing can be added.
            [{ items: [{ key: 'show', label: t('Show Workflows'), onChoose: onShow }] }]
          : [
              ...(workflows.length === 0
                ? []
                : [
                    {
                      items: workflows.map(({ id, title }) => ({
                        key: 'id ' + id,
                        label: title,
                        onChoose: () => {
                          onAdd(id);
                        },
                      })),
                    },
                  ]),
              {
                items: [
                  {
                    key: 'new',
                    label: t('New Workflow...'),
                    onChoose: () => {
                      onAdd(undefined);
                    },
                  },
                ],
              },
            ]
      }
    />
  );
}
