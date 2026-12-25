// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeTextfield } from '@vscode-elements/react-elements';
import { useEffect, useRef, useState, type ComponentRef } from 'react';

import { MAX_PASSWORD_LENGTH } from '../../archives/protocol';
import { t } from '../strings';

/** The password is only in this field, and only until it is sent. */
export function PasswordForm(props: {
  wrong: boolean;
  /** New for each question of the extension. */
  attempt: number;
  onPassword: (value: string) => void;
}) {
  const { attempt } = props;
  const [value, setValue] = useState('');
  const field = useRef<ComponentRef<typeof VscodeTextfield>>(null);

  useEffect(() => {
    const element = field.current;
    // The web component draws its input a moment later.
    void Promise.resolve(element?.updateComplete).then(() => {
      if (document.hasFocus()) {
        element?.focus();
      }
    });
  }, [attempt]);

  const submit = (): void => {
    if (value !== '') {
      setValue('');
      // The Open button gets disabled now and would lose the focus.
      field.current?.focus();
      props.onPassword(value);
    }
  };

  return (
    <div className="state">
      <span className="codicon codicon-lock state-icon" aria-hidden="true" />
      {props.wrong ? (
        // A new element for each attempt, so that screen readers read it again.
        <p key={attempt} role="alert">
          {t('Wrong password. Try again.')}
        </p>
      ) : (
        <p>{t('This archive needs a password.')}</p>
      )}
      <div className="password">
        <VscodeTextfield
          ref={field}
          type="password"
          autocomplete="off"
          label={t('Password')}
          placeholder={t('Password')}
          maxLength={MAX_PASSWORD_LENGTH}
          value={value}
          onInput={(event) => {
            setValue((event.target as HTMLInputElement).value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              submit();
            }
          }}
        />
        <VscodeButton disabled={value === ''} onClick={submit}>
          {t('Open')}
        </VscodeButton>
      </div>
    </div>
  );
}
