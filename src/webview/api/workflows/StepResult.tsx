// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useMemo, useState } from 'react';

import type { SaveChoice } from '../../../api/responseView';
import type { StepRunView } from '../../../workflows/protocol';
import { CodeEditor } from '../../shared/CodeEditor';
import { t } from '../../strings';
import { MenuButton } from '../MenuButton';
import { BodyNote, FormatSwitch, ResponseActions, responseText } from '../ResponsePane';
import { resultPaths } from './resultPaths';

interface Props {
  step: StepRunView;
  isScript: boolean;
  isStored: boolean;
  isRaw: boolean;
  onRaw: (isRaw: boolean) => void;
  /** Undefined: the step is not in the file. */
  onLine: ((line: number) => void) | undefined;
  onOpen: () => void;
  onSave: (choice: SaveChoice) => void;
  onCopied: (text: string) => void;
}

/** All data of one step of a run. */
export function StepResult(props: Props) {
  const { step, isScript, onLine } = props;
  const { error, debug, log, requests = [], request, result, status } = step;
  return (
    <div className="wf-result">
      {error && (
        <div className="wf-error" role="alert">
          <p className="text">{error.message}</p>
          {error.line !== undefined &&
            (onLine ? (
              <button
                type="button"
                className="text-button wf-inline wf-link"
                onClick={() => {
                  onLine(error.line ?? 1);
                }}
              >
                {t('Line {0}', error.line)}
              </button>
            ) : (
              <p>{t('Line {0}', error.line)}</p>
            ))}
        </div>
      )}
      {status !== undefined && <Answer {...props} />}
      {result !== undefined && (
        <>
          <div className="wf-result-head">
            <h3>{t('Result')}</h3>
            <span className="grow" />
            <UseResult {...props} />
          </div>
          <div className="wf-editor">
            <CodeEditor
              text={JSON.stringify(result, null, 2)}
              language="json"
              readOnly
              label={t('Result')}
            />
          </div>
        </>
      )}
      {request !== undefined && <SentRequest text={request} />}
      {requests.length > 0 && (
        <>
          <h3>{t('Requests')}</h3>
          <ul className="wf-requests">
            {requests.map((item, index) => (
              <li key={index}>
                <span className={item.error === undefined ? 'status' : 'status is-error'}>
                  {item.status ?? (item.error === undefined ? '' : t('Failed'))}
                </span>{' '}
                <code>{item.method}</code> <code className="wf-url">{item.url}</code>{' '}
                <span className="dim wf-time">{t('{0} ms', Math.round(item.durationMs))}</span>
                {item.error !== undefined && <p className="field-message error">{item.error}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      {(isScript || debug.length > 0) && (
        <>
          <h3>{t('Debug Data')}</h3>
          {debug.length === 0 ? (
            <p className="empty-state">{t('This step saved no debug data.')}</p>
          ) : (
            <dl className="wf-debug">
              {debug.map(({ name, value }, index) => (
                <div key={index}>
                  <dt>{name}</dt>
                  <dd>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</dd>
                </div>
              ))}
            </dl>
          )}
        </>
      )}
      {log.length > 0 && (
        <>
          <h3>{t('Log')}</h3>
          <pre className="wf-pre">{log.join('\n')}</pre>
        </>
      )}
    </div>
  );
}

/** The same view as in the client. */
function Answer(props: Props) {
  const { step, isStored, isRaw, onRaw, onOpen, onSave } = props;
  const { head = '', body } = step;
  const entry = { head, ...(body === undefined ? {} : { body }) };
  const hasText = body?.kind === 'json' || body?.kind === 'text';
  return (
    <>
      <div className="wf-result-head">
        <h3>{t('Response')}</h3>
        <span className="grow" />
        {hasText && <FormatSwitch isRaw={isRaw} onRaw={onRaw} />}
        {isStored && (
          <ResponseActions bodyEnding={step.bodyEnding} onOpen={onOpen} onSave={onSave} />
        )}
        <UseResult {...props} />
      </div>
      <BodyNote {...entry} />
      <div className="wf-editor">
        <CodeEditor
          key={[isRaw, body === undefined].join()}
          text={responseText(entry, isRaw)}
          language="http-response"
          readOnly
          label={t('Response')}
        />
      </div>
    </>
  );
}

function SentRequest({ text }: { text: string }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="text-button wf-sent"
        aria-expanded={isOpen}
        onClick={() => {
          setIsOpen(!isOpen);
        }}
      >
        <i
          className={'codicon codicon-chevron-' + (isOpen ? 'down' : 'right')}
          aria-hidden="true"
        />
        {t('Sent Request')}
      </button>
      {isOpen && (
        <div className="wf-editor">
          <CodeEditor text={text} language="http-request" readOnly label={t('Sent Request')} />
        </div>
      )}
    </>
  );
}

/** Copies a placeholder for a later request. */
function UseResult({ step, onCopied }: Props) {
  const paths = useMemo(() => resultPaths(step), [step]);
  if (paths.length === 0) {
    return null;
  }
  return (
    <MenuButton
      label={t('Use This Result')}
      icon="copy"
      groups={[
        {
          items: paths.map((path) => {
            const text = '$' + '{' + path + '}';
            return {
              key: path,
              label: text,
              onChoose: () => {
                void navigator.clipboard.writeText(text).then(() => {
                  onCopied(text);
                });
              },
            };
          }),
        },
      ]}
    />
  );
}
