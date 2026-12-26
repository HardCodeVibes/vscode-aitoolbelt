// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import * as vscodeApi from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/boardVscode')>('./helpers/boardVscode')
  ).fakeVscode(),
);
const runCommand = vi.hoisted(() => vi.fn());
vi.mock('../src/utils/exec', () => ({ runCommand }));

import { userName } from '../src/boards/author';
import {
  MAX_DEPTH,
  MAX_FOLDERS,
  copyNextToBoard,
  findBoards,
  placeOfBoard,
  resolveBoard,
  resolveLink,
} from '../src/boards/boardFiles';
import { BoardImages } from '../src/boards/boardImages';
import { LIMITS } from '../src/boards/types';
import { host, resetHost, uriOf } from './helpers/boardVscode';

const noLinks = process.platform === 'win32';
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

let root: string;
let environment: vscode.Uri;
let aitools: string;
let board: vscode.Uri;

const uri = (...parts: string[]): vscode.Uri => uriOf(...parts) as unknown as vscode.Uri;

async function put(file: string, content: string | Uint8Array = ''): Promise<string> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

beforeEach(async () => {
  resetHost();
  // The temp folder of macOS is behind a link.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-boards-')));
  environment = uri(root, 'env');
  aitools = path.join(root, 'env', 'workspace', '.aitools');
  await put(path.join(root, 'env', 'docker-compose.yaml'));
  board = uri(await put(path.join(aitools, 'boards', 'shop.ai-board')));
  host.progress.folders = [{ uri: uriOf(root, 'env'), name: 'env' }];
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

const found = async (): Promise<string[]> =>
  (await findBoards(environment)).map(({ containerPath }) => containerPath).sort();

describe('findBoards', () => {
  beforeEach(() => fs.rm(path.join(aitools, 'boards'), { recursive: true }));

  it('finds the boards of .aitools, but not those of other places', async () => {
    await put(path.join(aitools, 'a.ai-board'));
    await put(path.join(aitools, 'x', 'b.ai-board'));
    await put(path.join(aitools, 'x', 'bridge', 'e.ai-board'));
    await put(path.join(aitools, 'x', 'other.json'));
    await put(path.join(aitools, 'bridge', 'c.ai-board'));
    await put(path.join(aitools, 'x', 'node_modules', 'c.ai-board'));
    await put(path.join(aitools, 'x', '.git', 'c.ai-board'));
    await put(path.join(root, 'env', 'workspace', 'd.ai-board'));
    if (!noLinks) {
      await fs.symlink(path.join(aitools, 'a.ai-board'), path.join(aitools, 'link.ai-board'));
      await fs.symlink(path.join(aitools, 'x'), path.join(aitools, 'linked'));
      await fs.symlink(aitools, path.join(aitools, 'circle'));
    }
    expect(await found()).toEqual([
      '/workspace/.aitools/a.ai-board',
      '/workspace/.aitools/x/b.ai-board',
      '/workspace/.aitools/x/bridge/e.ai-board',
    ]);
    const [first] = await findBoards(environment);
    expect(first?.uri.fsPath).toBe(uri(aitools, 'a.ai-board').fsPath);
  });

  it.skipIf(noLinks)('skips names that could fake lines in an answer', async () => {
    await put(path.join(aitools, 'a\nb.ai-board'));
    await put(path.join(aitools, 'x\ny', 'b.ai-board'));
    expect(await found()).toEqual([]);
  });

  it('stops at the limit of boards', async () => {
    await Promise.all(
      Array.from({ length: LIMITS.boards + 5 }, (_, n) =>
        put(path.join(aitools, 'x', String(n) + '.ai-board')),
      ),
    );
    expect(await found()).toHaveLength(LIMITS.boards);
  });

  it('does not go too deep', async () => {
    const levels = (count: number): string[] => Array.from({ length: count }, () => 'd');
    await put(path.join(aitools, ...levels(MAX_DEPTH), 'a.ai-board'));
    await put(path.join(aitools, ...levels(MAX_DEPTH + 1), 'b.ai-board'));
    expect(await found()).toHaveLength(1);
  });

  it('reads a limited number of folders, and boards/ before the others', async () => {
    host.readDirectory.mockImplementation((folder) =>
      Promise.resolve(
        folder.path.endsWith('/boards')
          ? [['z.ai-board', 1]]
          : folder.path.endsWith('/.aitools')
            ? [
                ...Array.from({ length: 5000 }, (_, n): [string, number] => ['a' + String(n), 2]),
                ['boards', 2],
              ]
            : [],
      ),
    );
    expect(await found()).toEqual(['/workspace/.aitools/boards/z.ai-board']);
    expect(host.readDirectory.mock.calls.length).toBeLessThanOrEqual(MAX_FOLDERS);
  });

  it('finds nothing without the folder', async () => {
    await fs.rm(aitools, { recursive: true });
    expect(await found()).toEqual([]);
  });

  it.skipIf(noLinks)('does not follow a link as .aitools', async () => {
    await fs.rm(aitools, { recursive: true });
    await put(path.join(root, 'else', 'a.ai-board'));
    await fs.symlink(path.join(root, 'else'), aitools);
    expect(await found()).toEqual([]);
  });
});

describe('resolveBoard', () => {
  const refused = async (containerPath: string, mayBeNew: boolean): Promise<string> => {
    const result = await resolveBoard(environment, containerPath, mayBeNew);
    expect(result.ok).toBe(false);
    const text = result.ok ? '' : result.error;
    expect(text).not.toContain(root);
    return text;
  };

  it('accepts a board, and a new one only when that is allowed', async () => {
    const known = await resolveBoard(
      environment,
      '/workspace/.aitools/boards/shop.ai-board',
      false,
    );
    expect(known.ok && known.value.fsPath).toBe(board.fsPath);
    const next = '/workspace/.aitools/new/deep/b.ai-board';
    expect(await refused(next, false)).toContain('does not exist');
    const created = await resolveBoard(environment, next, true);
    expect(created.ok && created.value.fsPath).toBe(
      uri(aitools, 'new', 'deep', 'b.ai-board').fsPath,
    );
    // The check creates nothing.
    await expect(fs.stat(path.join(aitools, 'new'))).rejects.toThrow();
  });

  it.each([
    '/workspace/.aitools/../x.ai-board',
    '/workspace/.aitools/../../etc/x.ai-board',
    '/workspace/.aitools/../../../../etc/x.ai-board',
    '/workspace/x.ai-board',
    '/workspace/.aitools-other/x.ai-board',
    '/workspace/.aitools/x.json',
    '/workspace/.aitools',
    '/etc/x.ai-board',
    'x.ai-board',
    '/workspace/.aitools/..\\..\\x.ai-board',
    '/workspace/.aitools/C:x.ai-board',
    '/workspace/.aitools/a\0.ai-board',
    '/workspace/.aitools/a\nb.ai-board',
    '/workspace/.aitools/bridge/x.ai-board',
    '/workspace/.aitools/Bridge/x.ai-board',
    '/workspace/.aitools/y/../bridge/x.ai-board',
    '/workspace/.aitools/y/node_modules/x.ai-board',
    '/workspace/.aitools/y/.git/x.ai-board',
  ])('refuses %j', async (containerPath) => {
    await put(path.join(root, 'env', 'workspace', 'x.ai-board'));
    await put(path.join(aitools, 'bridge', 'x.ai-board'));
    const text = await refused(containerPath, false);
    expect(text).not.toMatch(/[\n\0]/);
    await refused(containerPath, true);
  });

  it('refuses a folder with the name of a board, and a file as a folder', async () => {
    await fs.mkdir(path.join(aitools, 'dir.ai-board'));
    await refused('/workspace/.aitools/dir.ai-board', false);
    await refused('/workspace/.aitools/dir.ai-board', true);
    await refused('/workspace/.aitools/boards/shop.ai-board/x.ai-board', true);
  });

  it.skipIf(noLinks)('refuses every link, also in the middle and without a target', async () => {
    const outside = path.join(root, 'outside');
    await put(path.join(outside, 'x.ai-board'));
    await put(path.join(aitools, 'bridge', 'x.ai-board'));
    await fs.symlink(path.join(outside, 'x.ai-board'), path.join(aitools, 'file.ai-board'));
    await fs.symlink(path.join(outside, 'none.ai-board'), path.join(aitools, 'none.ai-board'));
    await fs.symlink(outside, path.join(aitools, 'dir'));
    await fs.symlink(path.join(aitools, 'bridge'), path.join(aitools, 'hidden'));
    for (const name of [
      'file.ai-board',
      'none.ai-board',
      'dir/x.ai-board',
      'dir/new.ai-board',
      'dir/new/deep/x.ai-board',
      'hidden/x.ai-board',
    ]) {
      await refused('/workspace/.aitools/' + name, false);
      await refused('/workspace/.aitools/' + name, true);
    }
  });

  it.skipIf(noLinks)('refuses .aitools when it is a link', async () => {
    await fs.rename(aitools, path.join(root, 'moved'));
    await fs.symlink(path.join(root, 'moved'), aitools);
    await refused('/workspace/.aitools/boards/shop.ai-board', false);
    await refused('/workspace/.aitools/boards/new.ai-board', true);
  });
});

describe('placeOfBoard', () => {
  it('gives a container path only below .aitools', async () => {
    expect(await placeOfBoard(board)).toMatchObject({
      root: { path: uri(root, 'env', 'workspace').path },
      environment: { name: 'env' },
      containerPath: '/workspace/.aitools/boards/shop.ai-board',
    });
    const other = await placeOfBoard(uri(await put(path.join(root, 'env/workspace/a.ai-board'))));
    expect(other?.environment?.name).toBe('env');
    expect(other).not.toHaveProperty('containerPath');
    const bridge = await placeOfBoard(uri(await put(path.join(aitools, 'bridge', 'a.ai-board'))));
    expect(bridge).not.toHaveProperty('containerPath');
  });

  it('finds the environment also when a folder inside of it is open', async () => {
    host.progress.folders.unshift({ uri: uriOf(aitools), name: 'inner' });
    expect((await placeOfBoard(board))?.containerPath).toBe(
      '/workspace/.aitools/boards/shop.ai-board',
    );
  });

  it.each(['outer first', 'inner first'])(
    'takes the innermost of two environments: %s',
    async (order) => {
      const inner = path.join(root, 'env', 'workspace', 'inner');
      await put(path.join(inner, 'docker-compose.yaml'));
      const file = await put(path.join(inner, 'workspace', '.aitools', 'boards', 'in.ai-board'));
      const folder = { uri: uriOf(inner), name: 'inner' };
      host.progress.folders[order === 'inner first' ? 'unshift' : 'push'](folder);
      expect(await placeOfBoard(uri(file))).toMatchObject({
        environment: { name: 'inner' },
        containerPath: '/workspace/.aitools/boards/in.ai-board',
      });
      expect((await placeOfBoard(board))?.environment?.name).toBe('env');
    },
  );

  it('uses the workspace folder outside of an environment', async () => {
    host.progress.folders.push({ uri: uriOf(root, 'plain'), name: 'plain' });
    const place = await placeOfBoard(uri(await put(path.join(root, 'plain', 'x', 'a.ai-board'))));
    expect(place?.root.path).toBe(uri(root, 'plain').path);
    expect(place).not.toHaveProperty('environment');
    expect(await placeOfBoard(uri(root, 'nowhere', 'a.ai-board'))).toBeUndefined();
  });
});

describe('resolveLink', () => {
  it('accepts files in the workspace folder', async () => {
    const file = await put(path.join(root, 'env', 'workspace', 'src', 'my file.ts'));
    for (const href of ['../../src/my%20file.ts', '../../src/my%20file.ts#L1']) {
      const link = await resolveLink(board, href);
      expect(link.ok && link.value.fsPath).toBe(uri(file).fsPath);
    }
  });

  it('refuses everything else', async () => {
    await put(path.join(root, 'secret.txt'));
    await put(path.join(root, 'env', 'workspace', 'a.txt'));
    await fs.mkdir(path.join(aitools, 'boards', 'dir'));
    for (const href of [
      '../../../docker-compose.yaml',
      '%2e%2e%2f%2e%2e%2f%2e%2e%2fdocker-compose.yaml',
      '..%5c..%5c..%5cdocker-compose.yaml',
      '../../../../secret.txt',
      '/etc/passwd',
      'C:\\x',
      '../../a.txt%00',
      'https://a.b/',
      'none.txt',
      'dir',
      '..',
    ]) {
      const link = await resolveLink(board, href);
      expect(link.ok, href).toBe(false);
      expect(link.ok ? '' : link.error).not.toContain(root);
    }
  });

  it('says the same for a file outside that exists and one that does not', async () => {
    const [there, missing] = await Promise.all([
      resolveLink(board, '../../../docker-compose.yaml'),
      resolveLink(board, '../../../none.yaml'),
    ]);
    expect(there).toEqual(missing);
  });

  it.skipIf(noLinks)('refuses a link on the disk that leads outside', async () => {
    await put(path.join(root, 'outside', 'x.txt'));
    await fs.symlink(path.join(root, 'outside', 'x.txt'), path.join(aitools, 'boards', 'x.txt'));
    await fs.symlink(path.join(root, 'outside'), path.join(aitools, 'boards', 'out'));
    expect((await resolveLink(board, 'x.txt')).ok).toBe(false);
    expect((await resolveLink(board, 'out/x.txt')).ok).toBe(false);
  });

  it('refuses all files when the board is in no folder of the window', async () => {
    host.progress.folders = [];
    await put(path.join(aitools, 'boards', 'a.txt'));
    expect((await resolveLink(board, 'a.txt')).ok).toBe(false);
  });
});

describe('BoardImages', () => {
  const readImage = async (from: vscode.Uri, src: string): Promise<string | undefined> =>
    (await new BoardImages().read(from, src)).data;
  const image = async (name: string, content: string | Uint8Array): Promise<string | undefined> => {
    await put(path.join(aitools, 'boards', name), content);
    return readImage(board, name);
  };
  const sized = (size: number): Uint8Array => {
    const bytes = new Uint8Array(size);
    bytes.set(PNG);
    return bytes;
  };

  it('takes the type from the first bytes', async () => {
    expect(await image('a.txt', PNG)).toBe(
      'data:image/png;base64,' + Buffer.from(PNG).toString('base64'),
    );
    expect(await image('b.png', Uint8Array.from([0xff, 0xd8, 0xff, 0]))).toMatch(
      /^data:image\/jpeg;/,
    );
    expect(await image('c.png', 'GIF89a..')).toMatch(/^data:image\/gif;/);
    expect(await image('d.png', 'RIFF1234WEBPVP8 ')).toMatch(/^data:image\/webp;/);
  });

  it('shows no other files', async () => {
    expect(await image('a.png', '<svg xmlns="http://www.w3.org/2000/svg"/>')).toBeUndefined();
    expect(await image('e.png', 'RIFF1234WAVEfmt ')).toBeUndefined();
    expect(await image('f.png', '')).toBeUndefined();
    const big = new Uint8Array(LIMITS.imageBytes + 1);
    big.set(PNG);
    expect(await image('big.png', big)).toBeUndefined();
    expect(await readImage(board, 'none.png')).toBeUndefined();
    await put(path.join(root, 'env', 'a.png'), PNG);
    expect(await readImage(board, '../../../a.png')).toBeUndefined();
    expect(await readImage(board, 'https://a.b/c.png')).toBeUndefined();
  });

  it('reads a file once, no matter how many addresses it has', async () => {
    await image('a.png', PNG);
    const read = vi.spyOn(vscodeApi.workspace.fs, 'readFile');
    const images = new BoardImages();
    const addresses = [
      ...['a.png', './a.png', 'a.png?1', 'a.png#x', '%61.png', '../boards/a.png'],
      ...Array.from({ length: 1000 }, (_, i) => `a.png?${i + 2}`),
    ];
    const answers = await Promise.all(addresses.map((src) => images.read(board, src)));
    expect(read).toHaveBeenCalledTimes(1);
    expect(answers.filter(({ data }) => data !== undefined)).toHaveLength(1);
    expect(new Set(answers.map(({ file }) => file))).toEqual(new Set([1]));
  });

  it('reads one after the other, at most 50 files', async () => {
    const names = Array.from({ length: LIMITS.images + 5 }, (_, i) => `n${i}.png`);
    await Promise.all(names.map((name) => put(path.join(aitools, 'boards', name), PNG)));
    const { fs: api } = vscodeApi.workspace;
    const normal = api.readFile.bind(api);
    let running = 0;
    let most = 0;
    const read = vi.spyOn(api, 'readFile').mockImplementation(async (file) => {
      most = Math.max(most, ++running);
      const bytes = await normal(file);
      running--;
      return bytes;
    });
    const images = new BoardImages();
    const answers = await Promise.all(names.map((name) => images.read(board, name)));
    expect(answers.filter(({ data }) => data !== undefined)).toHaveLength(50);
    expect(answers.slice(50)).toEqual([{}, {}, {}, {}, {}]);
    expect(read).toHaveBeenCalledTimes(50);
    expect(most).toBe(1);
    // A file that the view has already is no new one.
    expect(await images.read(board, 'n0.png?again')).toEqual({ file: 1 });
  });

  it('sends at most 25 MB together', async () => {
    const images = new BoardImages();
    const size = 4 * 1024 * 1024;
    const isShown: boolean[] = [];
    for (let i = 0; i < 7; i++) {
      await put(path.join(aitools, 'boards', `b${i}.png`), sized(size));
      isShown.push((await images.read(board, `b${i}.png`)).data !== undefined);
    }
    expect(isShown).toEqual([true, true, true, true, true, true, false]);
    await put(path.join(aitools, 'boards', 'small.png'), PNG);
    expect((await images.read(board, 'small.png')).data).toBeDefined();
  });

  it('reads a file that is no image again only when it is another one', async () => {
    await image('no.png', 'text');
    const read = vi.spyOn(vscodeApi.workspace.fs, 'readFile');
    const images = new BoardImages();
    for (const src of ['no.png', './no.png', 'no.png?1']) {
      expect(await images.read(board, src)).toEqual({});
    }
    expect(read).toHaveBeenCalledTimes(1);
    await put(path.join(aitools, 'boards', 'no.png'), PNG);
    expect((await images.read(board, 'no.png')).data).toBeDefined();
  });
});

describe('copyNextToBoard', () => {
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
  const content = (name: string): Promise<string> =>
    fs.readFile(path.join(aitools, 'boards', 'shop.files', name), 'utf8');

  it('never replaces a file', async () => {
    expect(await copyNextToBoard(board, 'a.png', bytes('1'))).toBe('shop.files/a.png');
    expect(await copyNextToBoard(board, 'a.png', bytes('2'))).toBe('shop.files/a-2.png');
    expect(await content('a.png')).toBe('1');
    expect(await content('a-2.png')).toBe('2');
  });

  it('keeps all files of copies at the same time, and no temporary ones', async () => {
    const names = ['a.png', 'a.png', 'A.png', 'a.png'];
    const links = await Promise.all(names.map((name) => copyNextToBoard(board, name, bytes(name))));
    expect(new Set(links.map((link) => link.toLowerCase())).size).toBe(4);
    expect(await fs.readdir(path.join(aitools, 'boards', 'shop.files'))).toHaveLength(4);
  });

  it('cleans the name', async () => {
    expect(await copyNextToBoard(board, '../../my (1).png', bytes('1'))).toBe(
      'shop.files/my%20%281%29.png',
    );
    expect(await content('my (1).png')).toBe('1');
  });

  it('copies nothing when the board is in no folder of the window', async () => {
    host.progress.folders = [];
    await expect(copyNextToBoard(board, 'a.png', bytes('1'))).rejects.toThrow(
      'The file could not be copied next to the board.',
    );
    expect(await fs.readdir(path.join(aitools, 'boards'))).toEqual(['shop.ai-board']);
  });

  it('writes nothing in an untrusted window', async () => {
    host.progress.trusted = false;
    await expect(copyNextToBoard(board, 'a.png', bytes('1'))).rejects.toThrow();
    expect(host.writeFile).not.toHaveBeenCalled();
  });

  it.skipIf(noLinks)('does not write through a link', async () => {
    const outside = path.join(root, 'outside');
    await fs.mkdir(outside);
    const files = path.join(aitools, 'boards', 'shop.files');
    await fs.symlink(outside, files);
    const error = await copyNextToBoard(board, 'a.png', bytes('1')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(root);
    await fs.rm(files);
    // Also when the folder of the board is a link that leads outside.
    await fs.symlink(outside, path.join(aitools, 'out'));
    await put(path.join(outside, 'b.ai-board'));
    await expect(
      copyNextToBoard(uri(aitools, 'out', 'b.ai-board'), 'a.png', bytes('1')),
    ).rejects.toThrow();
    expect(await fs.readdir(outside)).toEqual(['b.ai-board']);
  });
});

describe('userName', () => {
  const git = (stdout: string, exitCode?: number): void => {
    runCommand.mockResolvedValue({
      exitCode,
      stdout,
      stderr: '',
      notFound: exitCode === undefined,
    });
  };

  beforeEach(() => {
    runCommand.mockReset();
    vi.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), username: 'sam' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is the name of Git', async () => {
    git('Sam Miller\n', 0);
    expect(await userName('/folder')).toBe('Sam Miller');
    expect(runCommand).toHaveBeenCalledOnce();
    const [program, args, options] = runCommand.mock.calls[0] as [string, string[], object];
    expect([program, args]).toEqual(['git', ['config', 'user.name']]);
    expect(options).toMatchObject({ cwd: '/folder', timeoutMs: 3000 });
  });

  it('is one short line without hidden characters', async () => {
    git('Sam\u{202e}\u{200b} \n Miller\0\n', 0);
    expect(await userName(undefined)).toBe('Sam Miller');
    git('😀'.repeat(80), 0);
    const name = await userName(undefined);
    expect(name).toBe('😀'.repeat(50));
  });

  it('is the login name when Git is missing, fails or has no name', async () => {
    git('');
    expect(await userName(undefined)).toBe('sam');
    git('x', 1);
    expect(await userName(undefined)).toBe('sam');
    git(' \u{200d}\n', 0);
    expect(await userName(undefined)).toBe('sam');
  });

  it('is "User" when nothing else is there', async () => {
    git('', 1);
    vi.spyOn(os, 'userInfo').mockImplementation(() => {
      throw new Error('no entry');
    });
    expect(await userName(undefined)).toBe('User');
  });
});
