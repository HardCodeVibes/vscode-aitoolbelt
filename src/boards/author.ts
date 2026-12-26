// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import os from 'node:os';

import { runCommand } from '../utils/exec';
import { cutName } from './format';

const GIT_TIMEOUT_MS = 3000;

/** One line without hidden characters, because the name is written into boards. */
function cleanName(name: string): string {
  const line = name
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    // Two joiners stay: some languages and emojis need them.
    .replace(/(?![\u{200c}\u{200d}])\p{Cf}/gu, '')
    .replace(/ +/g, ' ')
    .trim();
  const clean = cutName(line).trim();
  return /[^\s\u{200c}\u{200d}]/u.test(clean) ? clean : '';
}

function loginName(): string {
  try {
    return cleanName(os.userInfo().username);
  } catch {
    // The system has no entry for this user.
    return '';
  }
}

/**
 * The name of the user for the cards: from Git, else the login name. Never the e-mail address.
 * "folder" is where Git runs. It must not be a folder that a container can write to: Windows also
 * looks there for "git.exe".
 */
export async function userName(folder: string | undefined): Promise<string> {
  const { exitCode, stdout } = await runCommand('git', ['config', 'user.name'], {
    ...(folder === undefined ? {} : { cwd: folder }),
    timeoutMs: GIT_TIMEOUT_MS,
  });
  return (exitCode === 0 ? cleanName(stdout) : '') || loginName() || 'User';
}
