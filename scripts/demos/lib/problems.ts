// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

/** The fake docker and the agent write their problems into a file: VS Code does not always show them. */
export function readProblems(root: string): string {
  const file = path.join(root, 'problems.log');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

export function failureText(id: string, root: string): string {
  return `The scene "${id}" failed. See ${path.join(root, 'error.png')}\n${readProblems(root)}`;
}
