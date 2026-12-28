// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/boardVscode')>('./helpers/boardVscode')
  ).fakeVscode(),
);

import { findAgentFiles, resolveAgentFile } from '../src/environment/agentFiles';
import { WORKFLOW_FILES } from '../src/workflows/agent/workflowFiles';
import { WORKFLOWS_EXTENSION } from '../src/workflows/workflowService';
import { resetHost, uriOf } from './helpers/boardVscode';

const noLinks = process.platform === 'win32';
const ROOT = '/workspace/.aitools/';

let root: string;
let environment: vscode.Uri;
let workspace: string;
let aitools: string;

async function put(...parts: string[]): Promise<void> {
  const file = path.join(...parts);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '');
}

beforeEach(async () => {
  resetHost();
  // The temp folder of macOS is behind a link.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-agent-files-')));
  environment = uriOf(root, 'env') as unknown as vscode.Uri;
  workspace = path.join(root, 'env', 'workspace');
  aitools = path.join(workspace, '.aitools');
  await put(aitools, 'api', 'shop.http-workflows');
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

it('uses the ending of the workflow files', () => {
  expect(WORKFLOW_FILES).toEqual({
    extension: WORKFLOWS_EXTENSION,
    firstFolder: 'api',
    maxFiles: 200,
    noun: 'Workflows',
  });
});

describe('findAgentFiles', () => {
  const found = async (maxFiles = WORKFLOW_FILES.maxFiles): Promise<string[]> =>
    (await findAgentFiles(environment, { ...WORKFLOW_FILES, maxFiles })).map(
      ({ containerPath }) => containerPath,
    );

  it('finds only files of its kind, and skips the folders that are not for agents', async () => {
    await put(aitools, 'a.HTTP-Workflows');
    await put(aitools, 'x', 'b.http-workflows');
    await put(aitools, 'x', 'c.ai-board');
    await put(aitools, 'bridge', 'd.http-workflows');
    await put(aitools, 'x', 'node_modules', 'd.http-workflows');
    await put(aitools, 'x', '.git', 'd.http-workflows');
    await put(workspace, 'd.http-workflows');
    if (!noLinks) {
      await fs.symlink(
        path.join(aitools, 'x', 'b.http-workflows'),
        path.join(aitools, 'link.http-workflows'),
      );
      await fs.symlink(path.join(aitools, 'x'), path.join(aitools, 'linked'));
    }
    expect((await found()).sort()).toEqual([
      ROOT + 'a.HTTP-Workflows',
      ROOT + 'api/shop.http-workflows',
      ROOT + 'x/b.http-workflows',
    ]);
  });

  it('gives the address of the file', async () => {
    const [file] = await findAgentFiles(environment, WORKFLOW_FILES);
    expect(file?.uri.fsPath).toBe(uriOf(aitools, 'api', 'shop.http-workflows').fsPath);
  });

  it('stops at the limit, and reads the first folder before the others', async () => {
    for (const name of ['1', '2', '3']) {
      await put(aitools, 'a', name + '.http-workflows');
    }
    expect(await found(3)).toEqual([
      ROOT + 'api/shop.http-workflows',
      ROOT + 'a/1.http-workflows',
      ROOT + 'a/2.http-workflows',
    ]);
  });

  it('can read only the first folder', async () => {
    await put(aitools, 'a.http-workflows');
    await put(aitools, 'b', 'b.http-workflows');
    await put(aitools, 'api', 'deep', 'c.http-workflows');
    const files = await findAgentFiles(environment, { ...WORKFLOW_FILES, onlyFirstFolder: true });
    expect(files.map(({ containerPath }) => containerPath)).toEqual([
      ROOT + 'api/shop.http-workflows',
      ROOT + 'api/deep/c.http-workflows',
    ]);
  });
});

describe('resolveAgentFile', () => {
  const refused = async (containerPath: string): Promise<string> => {
    let text = '';
    for (const mayBeNew of [false, true]) {
      const result = await resolveAgentFile(environment, containerPath, WORKFLOW_FILES, mayBeNew);
      expect(result.ok, containerPath).toBe(false);
      text = result.ok ? '' : result.error;
      expect(text).not.toContain(root);
    }
    return text;
  };

  it('accepts a file, and a new one only when that is allowed', async () => {
    const known = await resolveAgentFile(
      environment,
      ROOT + 'api/shop.http-workflows',
      WORKFLOW_FILES,
      false,
    );
    expect(known.ok && known.value.fsPath).toBe(
      uriOf(aitools, 'api', 'shop.http-workflows').fsPath,
    );
    const next = ROOT + 'new/b.http-workflows';
    expect(await resolveAgentFile(environment, next, WORKFLOW_FILES, false)).toEqual({
      ok: false,
      error: next + ' does not exist.',
    });
    const created = await resolveAgentFile(environment, next, WORKFLOW_FILES, true);
    expect(created.ok && created.value.fsPath).toBe(
      uriOf(aitools, 'new', 'b.http-workflows').fsPath,
    );
  });

  it('refuses other places and other endings', async () => {
    await put(workspace, 'shop.http-workflows');
    await put(aitools, 'shop.ai-board');
    expect(await refused('/workspace/shop.http-workflows')).toBe(
      '"/workspace/shop.http-workflows" is not a .http-workflows file below /workspace/.aitools.',
    );
    await refused(ROOT + 'shop.ai-board');
    await refused(ROOT + '../shop.http-workflows');
    await refused(ROOT + '../../../etc/shop.http-workflows');
    expect(await refused(ROOT + 'bridge/shop.http-workflows')).toBe(
      '"/workspace/.aitools/bridge/shop.http-workflows" is in a folder that never holds workflows.',
    );
  });

  it.skipIf(noLinks)('refuses a link, also in the middle of the path', async () => {
    await put(root, 'outside', 'x.http-workflows');
    await fs.symlink(path.join(root, 'outside'), path.join(aitools, 'dir'));
    await fs.symlink(
      path.join(root, 'outside', 'x.http-workflows'),
      path.join(aitools, 'file.http-workflows'),
    );
    await refused(ROOT + 'dir/x.http-workflows');
    expect(await refused(ROOT + 'file.http-workflows')).toBe(
      ROOT + 'file.http-workflows is a symbolic link or is behind one. Workflows cannot use links.',
    );
  });
});
