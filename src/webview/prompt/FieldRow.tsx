// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeTextarea, VscodeTextfield } from '@vscode-elements/react-elements';
import { useEffect, useRef, useState } from 'react';

import type { FieldView } from '../../prompts/protocol';
import { t } from '../strings';

/** Time to wait after the last key before the value goes to the extension. */
export const INPUT_DEBOUNCE_MS = 300;
/** A running script shows "Cancel" only after this time (short scripts end on their own). */
export const CANCEL_DELAY_MS = 2000;

interface Props {
  field: FieldView;
  trusted: boolean;
  onValue: (name: string, value: string) => void;
  onChoose: (name: string) => void;
  onRun: (name: string) => void;
  onCancel: (name: string) => void;
}

const STATUS_ICONS: Record<FieldView['status'], string> = {
  ok: 'check',
  empty: 'circle-outline',
  error: 'error',
  running: 'loading codicon-modifier-spin',
  needsApproval: 'shield',
};

export function FieldRow(props: Props) {
  const { field } = props;
  const isTyped = field.type === 'text' || field.type === 'multiline';
  return (
    <div className={`field field-${field.status}`}>
      <div className="field-head">
        <span className="field-name">{field.name}</span>
        <span className="field-type">{field.type}</span>
        <span
          className={`codicon codicon-${STATUS_ICONS[field.status]} status-icon`}
          aria-hidden="true"
        />
      </div>
      {field.type === 'env' ? (
        // Read-only: the value comes from the environment of VS Code, not from the form.
        <p className="readonly-value" aria-label={field.name}>
          {field.value}
        </p>
      ) : isTyped ? (
        <TypedInput {...props} />
      ) : (
        <PathInput {...props} />
      )}
      {field.message !== undefined && field.message !== '' && (
        <p className={field.status === 'error' ? 'field-message error' : 'field-message'}>
          {field.message}
        </p>
      )}
      {field.usedDefault === true && (
        <p className="field-message">{t('Used the default value.')}</p>
      )}
    </div>
  );
}

function TypedInput(props: Props) {
  const { field, onValue } = props;
  const [text, setText] = useState(field.value);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // The user's typing wins: take the incoming value only when the field is not in use
  // or when it matches what the user typed.
  useEffect(() => {
    if (!focused.current || field.value === text) {
      setText(field.value);
    }
    // "text" is left out on purpose: only a new value from the extension may change the text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field.value]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  const change = (value: string): void => {
    setText(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      onValue(field.name, value);
    }, INPUT_DEBOUNCE_MS);
  };
  const flush = (): void => {
    focused.current = false;
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
      onValue(field.name, text);
    }
  };
  const common = {
    value: text,
    'aria-label': field.name,
    onFocus: () => {
      focused.current = true;
    },
    onBlur: flush,
  };

  return field.type === 'multiline' ? (
    <VscodeTextarea
      {...common}
      rows={4}
      resize="vertical"
      onInput={(event) => {
        change((event.target as HTMLTextAreaElement).value);
      }}
    />
  ) : (
    <VscodeTextfield
      {...common}
      onInput={(event) => {
        change((event.target as HTMLInputElement).value);
      }}
    />
  );
}

function PathInput(props: Props) {
  const { field, trusted, onChoose, onRun, onCancel } = props;
  const isScript = field.type === 'script';
  const running = field.status === 'running';
  const hasValue = field.value !== '';
  const [showCancel, setShowCancel] = useState(false);

  useEffect(() => {
    if (!running) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setShowCancel(true);
    }, CANCEL_DELAY_MS);
    return () => {
      clearTimeout(timer);
      // The next run waits the full time again.
      setShowCancel(false);
    };
  }, [running]);

  return (
    <>
      <div className="path-row">
        <span className={field.path ? 'path-value' : 'path-value empty'} title={field.path ?? ''}>
          {field.path ?? t('No file chosen.')}
        </span>
        {field.fixed && (
          <span
            className="codicon codicon-lock fixed-icon"
            title={t('Fixed in the template')}
            aria-label={t('Fixed in the template')}
          />
        )}
        {!field.fixed && (
          <VscodeButton
            secondary
            onClick={() => {
              onChoose(field.name);
            }}
          >
            {field.path ? t('Choose Again...') : t('Choose...')}
          </VscodeButton>
        )}
        {isScript && !running && (
          <VscodeButton
            secondary
            disabled={!trusted || !field.path}
            onClick={() => {
              onRun(field.name);
            }}
          >
            {field.status === 'ok' || field.status === 'error' ? t('Run Again') : t('Run')}
          </VscodeButton>
        )}
        {isScript && running && showCancel && (
          <VscodeButton
            secondary
            onClick={() => {
              onCancel(field.name);
            }}
          >
            {t('Cancel')}
          </VscodeButton>
        )}
      </div>
      {running && <p className="field-message">{t('Running...')}</p>}
      {isScript && field.status === 'ok' && hasValue && (
        <pre className="script-result">{field.value}</pre>
      )}
      {isScript && field.durationMs !== undefined && (
        <p className="field-message">{t('{0} ms', field.durationMs)}</p>
      )}
      {field.type === 'path' && hasValue && field.value !== field.path && (
        <p className="field-message path-resolved">{field.value}</p>
      )}
    </>
  );
}
