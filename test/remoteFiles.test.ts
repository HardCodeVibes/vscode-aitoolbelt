// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/remoteVscode')>('./helpers/remoteVscode')
  ).fakeVscode(),
);

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});

import { LIMITS } from '../src/boards/types';
import { findFiles, listFolder, openLink, openRemoteFile, readPicture } from '../src/remote/files';
import { globToRegExp, isBridgePath } from '../src/remote/paths';
import { tabText, windowView } from '../src/remote/tabs';
import { host, uriOf } from './helpers/boardVscode';
import { FakeUri } from './helpers/fakeUri';
import {
  addCustomTab,
  addTextTab,
  addUntitled,
  allTabs,
  openWithLanguage,
  remote,
  resetRemote,
} from './helpers/remoteVscode';
import { settings } from './helpers/tabsVscode';

const NOT_FOUND = { ok: false, error: 'not-found' };
const UMLAUT_FILE = 'Übung #1/50% neu.ts';

let dir: string;
let shop: string;

beforeEach(async () => {
  resetRemote();
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt remote ')));
  shop = path.join(dir, 'shop');
  await fs.mkdir(shop);
  host.progress.folders = [{ uri: FakeUri.file(shop), name: 'shop' }];
  // Like VS Code: the tab is there a moment after the call.
  host.progress.executeCommand.mockImplementation((_command, uri) => {
    setTimeout(() => addTextTab(uri as FakeUri), 5);
    return Promise.resolve();
  });
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function write(...names: string[]): Promise<void> {
  for (const name of names) {
    await fs.mkdir(path.dirname(path.join(shop, name)), { recursive: true });
    await fs.writeFile(path.join(shop, name), `text of ${name}`);
  }
}

async function namesIn(folderPath: string): Promise<string[]> {
  const result = await listFolder(0, folderPath);
  return result.ok ? result.value.entries.map(({ name }) => name) : [result.error];
}

/** Windows allows links to files only for admins, but junctions for all. */
const link = (target: string, name: string): Promise<void> =>
  fs.symlink(target, path.join(shop, name), 'junction');

describe('listFolder', () => {
  it('gives folders first, then names, and marks open files', async () => {
    await write('b.ts', 'A.ts', 'file10.ts', 'file2.ts', 'src/x.ts', 'Docs/y.md');
    addTextTab(uriOf(shop, 'b.ts'));
    expect(await listFolder(0, '')).toEqual({
      ok: true,
      value: {
        entries: [
          { name: 'Docs', isFolder: true, isOpen: false },
          { name: 'src', isFolder: true, isOpen: false },
          { name: 'A.ts', isFolder: false, isOpen: false },
          { name: 'b.ts', isFolder: false, isOpen: true },
          { name: 'file2.ts', isFolder: false, isOpen: false },
          { name: 'file10.ts', isFolder: false, isOpen: false },
        ],
      },
    });
  });

  it('leaves out files.exclude, also when asked for directly', async () => {
    await write('.git/config', 'src/.git/config', 'out/a.js', 'src/a.js', 'src/a.ts');
    settings.set('files.exclude', {
      '**/.git': true,
      out: true,
      'src/a.ts': false,
      '**/*.js': { when: '$(basename).ts' },
    });
    expect(await namesIn('')).toEqual(['src']);
    expect(await namesIn('src')).toEqual(['a.js', 'a.ts']);
    expect(await listFolder(0, '.git')).toEqual(NOT_FOUND);
    expect(await listFolder(0, 'out')).toEqual(NOT_FOUND);
    expect(await openRemoteFile(0, 'src/.git/config')).toEqual(NOT_FOUND);
  });

  it('never shows .aitools/bridge, also not over a link', async () => {
    await write('workspace/.aitools/bridge/window-1.json', 'workspace/.aitools/boards/a.txt');
    await link(path.join(shop, 'workspace', '.aitools', 'bridge'), 'short');
    expect(await namesIn('')).toEqual(['workspace']);
    expect(await namesIn('workspace/.aitools')).toEqual(['boards']);
    expect(await listFolder(0, 'workspace/.aitools/bridge')).toEqual(NOT_FOUND);
    expect(await listFolder(0, 'short')).toEqual(NOT_FOUND);
    expect(await openRemoteFile(0, 'workspace/.aitools/bridge/window-1.json')).toEqual(NOT_FOUND);
    expect(await findFiles('window')).toEqual([]);
  });

  it('refuses paths that lead out of the folder', async () => {
    await fs.mkdir(path.join(dir, 'secret'));
    await fs.writeFile(path.join(dir, 'secret', 'x.ts'), '');
    await write('src/x.ts');
    await link(path.join(dir, 'secret'), 'out');
    await link(path.join(shop, 'src'), 'inside');
    for (const wrong of ['..', '../secret', 'src/../../secret', path.join(dir, 'secret'), 'out']) {
      expect(await listFolder(0, wrong)).toEqual(NOT_FOUND);
    }
    for (const wrong of ['../secret/x.ts', path.join(dir, 'secret', 'x.ts'), 'out/x.ts', 'a\0']) {
      expect(await openRemoteFile(0, wrong)).toEqual(NOT_FOUND);
    }
    expect(host.progress.executeCommand).not.toHaveBeenCalled();
    expect(await namesIn('')).toEqual(['inside', 'src']);
    expect(await namesIn('inside')).toEqual(['x.ts']);
    expect(await openRemoteFile(0, 'inside/x.ts')).toMatchObject({ ok: true });
  });

  it('refuses unknown folders and files', async () => {
    await write('a.ts');
    for (const folder of [1, -1, 0.5, Number.NaN]) {
      expect(await listFolder(folder, '')).toEqual(NOT_FOUND);
    }
    expect(await listFolder(0, 'missing')).toEqual(NOT_FOUND);
    expect(await listFolder(0, 'a.ts')).toEqual(NOT_FOUND);
  });
});

describe('long paths', () => {
  it('refuses more than 4096 characters before it looks at the disk', async () => {
    const longest = 'a/'.repeat(2047) + 'aa';
    vi.mocked(fs.realpath).mockClear();
    expect(await listFolder(0, longest + 'a')).toEqual(NOT_FOUND);
    expect(await openRemoteFile(0, longest + 'a')).toEqual(NOT_FOUND);
    expect(fs.realpath).not.toHaveBeenCalled();
    expect(await listFolder(0, longest)).toEqual(NOT_FOUND);
    expect(fs.realpath).toHaveBeenCalled();
  });
});

describe('openRemoteFile', () => {
  const lastOptions = (): unknown => host.progress.executeCommand.mock.lastCall?.[2];

  it('opens a real tab without the focus', async () => {
    await write('a.ts');
    const result = await openRemoteFile(0, 'a.ts');
    expect(result).toEqual({
      ok: true,
      value: { tabId: windowView('w', 0).groups[0]?.[0]?.id },
    });
    expect(host.progress.executeCommand).toHaveBeenCalledExactlyOnceWith(
      'vscode.open',
      expect.objectContaining({ path: uriOf(shop, 'a.ts').path }),
      { viewColumn: -1, preserveFocus: true, preview: false },
    );
  });

  it('opens beside a terminal', async () => {
    const { TabInputTerminal } = await vi.importMock<typeof import('vscode')>('vscode');
    host.progress.activeInput = new TabInputTerminal();
    await write('a.ts');
    await openRemoteFile(0, 'a.ts');
    expect(lastOptions()).toMatchObject({ viewColumn: -2 });
  });

  it('only shows a file that is open already, also an image', async () => {
    await write('a.ts', 'b.png');
    addTextTab(uriOf(shop, 'a.ts'));
    addCustomTab(uriOf(shop, 'b.png'), 'imagePreview.previewEditor');
    const ids = windowView('w', 0).groups[0]?.map(({ id }) => id);
    expect(await openRemoteFile(0, 'a.ts')).toEqual({ ok: true, value: { tabId: ids?.[0] } });
    expect(await openRemoteFile(0, 'b.png')).toEqual({ ok: true, value: { tabId: ids?.[1] } });
    expect(host.progress.executeCommand).not.toHaveBeenCalled();
    expect(allTabs()).toHaveLength(2);
  });

  it('does not open a folder', async () => {
    await write('src/a.ts');
    expect(await openRemoteFile(0, 'src')).toEqual(NOT_FOUND);
    expect(await openRemoteFile(0, '')).toEqual(NOT_FOUND);
  });

  it('works with spaces, umlauts, # and % in names', async () => {
    await write(UMLAUT_FILE);
    expect(await namesIn('')).toEqual(['Übung #1']);
    expect(await namesIn('Übung #1')).toEqual(['50% neu.ts']);
    expect(await findFiles('50% NEU')).toEqual([{ folder: 0, path: UMLAUT_FILE }]);
    const opened = await openRemoteFile(0, UMLAUT_FILE);
    const id = opened.ok ? opened.value.tabId : '';
    expect(await tabText(id)).toMatchObject({
      value: { fileName: '50% neu.ts', text: `text of ${UMLAUT_FILE}` },
    });
    await openWithLanguage(uriOf(shop, UMLAUT_FILE), 'typescript');
    expect(await tabText(id)).toMatchObject({ value: { language: 'typescript' } });
  });
});

describe('pictures and links of a file', () => {
  const PNG = Buffer.from('\x89PNG\r\n\x1a\nmore bytes', 'latin1');
  const picture = { ok: true, value: { type: 'image/png', data: PNG.toString('base64') } };
  let plan: string;

  const save = async (name: string, content: Uint8Array | string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(shop, name)), { recursive: true });
    await fs.writeFile(path.join(shop, name), content);
  };
  const idOf = (index: number): string => windowView('w', 0).groups[0]?.[index]?.id ?? '';
  const expectNothing = async (tabId: string, src: string): Promise<void> => {
    expect(await readPicture(tabId, src), src).toEqual(NOT_FOUND);
    expect(await openLink(tabId, src), src).toEqual(NOT_FOUND);
  };

  beforeEach(async () => {
    await write('docs/plan.md');
    addTextTab(uriOf(shop, 'docs/plan.md'));
    plan = idOf(0);
  });

  it('reads a picture relative to the file', async () => {
    await save('images/a.png', PNG);
    await save('docs/pic.png', PNG);
    expect(await readPicture(plan, '../images/a.png')).toEqual(picture);
    expect(await readPicture(plan, 'pic.png')).toEqual(picture);
    expect(await readPicture(plan, './pic.png?raw=true')).toEqual(picture);
  });

  it('knows names with spaces and umlauts', async () => {
    await save('docs/Bild Ü.png', PNG);
    expect(await readPicture(plan, 'Bild%20%C3%9C.png')).toEqual(picture);
    expect(await readPicture(plan, 'Bild Ü.png')).toEqual(picture);
  });

  it('believes the bytes, not the name', async () => {
    await save('docs/fake.png', 'text');
    await save('docs/a.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(await readPicture(plan, 'fake.png')).toEqual(NOT_FOUND);
    expect(await readPicture(plan, 'a.svg')).toEqual(NOT_FOUND);
    expect(await readPicture(plan, 'missing.png')).toEqual(NOT_FOUND);
    expect(await readPicture(plan, '..')).toEqual(NOT_FOUND);
  });

  it('refuses pictures above the limit without reading them', async () => {
    const large = Buffer.alloc(LIMITS.imageBytes + 1);
    PNG.copy(large);
    await save('docs/large.png', large);
    await save('docs/largest.png', large.subarray(0, LIMITS.imageBytes));
    const beforeRead = vi.fn(() => Promise.resolve());
    host.beforeRead = beforeRead;
    expect(await readPicture(plan, 'large.png')).toEqual(NOT_FOUND);
    expect(beforeRead).not.toHaveBeenCalled();
    expect(await readPicture(plan, 'largest.png')).toMatchObject({ ok: true });
  });

  it('refuses links that lead out', async () => {
    await fs.mkdir(path.join(dir, 'secret'));
    await fs.writeFile(path.join(dir, 'secret', 'x.png'), PNG);
    await fs.writeFile(path.join(dir, 'secret.png'), PNG);
    await link(path.join(dir, 'secret'), 'docs/out');
    for (const src of [
      '../../secret.png',
      '..%2F..%2Fsecret.png',
      '/etc/x.png',
      'C:/x.png',
      'https://a.b/x.png',
      'javascript:alert(1)',
      'out/x.png',
      '#part',
      '',
    ]) {
      await expectNothing(plan, src);
    }
    expect(host.progress.executeCommand).not.toHaveBeenCalled();
  });

  it('follows files.exclude and hides .aitools/bridge', async () => {
    await save('hidden/a.png', PNG);
    await save('.aitools/bridge/a.png', PNG);
    settings.set('files.exclude', { hidden: true });
    await expectNothing(plan, '../hidden/a.png');
    await expectNothing(plan, '../.aitools/bridge/a.png');
  });

  it('gives nothing for tabs without a folder', async () => {
    await fs.writeFile(path.join(dir, 'outside.md'), '');
    await fs.writeFile(path.join(dir, 'a.png'), PNG);
    addTextTab(uriOf(dir, 'outside.md'));
    addUntitled('Untitled-1', '');
    await expectNothing(idOf(1), 'a.png');
    await expectNothing(idOf(2), 'a.png');
    const gone = { ok: false, error: 'gone' };
    expect(await readPicture('unknown', 'a.png')).toEqual(gone);
    expect(await openLink('unknown', 'a.png')).toEqual(gone);
  });

  it('opens the file of a link', async () => {
    await write('docs/other.md');
    const opened = await openLink(plan, 'other.md#part');
    expect(opened).toEqual({ ok: true, value: { tabId: idOf(1) } });
    expect(host.progress.executeCommand).toHaveBeenCalledOnce();
    expect(await openLink(plan, './other.md')).toEqual(opened);
    expect(host.progress.executeCommand).toHaveBeenCalledOnce();
    expect(await openLink(plan, '../docs')).toEqual(NOT_FOUND);
  });
});

describe('findFiles', () => {
  it('escapes glob characters and ignores the letter case', async () => {
    await write('app/[id].ts', 'app/i.ts', 'app/{a,b}.ts', 'app/a.ts');
    expect(await findFiles('[ID].ts')).toEqual([{ folder: 0, path: 'app/[id].ts' }]);
    expect(remote.findFiles.mock.lastCall?.[0]).toBe('**/*[[][iI][dD][]].[tT][sS]*');
    expect(await findFiles('{a,b}')).toEqual([{ folder: 0, path: 'app/{a,b}.ts' }]);
    expect(await findFiles('*')).toEqual([]);
  });

  it('finds umlauts in both letter cases and in both forms of Unicode', async () => {
    await write('Übung.ts', 'u\u0308ber.ts', 'uhr.ts');
    expect((await findFiles('üb')).map((found) => found.path.normalize('NFC'))).toEqual([
      'über.ts',
      'Übung.ts',
    ]);
  });

  it('searches only the name, or the path when the query has a slash', async () => {
    await write('cart/a.ts', 'src/cart.ts', 'src/b.ts');
    expect(await findFiles('cart')).toEqual([{ folder: 0, path: 'src/cart.ts' }]);
    expect(await findFiles('cart/a')).toEqual([{ folder: 0, path: 'cart/a.ts' }]);
  });

  it('gives at most 100, and nothing for an empty or very long query', async () => {
    await write(...Array.from({ length: 120 }, (_item, index) => `f${index}.ts`));
    expect(await findFiles('f')).toHaveLength(100);
    remote.findFiles.mockClear();
    expect(await findFiles('  ')).toEqual([]);
    expect(await findFiles('f'.repeat(5000))).toEqual([]);
    expect(remote.findFiles).not.toHaveBeenCalled();
  });

  it('leaves out files.exclude and links out, and follows search.exclude like VS Code', async () => {
    await write('a.ts', 'out/a.ts');
    await fs.writeFile(path.join(dir, 'a.ts'), '');
    await link(dir, 'up');
    settings.set('files.exclude', { out: true });
    settings.set('search.exclude', { '**/node_modules': true, '**/tmp': true, '**/x': false });
    remote.findFiles.mockResolvedValue(
      ['a.ts', 'out/a.ts', 'up/a.ts'].map((name) => FakeUri.joinPath(FakeUri.file(shop), name)),
    );
    expect(await findFiles('a.ts')).toEqual([{ folder: 0, path: 'a.ts' }]);
    expect(remote.findFiles.mock.lastCall?.[1]).toBe('{**/node_modules,**/tmp}');
  });

  it('gives the number of the folder', async () => {
    await fs.mkdir(path.join(dir, 'web'));
    await fs.writeFile(path.join(dir, 'web', 'a.ts'), '');
    await write('a.ts');
    host.progress.folders.push({ uri: FakeUri.file(path.join(dir, 'web')), name: 'web' });
    expect(await findFiles('a.ts')).toEqual([
      { folder: 0, path: 'a.ts' },
      { folder: 1, path: 'a.ts' },
    ]);
  });
});

describe('globToRegExp', () => {
  it.each([
    ['**/.git', ['.git', 'a/b/.git'], ['a.git', '.git/config']],
    ['out', ['out'], ['src/out', 'outer']],
    ['**/*.js', ['a.js', 'x/a.js'], ['a.jsx', 'ajs']],
    ['*.js', ['a.js'], ['x/a.js']],
    ['dist/**', ['dist', 'dist/a', 'dist/a/b'], ['dista']],
    ['a/**/b', ['a/b', 'a/x/b', 'a/x/y/b'], ['a/xb', 'ab']],
    ['**', ['a', 'a/b'], []],
    ['a?.ts', ['ab.ts'], ['a.ts', 'a/.ts']],
    ['**/*.{js,{map,d.ts}}', ['a.js', 'x/a.map', 'a.d.ts'], ['a.ts']],
    ['{**/tmp,out}', ['tmp', 'a/tmp', 'out'], ['a/out']],
    ['[a-c][!0-9].ts', ['bx.ts'], ['b1.ts', 'dx.ts', 'a/.ts']],
    ['[[]id[]].ts', ['[id].ts'], ['i.ts']],
    ['a+(b).$x', ['a+(b).$x'], ['aab.$x']],
    ['{a', ['{a'], ['a']],
    ['[a', ['[a'], ['a']],
  ])('%s', (pattern, matches, others) => {
    const regExp = globToRegExp(pattern);
    expect(matches.filter((item) => regExp?.test(item) !== true)).toEqual([]);
    expect(others.filter((item) => regExp?.test(item) !== false)).toEqual([]);
  });

  it('gives nothing for a pattern that is not valid', () => {
    expect(globToRegExp('[z-a]')).toBeUndefined();
  });
});

describe('isBridgePath', () => {
  it('knows the folder on all systems', () => {
    expect(isBridgePath('/x/.aitools/bridge')).toBe(true);
    expect(isBridgePath('c:\\x\\.AITools\\Bridge\\mcp.js')).toBe(true);
    expect(isBridgePath('/x/.aitools/boards/bridge')).toBe(false);
    expect(isBridgePath('/x/bridge')).toBe(false);
  });
});
