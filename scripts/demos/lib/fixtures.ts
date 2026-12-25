// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { cp } from 'node:fs/promises';
import * as path from 'node:path';

/** Copies a folder of scripts/demos/fixtures into the work folder. */
export async function copyFixture(name: string, target: string): Promise<void> {
  await cp(path.join(process.cwd(), 'scripts', 'demos', 'fixtures', name), target, {
    recursive: true,
  });
}
