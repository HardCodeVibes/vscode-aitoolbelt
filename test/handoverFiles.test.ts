// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/progressVscode')>('./helpers/progressVscode')
  ).fakeVscode(),
);

import type { HandoverFile } from '../src/handovers/types';
import { ensureHandoversFolder, writeHandover } from '../src/handovers/handoverFiles';
import { uriOf } from './helpers/progressVscode';

let root: string;
let environment: vscode.Uri;
const file: HandoverFile = {
  formatVersion: 1,
  title: 'My work',
  result: 'done',
  openedAt: new Date(2026, 11, 25, 17, 0).toISOString(),
  closedAt: new Date(2026, 11, 25, 17, 58).toISOString(),
  summary: 'S',
  openPoints: [],
  nextSteps: [],
  decisions: [],
  files: [],
  checks: [],
  tasks: [{ id: '1', title: 'One', status: 'done' }],
};

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-handover-'));
  environment = uriOf(root, 'env') as unknown as vscode.Uri;
  await fs.mkdir(path.join(root, 'env', 'workspace'), { recursive: true });
  await fs.mkdir(path.join(root, 'outside'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const folder = (): string => path.join(root, 'env', 'workspace', '.aitools', 'handovers');

describe('writeHandover', () => {
  it('never overwrites a file and leaves no other files', async () => {
    const first = await writeHandover(environment, file);
    const second = await writeHandover(environment, { ...file, summary: 'Other' });
    expect(first.containerPath).toBe(
      '/workspace/.aitools/handovers/2026-12-25-1758-my-work.ai-handover',
    );
    expect(second.containerPath).toBe(
      '/workspace/.aitools/handovers/2026-12-25-1758-my-work-2.ai-handover',
    );
    expect((await fs.readdir(folder())).sort()).toEqual([
      '2026-12-25-1758-my-work-2.ai-handover',
      '2026-12-25-1758-my-work.ai-handover',
    ]);
    expect(await fs.readFile(first.uri.fsPath, 'utf8')).toBe(JSON.stringify(file, null, 2) + '\n');
  });
});

describe('ensureHandoversFolder', () => {
  it('creates the folder without a .gitignore and keeps an existing one', async () => {
    await ensureHandoversFolder(environment);
    expect(await fs.readdir(folder())).toEqual([]);
    await fs.writeFile(path.join(folder(), 'a'), 'x');
    await ensureHandoversFolder(environment);
    expect(await fs.readdir(folder())).toEqual(['a']);
  });

  it.each([
    ['workspace', ['workspace']],
    ['.aitools', ['workspace', '.aitools']],
    ['handovers', ['workspace', '.aitools', 'handovers']],
  ])('refuses a symbolic link at %s', async (_name, parts) => {
    const link = path.join(root, 'env', ...parts);
    await fs.rm(link, { recursive: true, force: true });
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(path.join(root, 'outside'), link, 'junction');
    await expect(writeHandover(environment, file)).rejects.toThrow('symbolic link');
    expect(await fs.readdir(path.join(root, 'outside'))).toEqual([]);
  });
});
