// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import type { FieldView } from '../../prompts/protocol';
import { formatSize } from '../archive/format';
import { PathInput } from '../prompt/FieldRow';
import { useTypedValue } from '../shared/useTypedValue';
import { t } from '../strings';
import type { MessageOf, ViewState } from './viewState';

export interface FieldActions {
  onValue: (name: string, value: string) => void;
  onChoose: (name: string) => void;
  onRun: (name: string) => void;
  onCancel: (name: string) => void;
  onApprove: () => void;
  onSendAnyway: () => void;
}

interface Props extends FieldActions {
  state: MessageOf<'fields'>;
  /** The .env file of the chosen environment. */
  dotenvFile: string;
  trusted: boolean;
  isSending: boolean;
  /** The last send stopped because of empty fields. */
  stopped: ViewState['emptyFields'];
  /** The ones of them that still have no value. */
  empty: string[];
}

export function Fields(props: Props) {
  const { state, trusted, isSending, stopped, empty, onApprove, onSendAnyway } = props;
  const region = useRef<HTMLElement>(null);
  const firstEmpty = useRef<string>(undefined);

  useEffect(() => {
    firstEmpty.current = empty[0];
  });
  // Once for each send that stopped, not each time a field changes.
  useEffect(() => {
    if (stopped && firstEmpty.current !== undefined) {
      const row = [...(region.current?.querySelectorAll<HTMLElement>('[data-field]') ?? [])].find(
        (item) => item.dataset['field'] === firstEmpty.current,
      );
      row?.querySelector<HTMLElement>('input, textarea, vscode-button, button')?.focus();
    }
  }, [stopped]);

  if (state.fields.length === 0) {
    return null;
  }
  const hasScripts = state.fields.some(({ type }) => type === 'script');
  return (
    <section ref={region} className="fields" aria-label={t('Fields')}>
      {empty.length > 0 && (
        <div className="note" role="alert">
          <span>{t('These fields are empty: {0}', empty.join(', '))}</span>
          {stopped?.canSend === true && (
            <VscodeButton secondary disabled={!trusted || isSending} onClick={onSendAnyway}>
              {t('Send Anyway')}
            </VscodeButton>
          )}
        </div>
      )}
      {hasScripts && trusted && !state.scriptsApproved && (
        <div className="note">
          <span>{t('This file has scripts. They run only after you allow it.')}</span>
          <VscodeButton secondary onClick={onApprove}>
            {t('Always Run Scripts in This File')}
          </VscodeButton>
        </div>
      )}
      <div className="field-grid">
        {state.fields.map((field) => (
          <FieldLine
            key={field.type + ' ' + field.name}
            {...props}
            field={field}
            isEmpty={empty.includes(field.name)}
          />
        ))}
      </div>
    </section>
  );
}

interface LineProps extends Pick<
  Props,
  'dotenvFile' | 'trusted' | 'onValue' | 'onChoose' | 'onRun' | 'onCancel'
> {
  field: FieldView;
  isEmpty: boolean;
  /** Below the field. */
  children?: ReactNode;
}

export function FieldLine(props: LineProps) {
  const { field, isEmpty, children } = props;
  const id = useId();
  const isInput = ['text', 'multiline', 'secret'].includes(field.type);
  const hasMessage = field.message !== undefined && field.message !== '';
  const isStateOnly = field.type === 'env' || field.type === 'dotenv';
  return (
    <div className={isEmpty ? 'field-line is-empty' : 'field-line'} data-field={field.name}>
      {isInput ? (
        <label className="field-label" htmlFor={id} title={field.name}>
          {field.name}
        </label>
      ) : (
        <span className="field-label" title={field.name}>
          {field.name}
        </span>
      )}
      <div className="field-control">
        <Control {...props} id={id} />
        {hasMessage && !isStateOnly && (
          <p className={field.status === 'error' ? 'field-message error' : 'field-message'}>
            {field.message}
          </p>
        )}
        {field.usedDefault === true && (
          <p className="field-message">{t('Used the default value.')}</p>
        )}
        {children}
      </div>
    </div>
  );
}

function Control(props: LineProps & { id: string }): ReactNode {
  const { field, dotenvFile, trusted, onValue, onChoose, onRun, onCancel } = props;
  switch (field.type) {
    case 'text':
    case 'multiline':
      return <TypedField {...props} />;
    case 'secret':
      return <SecretField {...props} />;
    case 'dotenv':
      return <StateField field={field} text={t('from {0}', dotenvFile)} />;
    case 'env':
      return (
        <StateField field={field} text={t('This value comes from the environment of VS Code.')} />
      );
    default:
      return (
        <div role="group" aria-label={field.name}>
          <PathInput {...{ field, trusted, onValue, onChoose, onRun, onCancel }} />
          {field.size !== undefined && <p className="field-message">{formatSize(field.size)}</p>}
        </div>
      );
  }
}

