// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { SignedOutError, type RemoteClient } from './client';
import { problemText } from './problems';
import { t } from './strings';

export interface SignInProblem {
  problem: string;
  waitSeconds?: number;
}

/** Signs in and checks that the browser sends the new cookie. Gives nothing when all is good. */
export async function signIn(
  client: RemoteClient,
  body: Parameters<RemoteClient['signIn']>[0],
): Promise<SignInProblem | undefined> {
  try {
    const result = await client.signIn(body);
    if (result === 'wrong') {
      return {
        problem:
          'code' in body
            ? t('This code was used or is too old. Scan a new one, or sign in with your password.')
            : t('The user name or the password is wrong.'),
      };
    }
    if (result !== 'ok') {
      return { problem: t('Too many wrong passwords. Wait a moment.'), ...result };
    }
  } catch (error) {
    return { problem: problemText(error) };
  }
  try {
    await client.state();
  } catch (error) {
    if (error instanceof SignedOutError) {
      return {
        problem: t(
          'Your browser did not keep the sign-in. Allow cookies for this page, then try it again.',
        ),
      };
    }
    // The page connects again by itself.
  }
  return undefined;
}
