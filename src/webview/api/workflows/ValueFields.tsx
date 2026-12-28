// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { ReactNode } from 'react';

import type { WorkflowsToWebview } from '../../../workflows/protocol';
import { t } from '../../strings';
import { FieldLine } from '../Fields';

type WorkflowField = Extract<WorkflowsToWebview, { type: 'fields' }>['fields'][number];

interface Props {
  fields: readonly WorkflowField[];
  /** The names of the fields with a mark, because they need a value. */
  empty: readonly string[];
  dotenvFile: string;
  trusted: boolean;
  onValue: (name: string, value: string) => void;
  onChoose: (name: string) => void;
  onUseSecret: (name: string) => void;
  /** More below a field. */
  noteOf?: (name: string) => ReactNode;
}

// Only scripts of the API client have these buttons.
const nothing = (): void => undefined;

/** The inputs for the values of a run. Also on the page of a run that an agent asks for. */
export function ValueFields(props: Props) {
  const { fields, empty, dotenvFile, trusted, onValue, onChoose, onUseSecret, noteOf } = props;
  return (
    <div className="field-grid">
      {fields.map((field) => (
        <FieldLine
          key={field.type + ' ' + field.name}
          {...{ field, dotenvFile, trusted, onValue, onChoose }}
          isEmpty={empty.includes(field.name)}
          onRun={nothing}
          onCancel={nothing}
        >
          {noteOf?.(field.name)}
          {field.description !== undefined && <p className="field-message">{field.description}</p>}
          {field.sameSecret !== undefined && (
            <button
              type="button"
              className="text-button wf-use-secret"
              onClick={() => {
                onUseSecret(field.name);
              }}
            >
              {t('Use Value from {0}', field.sameSecret)}
            </button>
          )}
        </FieldLine>
      ))}
    </div>
  );
}
