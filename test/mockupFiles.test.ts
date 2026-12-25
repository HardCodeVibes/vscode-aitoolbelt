// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkMockupPath } from '../src/mockups/files';

const FOLDER = '/workspace/.aitools/mockups';
let base: string;
let env: string;
let mockups: string;

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-mockups-'));
  env = path.join(base, 'env');
  mockups = path.join(env, 'workspace', '.aitools', 'mockups');
  await fs.mkdir(path.join(mockups, 'sub'), { recursive: true });
  await fs.writeFile(path.join(mockups, 'a.html'), 'a');
  await fs.writeFile(path.join(mockups, 'sub', 'b.html'), 'b');
  await fs.writeFile(path.join(env, 'workspace', 'other.html'), 'o');
  await fs.writeFile(path.join(base, 'secret.html'), 's');
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

describe('checkMockupPath', () => {
  it('accepts files in the folder and below it', async () => {
    expect(await checkMockupPath(env, `${FOLDER}/a.html`)).toBeUndefined();
    expect(await checkMockupPath(env, `${FOLDER}/sub/b.html`)).toBeUndefined();
  });

  it('refuses missing files and folders, without the host path', async () => {
    await fs.mkdir(path.join(mockups, 'dir.html'));
    for (const name of ['none.html', 'dir.html']) {
      const error = await checkMockupPath(env, `${FOLDER}/${name}`);
      expect(error).toContain(`${FOLDER}/${name}`);
      expect(error).not.toContain(base);
    }
  });

  // Symbolic links need extra rights on Windows.
  it.skipIf(process.platform === 'win32')('refuses links out of the folder', async () => {
    await fs.symlink(path.join(base, 'secret.html'), path.join(mockups, 'out.html'));
    await fs.symlink(path.join(env, 'workspace', 'other.html'), path.join(mockups, 'else.html'));
    for (const name of ['out.html', 'else.html']) {
      const error = await checkMockupPath(env, `${FOLDER}/${name}`);
      expect(error).toContain('outside');
      expect(error).not.toContain(base);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a mockups folder that is a link out of the environment',
    async () => {
      await fs.rm(mockups, { recursive: true });
      await fs.mkdir(path.join(base, 'elsewhere'));
      await fs.writeFile(path.join(base, 'elsewhere', 'a.html'), 'x');
      await fs.symlink(path.join(base, 'elsewhere'), mockups);
      expect(await checkMockupPath(env, `${FOLDER}/a.html`)).toContain('outside');
    },
  );
});
