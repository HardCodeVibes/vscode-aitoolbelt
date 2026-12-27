// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';

import { t } from '../../strings';
import { FieldLine } from '../Fields';
import { stillEmpty } from '../viewState';
import type { WorkflowController } from './workflowController';
import { shownFields, type WorkflowsState } from './workflowState';

interface Props {
  controller: WorkflowController;
  state: WorkflowsState;
  /** The name of the .env file, when the page knows it. */
  dotenvFile: string;
  onRun: (options: { upTo?: string | undefined; allowEmpty: boolean }) => void;
}

const nothing = (): void => undefined;

/** The values that a run needs, above the steps. */
export function RunFields({ controller, state, dotenvFile, onRun }: Props) {
  const fields = shownFields(state);
  const problems = fields?.problems.filter(({ step }) => step === undefined) ?? [];
  if (!fields || (fields.fields.length === 0 && problems.length === 0)) {
    return null;
  }
  const { emptyFields } = state;
  const empty =
    emptyFields?.workflow === fields.workflow ? stillEmpty({ emptyFields, fields }) : [];
  return (
    <section className="fields wf-fields" aria-label={t('Fields')}>
      {problems.length > 0 && (
        <ul
          className="wf-problems"
          aria-label={t('Problems')}
          data-wf-focus="problems"
          tabIndex={-1}
        >
          {problems.map(({ message }, index) => (
            <li key={index}>
              <i className="codicon codicon-error" aria-hidden="true" />
              <span>{message}</span>
            </li>
          ))}
        </ul>
      )}
      {empty.length > 0 && (
        <div className="note" role="alert">
          <span>{t('These fields are empty: {0}', empty.join(', '))}</span>
          <VscodeButton
            secondary
            disabled={state.running !== undefined}
            onClick={() => {
              onRun({ upTo: emptyFields?.upTo, allowEmpty: true });
            }}
          >
            {t('Run Anyway')}
          </VscodeButton>
        </div>
      )}
      <div className="field-grid">
        {fields.fields.map((field) => (
          <FieldLine
            key={[fields.workflow, field.type, field.name].join(' ')}
            field={field}
            isEmpty={empty.includes(field.name)}
            dotenvFile={dotenvFile}
            trusted={state.file?.trusted === true}
            onValue={(name, value) => {
              controller.post({ type: 'setValue', name, value });
            }}
            onChoose={(name) => {
              controller.post({ type: 'choosePath', name });
            }}
            onRun={nothing}
            onCancel={nothing}
          >
            {field.description !== undefined && (
              <p className="field-message">{field.description}</p>
            )}
            {field.sameSecret !== undefined && (
              <button
                type="button"
                className="text-button wf-use-secret"
                onClick={() => {
                  controller.post({ type: 'useSecret', name: field.name });
                }}
              >
                {t('Use Value from {0}', field.sameSecret)}
              </button>
            )}
          </FieldLine>
        ))}
      </div>
    </section>
  );
}
