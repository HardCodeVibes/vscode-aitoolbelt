// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useId, useState, type SubmitEvent } from 'react';

import type { RemoteClient } from './client';
import { signIn } from './signInFlow';
import { t } from './strings';

export function SignIn(props: { client: RemoteClient; problem?: string; onDone: () => void }) {
  const { client, onDone } = props;
  const [problem, setProblem] = useState(props.problem ?? '');
  const [isBusy, setIsBusy] = useState(false);
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const { seconds, wait } = useWait();
  const userId = useId();
  const passwordId = useId();

  const submit = async (): Promise<void> => {
    setIsBusy(true);
    setProblem('');
    const result = await signIn(client, { user: user.trim(), password });
    if (!result) {
      onDone();
      return; // The button stays busy until the list is there.
    }
    setProblem(result.problem);
    if (result.waitSeconds !== undefined) {
      wait(result.waitSeconds);
    }
    setIsBusy(false);
  };

  return (
    <main className="sign-in">
      <h1>{t('Remote Control')}</h1>
      <p className="dim">
        {t(
          'Sign in with the user name of your computer and the password that you set for the remote control.',
        )}
      </p>
      <form
        onSubmit={(event: SubmitEvent) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label htmlFor={userId}>{t('User Name')}</label>
        <input
          id={userId}
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          value={user}
          onChange={(event) => {
            setUser(event.target.value);
          }}
        />
        <label htmlFor={passwordId}>{t('Password')}</label>
        <input
          id={passwordId}
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
          }}
        />
        <p className="problem" role="alert">
          {problem}
        </p>
        <button className="button is-main" disabled={isBusy || seconds > 0}>
          {seconds > 0 ? t('Wait {0} s', seconds) : t('Sign In')}
        </button>
      </form>
    </main>
  );
}

/** Counts by the clock, because timers stop while the phone sleeps. */
function useWait(): { seconds: number; wait: (seconds: number) => void } {
  const [until, setUntil] = useState(0);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (until === 0) {
      return undefined;
    }
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setSeconds(left);
      if (left === 0) {
        setUntil(0);
      }
    }, 500);
    return () => {
      clearInterval(timer);
    };
  }, [until]);
  const wait = (time: number): void => {
    setSeconds(time);
    setUntil(Date.now() + time * 1000);
  };
  return { seconds, wait };
}
