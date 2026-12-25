// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { collectSources } from '../src/archives/addSources';
import { CanceledError } from '../src/archives/engine/client';
import { tempDir } from './helpers/sevenZip';

describe('collectSources', () => {
  it('finds everything below a folder, but no symbolic links', async () => {
    const dir = await tempDir();
    const src = path.join(dir, 'src');
    for (const name of ['empty', 'links', 'lib']) {
      await mkdir(path.join(src, name), { recursive: true });
    }
    await writeFile(path.join(src, 'lib', 'a'), 'a');
    await symlink(dir, path.join(src, 'links', 'up'));
    await writeFile(path.join(dir, 'b'), 'b');
    await symlink('b', path.join(dir, 'c'));
    const picked = ['src', 'b', 'c'].map((name) => path.join(dir, name));
    expect(await collectSources(picked, 'x/y')).toEqual({
      files: [
        { path: 'x/y/src/lib/a', source: path.join(src, 'lib', 'a') },
        { path: 'x/y/b', source: path.join(dir, 'b') },
      ],
      emptyFolders: ['x/y/src/empty', 'x/y/src/links'],
      skipped: [path.join(src, 'links', 'up'), path.join(dir, 'c')],
      picked: ['x/y/src', 'x/y/b'],
    });
    expect((await collectSources([src], '')).picked).toEqual(['src']);
  });

  it('can be canceled', async () => {
    const found = collectSources([await tempDir()], '', AbortSignal.abort());
    await expect(found).rejects.toBeInstanceOf(CanceledError);
  });
});
