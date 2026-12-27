// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import type { RefObject } from 'react';

import { COPY_FORMATS, COPY_GROUPS, type CopyFormat } from '../../api/copyAs/formats';
import { CodeEditor, type CodeEditorHandle } from '../shared/CodeEditor';
import { t } from '../strings';
import { type FieldActions, Fields } from './Fields';
import { MenuButton, type MenuItem } from './MenuButton';
import { AddToWorkflow, type AddActions } from './workflows/AddToWorkflow';
import type { WorkflowsState } from './workflows/workflowState';
import { dotenvFileOf, type MessageOf, stillEmpty, type ViewState } from './viewState';

/** Names of languages and programs: they are the same in all languages. */
const FORMAT_NAMES: Record<CopyFormat, string> = {
  curl: 'cURL (Bash)',
  curlPowerShell: 'cURL (PowerShell)',
  powershell: 'PowerShell',
  wget: 'wget',
  fetch: 'JavaScript (fetch)',
  xhr: 'JavaScript (XHR)',
  nodeHttp: 'JavaScript (node:http)',
  csharp: 'C# (HttpClient)',
  dart: 'Dart/Flutter (http)',
  go: 'Go (net/http)',
  java: 'Java (HttpClient)',
  kotlin: 'Kotlin (OkHttp)',
  php: 'PHP (cURL)',
  python: 'Python (requests)',
  ruby: 'Ruby (Net::HTTP)',
  swift: 'Swift (URLSession)',
};

const GROUP_NAMES = {
  shell: 'Shell',
  javascript: 'JavaScript',
  other: 'Other Languages',
} as const;

interface Props {
  state: ViewState;
  api: MessageOf<'api'>;
  startText: string;
  editor: RefObject<CodeEditorHandle | null>;
  fieldActions: FieldActions;
  workflows: WorkflowsState;
  addActions: AddActions;
  onChange: (text: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onCopy: (format: CopyFormat) => void;
  onOpenList: () => void;
}

export function RequestPane(props: Props) {
  const { state, api, startText, editor, fieldActions } = props;
  const { onChange, onSend, onCancel, onCopy, onOpenList } = props;
  const { isSending, isTooLong, fields } = state;
  const tooLong = t('The text is too long. The limit is 1,000,000 characters.');
  const blocked = !api.trusted
    ? t('Trust this folder to send requests.')
    : isTooLong
      ? tooLong
      : undefined;

  const itemOf = (format: CopyFormat): MenuItem => ({
    key: format,
    label: FORMAT_NAMES[format],
    onChoose: () => {
      onCopy(format);
    },
  });
  const last = COPY_FORMATS.find((format) => format === api.copyFormat);

  return (
    <section className="pane request" aria-label={t('Request')}>
      <div className="bar">
        <h2>{t('Request')}</h2>
        <span className="grow" />
        <AddToWorkflow {...props.addActions} state={props.workflows} disabled={isTooLong} />
        <MenuButton
          label={t('Copy As')}
          icon="copy"
          disabled={isTooLong}
          groups={[
            ...(last === undefined ? [] : [{ items: [itemOf(last)] }]),
            ...COPY_GROUPS.map(({ id, formats }) => ({
              label: t(GROUP_NAMES[id]),
              items: formats.map(itemOf),
            })),
          ]}
        />
        <VscodeButton
          className="send"
          secondary={isSending}
          disabled={!isSending && blocked !== undefined}
          title={isSending ? '' : (blocked ?? t('Ctrl+Enter or Cmd+Enter'))}
          onClick={(event) => {
            if (!isSending) {
              onSend();
            } else if (event.detail < 2) {
              // A double-click on Send must not cancel.
              onCancel();
            }
          }}
        >
          <i
            className={'codicon codicon-' + (isSending ? 'debug-stop' : 'play')}
            aria-hidden="true"
          />
          {isSending ? t('Cancel') : t('Send')}
        </VscodeButton>
      </div>
      <div className="editor-area">
        <CodeEditor
          ref={editor}
          text={startText}
          language="http-request"
          label={t('Request')}
          problems={fields.problems}
          onChange={onChange}
          onSubmit={onSend}
          onOpenList={onOpenList}
        />
      </div>
      {isTooLong && (
        <p className="note is-error" role="alert">
          {tooLong}
        </p>
      )}
      {fields.problems.length > 0 && (
        <ul className="problems" aria-label={t('Problems')}>
          {fields.problems.map(({ line, message }, index) => (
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
      <Fields
        {...fieldActions}
        state={fields}
        dotenvFile={dotenvFileOf(api)}
        trusted={api.trusted}
        isSending={isSending}
        stopped={state.emptyFields}
        empty={stillEmpty(state)}
      />
    </section>
  );
}