/** The value is never shown and cannot be changed here. */
function StateField({ field, text }: { field: FieldView; text: string }) {
  const isOk = field.status === 'ok';
  const reason = field.message === undefined || field.message === '' ? t('Not set') : field.message;
  return (
    <div
      role="group"
      aria-label={field.name}
      className={isOk ? 'field-state' : 'field-state error'}
    >
      {isOk ? text : reason}
    </div>
  );
}

function TypedField({ id, field, isEmpty, onValue }: LineProps & { id: string }) {
  const { text, change, onFocus, onBlur } = useTypedValue(field.value, (value) => {
    onValue(field.name, value);
  });
  const common = {
    id,
    value: text,
    spellCheck: false,
    'aria-invalid': isEmpty || undefined,
    onFocus,
    onBlur,
  };
  return field.type === 'multiline' ? (
    <textarea
      {...common}
      rows={3}
      onChange={(event) => {
        change(event.target.value);
      }}
    />
  ) : (
    <input
      {...common}
      type="text"
      autoComplete="off"
      onChange={(event) => {
        change(event.target.value);
      }}
    />
  );
}

/** Keys that go to another tab, with Ctrl, Cmd or Alt. On a Mac also Cmd+Shift+[ and Cmd+Shift+]. */
const TAB_KEYS = /^(?:Page(?:Up|Down)|Tab|Arrow(?:Left|Right)|[\dw[\]{}])$/i;

/**
 * The typed text is only on the page until the user leaves the field. It can go out before, because VS Code
 * can remove the page at any time. Then it stays in the input, so the user can go on typing.
 */
function SecretField({ id, field, isEmpty, onValue }: LineProps & { id: string }) {
  const input = useRef<HTMLInputElement>(null);
  /** The text that went out before the user left the field. */
  const early = useRef('');
  /** The stored value can be only a part, so nothing says "Saved". */
  const [isEarly, setIsEarly] = useState(false);
  const isStored = field.status === 'ok';
  const send = (): void => {
    const value = input.current?.value ?? '';
    if (value !== '' && value !== early.current) {
      early.current = value;
      onValue(field.name, value);
    }
  };
  const saveEarly = (): void => {
    send();
    if (early.current !== '') {
      setIsEarly(true);
    }
  };
  const save = (): void => {
    send();
    early.current = '';
    setIsEarly(false);
    if (input.current) {
      input.current.value = '';
    }
  };
  const onLeave = useEffectEvent(saveEarly);
  const onFocus = useEffectEvent((target: EventTarget | null) => {
    if (target !== input.current) {
      save();
    }
  });
  // A click on another tab removes the page before it loses the focus, and then nothing goes out any more.
  // So the text goes out when the mouse leaves the page.
  useEffect(() => {
    const leave = (): void => {
      onLeave();
    };
    const hide = (): void => {
      if (document.visibilityState === 'hidden') {
        onLeave();
      }
    };
    const focus = (event: FocusEvent): void => {
      onFocus(event.target);
    };
    document.addEventListener('focusin', focus);
    document.documentElement.addEventListener('mouseleave', leave);
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('focusin', focus);
      document.documentElement.removeEventListener('mouseleave', leave);
      document.removeEventListener('visibilitychange', hide);
    };
  }, []);
  return (
    <div className="secret-row">
      <input
        ref={input}
        id={id}
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        placeholder={isStored && !isEarly ? t('Saved') : t('Not set')}
        title={t('VS Code keeps this value in its secret storage.')}
        aria-invalid={isEmpty || undefined}
        onInput={(event) => {
          // The user does not want the early value.
          if (event.currentTarget.value === '' && early.current !== '') {
            early.current = '';
            onValue(field.name, '');
          }
        }}
        // It can be only the window that loses the focus. The user left when another element gets it.
        onBlur={saveEarly}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            save();
          } else if ((event.ctrlKey || event.metaKey || event.altKey) && TAB_KEYS.test(event.key)) {
            // The page is removed before it loses the focus.
            saveEarly();
          }
        }}
      />
      {isStored && (
        <button
          type="button"
          className="icon-button"
          title={t('Delete the saved value of {0}', field.name)}
          aria-label={t('Delete the saved value of {0}', field.name)}
          // The input keeps the focus, so its text is not saved right before the delete.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            early.current = '';
            setIsEarly(false);
            onValue(field.name, '');
            if (input.current) {
              input.current.value = '';
              input.current.focus();
            }
          }}
        >
          <i className="codicon codicon-trash" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
