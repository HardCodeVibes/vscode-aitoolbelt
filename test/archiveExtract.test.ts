// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';
import process from 'node:process';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { addJob, packJob } from '../src/archives/commands';
import { CanceledError, type Engine } from '../src/archives/engine/client';
import { type ExtractRequest, extractContent, extractEntries } from '../src/archives/extract';
import { planExtract, planStaging } from '../src/archives/extractPlan';
import type { ListedEntry } from '../src/archives/listing';
import { ArchiveModel } from '../src/archives/model';
import { type OpenedArchive, openArchive } from '../src/archives/reader';
import {
  CLOCK_TIME_ARCHIVES,
  type TarEntry,
  buildTar,
  tempDir,
  testEngine,
} from './helpers/sevenZip';

/** Lets the test act like a file system that ignores upper and lower case. */
const disk = vi.hoisted(() => ({
  ignoresCase: false,
  /** The error code of a rename, or undefined when it works. */
  renameError: undefined as ((to: string) => string | undefined) | undefined,
  /** Files with this name (or this start of a hidden name) cannot be removed. */
  fixedName: undefined as string | undefined,
}));

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  const probe = (file: unknown): boolean =>
    disk.ignoresCase && typeof file === 'string' && file.endsWith('case-probe');
  return {
    ...fs,
    lstat: (file: string, options?: object) =>
      fs.lstat(probe(file) ? path.dirname(file) : file, options),
    rm: (file: string, options?: object) =>
      disk.fixedName !== undefined &&
      (path.basename(file) === disk.fixedName ||
        (disk.fixedName.startsWith('.') && path.basename(file).startsWith(disk.fixedName)))
        ? Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }))
        : fs.rm(file, options),
    rename: (from: string, to: string) => {
      const code = disk.renameError?.(to);
      return code === undefined
        ? fs.rename(from, to)
        : Promise.reject(Object.assign(new Error(code), { code }));
    },
  };
});

const posix = process.platform !== 'win32';
/** Windows allows no ":" in a name, so these entries are left out before 7-Zip starts. */
const colonProblem = posix ? 'damaged' : 'invalidName';
const composed = String.fromCodePoint(0xe4);
const decomposed = 'a' + String.fromCodePoint(0x308);

interface Opened {
  archive: OpenedArchive;
  model: ArchiveModel;
}

async function open(file: string, password = ''): Promise<Opened> {
  const workDir = await tempDir();
  const archive = await openArchive(testEngine, { file, workDir, password });
  return { archive, model: new ArchiveModel(archive.entries) };
}

async function write(name: string, data: string | Uint8Array): Promise<string> {
  const file = path.join(await tempDir(), name);
  await writeFile(file, data);
  return file;
}

const openTar = async (entries: TarEntry[]): Promise<Opened> =>
  open(await write('x.tar', buildTar(entries)));

type PackOptions = { password?: string; args?: string[] };

/** Packs texts with 7-Zip. The type is the ending of the name. */
async function pack(
  name: string,
  texts: Record<string, string>,
  { password = '', args = [] }: PackOptions = {},
): Promise<string> {
  const file = path.join(await tempDir(), name);
  const items = await Promise.all(
    Object.entries(texts).map(async ([entry, text]) => ({
      path: entry,
      copy: await write('copy', text),
    })),
  );
  const job = addJob(file, name.split('.').at(-1) as 'zip' | '7z', items, password, true);
  expect((await testEngine({ ...job, args: [...job.args, ...args] })).code).toBe(0);
  return file;
}

/** Changes one byte of a text that is stored without compression. */
async function damage(file: string, text: string): Promise<void> {
  const data = await readFile(file);
  const at = data.indexOf(text);
  expect(at).toBeGreaterThan(0);
  data[at] = (data[at] ?? 0) ^ 1;
  await writeFile(file, data);
}

const request = async (opened: Opened, more: Partial<ExtractRequest> = {}) => ({
  ...{ engine: testEngine, ...opened, paths: 'all' as const, base: '', password: '' },
  targetDir: await tempDir(),
  platform: process.platform,
  onConflict: () => Promise.reject(new Error('There must be no question.')),
  ...more,
});

/** All files, links and empty folders below a folder, with their content. */
async function tree(dir: string, below = ''): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const item of await readdir(path.join(dir, below), { withFileTypes: true })) {
    const name = path.posix.join(below, item.name);
    const file = path.join(dir, name);
    if (item.isSymbolicLink()) {
      found[name] = '-> ' + (await readlink(file));
    } else if (item.isFile()) {
      found[name] = await readFile(file, 'utf8');
    } else {
      const inside = await tree(dir, name);
      Object.assign(found, Object.keys(inside).length === 0 ? { [name + '/']: '' } : inside);
    }
  }
  return found;
}

/** Changes the rights of a folder until the end of the test. */
async function limit(dir: string, mode: number): Promise<void> {
  await chmod(dir, mode);
  onTestFinished(() => chmod(dir, 0o755));
}

function failRename(renameError: (to: string) => string | undefined): void {
  const before = disk.renameError;
  disk.renameError = renameError;
  onTestFinished(() => {
    disk.renameError = before;
  });
}

const isRoot = process.getuid?.() === 0;

describe('one bad entry does not stop the others', () => {
  it.each(['../../x', '/etc/passwd', 'nope', 'h'])(
    'skips a hard link without a usable target (%s)',
    async (hardLink) => {
      const opened = await openTar([
        { name: 'good', text: 'good' },
        { name: 'h', hardLink },
      ]);
      const r = await request(opened);
      expect(await extractEntries(r)).toEqual({
        files: 1,
        skipped: [{ path: 'h', reason: 'link' }],
      });
      expect(await tree(r.targetDir)).toEqual({ good: 'good' });
    },
  );

  it('skips hard links in a circle, and to a symbolic link', async () => {
    const opened = await openTar([
      { name: 'a', hardLink: 'b' },
      { name: 'b', hardLink: 'a' },
      { name: 'c', hardLink: 'a' },
      { name: 's', link: 'good' },
      { name: 'to-s', hardLink: 's' },
      { name: 'good', text: 'good' },
    ]);
    const paths = ['a', 'b', 'c', 'to-s', 'good'];
    const r = await request(opened, { paths });
    const { files, skipped } = await extractEntries(r);
    expect(files).toBe(1);
    expect(skipped).toEqual(
      ['a', 'b', 'c', 'to-s'].map((name) => ({ path: name, reason: 'link' })),
    );
  });

  it('skips names that are too long', async () => {
    const chinese = String.fromCodePoint(0x6f22);
    const long = chinese.repeat(87) + '.txt';
    const opened = await open(await pack('x.zip', { good: 'good', ['d/' + long]: 'long' }));
    opened.model.addFiles([], [long, chinese.repeat(256)]);
    const r = await request(opened, { platform: 'linux' });
    const result = await extractEntries(r);
    expect(result.files).toBe(1);
    expect(result.skipped).toHaveLength(3);
    expect(new Set(result.skipped.map((item) => item.reason))).toEqual(new Set(['invalidName']));
    expect(await tree(r.targetDir)).toEqual({ good: 'good' });
    for (const platform of ['win32', 'darwin'] as const) {
      const { model, archive } = opened;
      const plan = planExtract({
        ...{ model, entries: archive.entries, paths: 'all', base: '', platform },
        ignoresCase: false,
      });
      expect(plan.skipped).toEqual([{ path: chinese.repeat(256), reason: 'invalidName' }]);
    }
  });

  it.runIf(posix)('skips a whole path that is too long', async () => {
    const deep = ('x'.repeat(200) + '/').repeat(25);
    const opened = await open(await pack('x.zip', { good: 'good', [deep + 'f']: 'long' }));
    const copy = await write('copy', 'new');
    opened.model.addFiles([{ path: deep + 'new', copy, size: 3, modified: 1 }], [deep + 'empty']);
    const r = await request(opened);
    const { files, skipped } = await extractEntries(r);
    expect(files).toBe(1);
    expect(skipped).toHaveLength(3);
    expect(new Set(skipped.map((item) => item.reason))).toEqual(new Set(['invalidName']));
    expect(await readFile(path.join(r.targetDir, 'good'), 'utf8')).toBe('good');
  });

  it.runIf(posix && !isRoot)('skips what the target does not allow', async () => {
    const opened = await openTar([
      { name: 'fixed/new', text: 'x' },
      { name: 'fixed/old', text: 'x' },
      { name: 'fixed/empty', folder: true },
      { name: 'fixed/link', link: 'new' },
      { name: 'closed/a', text: 'x' },
      { name: 'loop/a', text: 'x' },
      { name: 'good', text: 'good' },
    ]);
    const onConflict = vi.fn(() => Promise.resolve('overwrite' as const));
    const r = await request(opened, { onConflict });
    await mkdir(path.join(r.targetDir, 'fixed'));
    await writeFile(path.join(r.targetDir, 'fixed/old'), 'old');
    await mkdir(path.join(r.targetDir, 'closed'));
    await symlink('loop', path.join(r.targetDir, 'loop'));
    await limit(path.join(r.targetDir, 'fixed'), 0o555);
    await limit(path.join(r.targetDir, 'closed'), 0);
    const { files, skipped, ...rest } = await extractEntries(r);
    expect(files).toBe(1);
    expect(rest).toEqual({});
    expect(skipped).toHaveLength(6);
    expect(new Set(skipped.map((item) => item.reason))).toEqual(new Set(['failed']));
    expect(onConflict.mock.calls).toEqual([[['fixed/old']]]);
    expect(await readFile(path.join(r.targetDir, 'good'), 'utf8')).toBe('good');
    expect(await readFile(path.join(r.targetDir, 'fixed/old'), 'utf8')).toBe('old');
    expect((await readdir(r.targetDir)).sort()).toEqual(['closed', 'fixed', 'good', 'loop']);
  });

  it.runIf(posix)('copies to a folder on another drive', async () => {
    const opened = await openTar([
      { name: 'd/a', text: 'a' },
      { name: 'd/l', link: 'a' },
    ]);
    const r = await request(opened);
    // Only the first rename fails: the second one is on the same drive.
    const renames: string[] = [];
    const failing = new Set(['a', 'l']);
    failRename((to) => {
      renames.push(path.basename(to));
      return failing.delete(path.basename(to)) ? 'EXDEV' : undefined;
    });
    expect(await extractEntries(r)).toEqual({ files: 2, skipped: [] });
    expect(renames).toEqual(['a', 'a', 'l', 'l']);
    expect(await tree(r.targetDir)).toEqual({ 'd/a': 'a', 'd/l': '-> a' });
    expect((await stat(path.join(r.targetDir, 'd/a'))).mtimeMs).toBe(1_700_000_000_000);
  });

  it('removes the temporary copy when the last rename fails', async () => {
    const r = await request(await openTar([{ name: 'd/a', text: 'a' }]));
    let count = 0;
    failRename(() => (count++ === 0 ? 'EXDEV' : 'EIO'));
    expect(await extractEntries(r)).toEqual({
      files: 0,
      skipped: [{ path: 'd/a', reason: 'failed' }],
    });
    expect(await tree(r.targetDir)).toEqual({ 'd/': '' });
  });

  it.each(['ENOSPC', 'EDQUOT'])('stops in the last step for %s, with a result', async (code) => {
    const opened = await openTar(['a', 'b', 'c'].map((name) => ({ name, text: name })));
    const r = await request(opened);
    failRename((to) => (path.basename(to) === 'b' ? code : undefined));
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [], stopped: 'noSpace' });
    expect(await tree(r.targetDir)).toEqual({ a: 'a' });
  });

  it.runIf(posix)('checks all links again at the end', async () => {
    // When b is created, n does not exist. With n, b leads through d/x of the user.
    const outside = await write('secret', 'secret');
    for (const target of [outside, outside + '-missing']) {
      const opened = await openTar([
        { name: 'b', link: 'n/x' },
        { name: 'n', link: 'd' },
        { name: 'missing', link: 'd/nothing' },
      ]);
      const r = await request(opened);
      await mkdir(path.join(r.targetDir, 'd'));
      await symlink(target, path.join(r.targetDir, 'd/x'));
      expect(await extractEntries(r)).toEqual({
        files: 2,
        skipped: [{ path: 'b', reason: 'link' }],
      });
      expect(await tree(r.targetDir)).toEqual({
        ...{ 'd/x': '-> ' + target, n: '-> d', missing: '-> d/nothing' },
      });
    }
  });
});

describe.runIf(posix)('a link that replaces a file of the user', () => {
  /** b leads through n and d/x out of the target, but only when n is there. */
  const start = async (more: TarEntry[] = []): Promise<ExtractRequest> => {
    const opened = await openTar([{ name: 'b', link: 'n/x' }, ...more, { name: 'n', link: 'd' }]);
    const r = await request(opened, { onConflict: () => Promise.resolve('overwrite') });
    await writeFile(path.join(r.targetDir, 'b'), 'old');
    await mkdir(path.join(r.targetDir, 'd'));
    await symlink(await write('secret', 'secret'), path.join(r.targetDir, 'd/x'));
    return r;
  };

  it('gives the file back when the link is removed', async () => {
    const r = await start();
    expect(await extractEntries(r)).toEqual({
      files: 1,
      skipped: [{ path: 'b', reason: 'link' }],
    });
    expect(await readFile(path.join(r.targetDir, 'b'), 'utf8')).toBe('old');
    expect((await readdir(r.targetDir)).sort()).toEqual(['b', 'd', 'n']);
  });

  it('gives the file back when the link cannot be moved', async () => {
    const r = await start();
    let count = 0;
    failRename((to) => (path.basename(to) === 'b' && count++ === 0 ? 'EIO' : undefined));
    expect(await extractEntries(r)).toEqual({
      files: 1,
      skipped: [{ path: 'b', reason: 'failed' }],
    });
    expect(await readFile(path.join(r.targetDir, 'b'), 'utf8')).toBe('old');
    expect((await readdir(r.targetDir)).sort()).toEqual(['b', 'd', 'n']);
  });

  it('removes the old file when the link is good', async () => {
    const r = await request(await openTar([{ name: 'b', link: 'c' }]), {
      onConflict: () => Promise.resolve('overwrite'),
    });
    await writeFile(path.join(r.targetDir, 'b'), 'old');
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({ b: '-> c' });
  });

  it('keeps the only copy when it cannot be moved back', async () => {
    const r = await start();
    let count = 0;
    failRename((to) => (path.basename(to) === 'b' && count++ > 0 ? 'EIO' : undefined));
    const { files, skipped, kept } = await extractEntries(r);
    expect(files).toBe(1);
    expect(skipped).toEqual([{ path: 'b', reason: 'link' }]);
    expect(kept).toHaveLength(1);
    expect(kept?.[0]?.path).toBe('b');
    const file = kept?.[0]?.file ?? '';
    expect(await readFile(file, 'utf8')).toBe('old');
    // Nothing else stays in the hidden folder.
    expect(await readdir(path.dirname(file))).toEqual([path.basename(file)]);
  });

  it('gives the result also when the hidden folder cannot be cleaned', async () => {
    const r = await start([{ name: 'c', text: 'c' }]);
    let count = 0;
    failRename((to) => (path.basename(to) === 'b' && count++ > 0 ? 'EIO' : undefined));
    disk.fixedName = 'copies';
    onTestFinished(() => {
      disk.fixedName = undefined;
    });
    const { files, kept } = await extractEntries(r);
    expect(files).toBe(2);
    expect(kept).toHaveLength(1);
    expect(await readFile(kept?.[0]?.file ?? '', 'utf8')).toBe('old');
    // The other items are removed.
    const left = await readdir(path.dirname(kept?.[0]?.file ?? ''));
    expect(left.sort()).toEqual(['copies', path.basename(kept?.[0]?.file ?? '')].sort());
  });

  it('gives the result also when the hidden folder cannot be removed', async () => {
    const r = await request(await openTar([{ name: 'a', text: 'a' }]));
    disk.fixedName = '.aitoolbelt-extract-';
    onTestFinished(() => {
      disk.fixedName = undefined;
    });
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [] });
    expect(await readFile(path.join(r.targetDir, 'a'), 'utf8')).toBe('a');
  });

  it('goes on when a bad link cannot be removed', async () => {
    const r = await start([{ name: 'c', link: 'n/x' }]);
    disk.fixedName = 'b';
    onTestFinished(() => {
      disk.fixedName = undefined;
    });
    const { files, skipped, kept } = await extractEntries(r);
    disk.fixedName = undefined;
    expect(files).toBe(1);
    expect(skipped).toEqual([
      { path: 'b', reason: 'failed' },
      { path: 'c', reason: 'link' },
    ]);
    expect(await readFile(kept?.[0]?.file ?? '', 'utf8')).toBe('old');
    expect(await readdir(r.targetDir)).not.toContain('c');
  });
});

describe('extractEntries', () => {
  it('keeps names below the open folder', async () => {
    const opened = await openTar([
      { name: 'src/utils/format.ts', text: 'format' },
      { name: 'src/utils/deep/x.ts', text: 'x' },
      { name: 'src/main.ts', text: 'main' },
    ]);
    const r = await request(opened, { paths: ['src/utils'], base: 'src' });
    expect(await extractEntries(r)).toEqual({ files: 2, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({
      'utils/format.ts': 'format',
      'utils/deep/x.ts': 'x',
    });
  });

  it('uses full paths for base ""', async () => {
    const opened = await openTar([
      { name: './a/index.ts', text: 'A' },
      { name: 'b/index.ts', text: 'B' },
      { name: 'empty', folder: true },
    ]);
    const r = await request(opened, { paths: ['a/index.ts', 'b/index.ts', 'empty', 'a'] });
    expect(await extractEntries(r)).toEqual({ files: 2, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({
      ...{ 'a/index.ts': 'A', 'b/index.ts': 'B' },
      'empty/': '',
    });
    expect((await stat(path.join(r.targetDir, 'a/index.ts'))).mtimeMs).toBe(1_700_000_000_000);
  });

  it('refuses a path that is not in the open folder', async () => {
    const r = await request(await openTar([{ name: 'a' }]), { paths: ['a'], base: 'src' });
    await expect(extractEntries(r)).rejects.toMatchObject({ code: 'failed' });
  });

  it('extracts unsaved files and not deleted ones', async () => {
    const opened = await openTar([
      { name: 'd/old', text: 'old' },
      { name: 'd/edit', text: 'before' },
      { name: 'd/same', text: 'same' },
    ]);
    const copy = await write('1', 'new');
    const info = { copy, size: 3, modified: 1_600_000_000_000 };
    opened.model.remove(['d/old']);
    opened.model.edit('d/edit', info);
    opened.model.addFiles([{ path: 'd/add', ...info }], ['fresh']);
    const r = await request(opened);
    expect(await extractEntries(r)).toEqual({ files: 3, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({
      ...{ 'd/edit': 'new', 'd/add': 'new', 'd/same': 'same' },
      'fresh/': '',
    });
    expect((await stat(path.join(r.targetDir, 'd/add'))).mtimeMs).toBe(info.modified);
    expect(await readFile(copy, 'utf8')).toBe('new');
  });

  // This can only find an error from about November to March, when both zones have another offset
  // than on the day of the file.
  it.each(
    ['Europe/Berlin', 'Australia/Sydney'].flatMap((zone) =>
      CLOCK_TIME_ARCHIVES.map(([type, data]) => ({ zone, type, data })),
    ),
  )('sets the time that the list shows ($type in $zone)', async ({ zone, type, data }) => {
    vi.stubEnv('TZ', zone);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const opened = await open(await write('x.' + type, Buffer.from(data, 'base64')));
    const r = await request(opened);
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [] });
    const { mtimeMs } = await stat(path.join(r.targetDir, 's'));
    expect(mtimeMs).toBe(new Date(2020, 8, 13, 14, 26, 40).getTime());
    expect(mtimeMs).toBe(opened.archive.entries[0]?.modified);
  });

  it('does not start 7-Zip when only unsaved files are extracted', async () => {
    const opened = await openTar([{ name: 'a', text: 'a' }]);
    opened.model.addFiles([
      { path: 'b', copy: await write('1', 'new'), size: 3, modified: 1_600_000_000_000 },
    ]);
    const engine = vi.fn<Engine>();
    const r = await request(opened, { engine, paths: ['b'] });
    expect((await extractEntries(r)).files).toBe(1);
    expect(engine).not.toHaveBeenCalled();
  });

  it('never writes outside the target', async () => {
    const names = ['../evil.txt', '/abs.txt', 'd/../../evil2', '..'];
    const opened = await openTar([
      ...names.map((name) => ({ name, text: 'evil' })),
      { name: 'good', text: 'good' },
    ]);
    const parent = await tempDir();
    const targetDir = path.join(parent, 'target');
    await mkdir(targetDir);
    const result = await extractEntries(await request(opened, { targetDir }));
    expect(result.files).toBe(1);
    expect(new Set(result.skipped.map((item) => item.path))).toEqual(new Set(names));
    expect(new Set(result.skipped.map((item) => item.reason))).toEqual(new Set(['outside']));
    expect(await tree(parent)).toEqual({ 'target/good': 'good' });
  });

  it.runIf(posix)('skips links that leave the target', async () => {
    const opened = await openTar([
      { name: 'a.txt', text: 'a' },
      { name: 'abs', link: '/etc/passwd' },
      { name: 'up', link: '../../x' },
      { name: 'good', link: 'a.txt' },
      { name: 'd/good', link: '../a.txt' },
    ]);
    const r = await request(opened);
    const result = await extractEntries(r);
    expect(result.files).toBe(3);
    expect(result.skipped).toEqual([
      { path: 'abs', reason: 'link' },
      { path: 'up', reason: 'link' },
    ]);
    expect(await tree(r.targetDir)).toEqual({
      ...{ 'a.txt': 'a', good: '-> a.txt', 'd/good': '-> ../a.txt' },
    });
  });

  it.runIf(posix)('checks a link again below the open folder', async () => {
    const opened = await openTar([
      { name: 'a.txt', text: 'a' },
      { name: 'd/l', link: '../a.txt' },
    ]);
    const r = await request(opened, { paths: ['d/l'], base: 'd' });
    expect(await extractEntries(r)).toEqual({
      files: 0,
      skipped: [{ path: 'd/l', reason: 'link' }],
    });
    expect(await tree(r.targetDir)).toEqual({});
  });

  it('skips links without a known target, and all links on Windows', async () => {
    const link = (target: string): ListedEntry => ({
      ...{ path: 'l', rawPaths: ['l'], folder: false, encrypted: false, method: '' },
      link: { kind: 'symbolic', target },
    });
    for (const [target, platform] of [
      ['', 'linux'],
      ['a', 'win32'],
    ] as const) {
      const opened = await openTar([{ name: 'l', link: 'a' }]);
      const r = await request({ ...opened, model: new ArchiveModel([link(target)]) }, { platform });
      expect((await extractEntries(r)).skipped).toEqual([{ path: 'l', reason: 'link' }]);
      expect(await tree(r.targetDir)).toEqual({});
    }
  });

  it.runIf(posix)('does not follow a link inside the target', async () => {
    const elsewhere = await tempDir();
    const opened = await openTar([
      { name: 'd/x', text: 'x' },
      { name: 'd/new/y', text: 'y' },
      { name: 'd/empty', folder: true },
    ]);
    const r = await request(opened);
    await symlink(elsewhere, path.join(r.targetDir, 'd'));
    const { files, skipped } = await extractEntries(r);
    expect(files).toBe(0);
    expect(new Set(skipped.map((item) => item.reason))).toEqual(new Set(['outside']));
    expect(skipped).toHaveLength(3);
    expect(await tree(elsewhere)).toEqual({});
  });

  it.runIf(posix)('replaces an existing link and does not write through it', async () => {
    const outside = await write('outside', 'keep');
    const r = await request(await openTar([{ name: 'a', text: 'new' }]), {
      onConflict: () => Promise.resolve('overwrite'),
    });
    await symlink(outside, path.join(r.targetDir, 'a'));
    expect((await extractEntries(r)).files).toBe(1);
    expect(await readFile(outside, 'utf8')).toBe('keep');
    expect(await tree(r.targetDir)).toEqual({ a: 'new' });
  });

  it.runIf(posix)('checks links with the real folder of the target', async () => {
    // d/e is the target itself, so "../../a" from there leaves it.
    const opened = await openTar([
      { name: 'd/e/l', link: '../../a' },
      { name: 'through', link: 'out/secret' },
    ]);
    const r = await request(opened);
    await mkdir(path.join(r.targetDir, 'd'));
    await symlink('..', path.join(r.targetDir, 'd/e'));
    await symlink(await tempDir(), path.join(r.targetDir, 'out'));
    const result = await extractEntries(r);
    expect(result.files).toBe(0);
    expect(result.skipped.map((item) => item.reason)).toEqual(['link', 'link']);
    expect((await readdir(r.targetDir)).sort()).toEqual(['d', 'out']);
  });

  it.runIf(posix)('keeps links to other links of the archive', async () => {
    const opened = await openTar([
      { name: 'lib.so', link: 'lib.so.1' },
      { name: 'lib.so.1', link: 'lib.so.1.2' },
      { name: 'lib.so.1.2', text: 'lib' },
      { name: 'loop1', link: 'loop2' },
      { name: 'loop2', link: 'loop1' },
    ]);
    const r = await request(opened);
    expect(await extractEntries(r)).toEqual({ files: 5, skipped: [] });
    expect(await readFile(path.join(r.targetDir, 'lib.so'), 'utf8')).toBe('lib');
  });

  it('does not let 7-Zip create a link that has the name of a file', async () => {
    const opened = await openTar([
      { name: 'a', link: '/archive/pwned' },
      { name: 'a', text: 'real' },
    ]);
    const r = await request(opened);
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({ a: 'real' });
    expect(await readdir(path.dirname(opened.archive.file))).toEqual(['x.tar']);
  });

  it('copies hard links', async () => {
    const opened = await openTar([
      { name: 'one', text: 'text' },
      { name: 'd/two', hardLink: 'one' },
    ]);
    const r = await request(opened);
    expect(await extractEntries(r)).toEqual({ files: 2, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({ one: 'text', 'd/two': 'text' });
    const [one, two] = await Promise.all(
      ['one', 'd/two'].map((name) => stat(path.join(r.targetDir, name))),
    );
    expect(one?.ino).not.toBe(two?.ino);
    expect(two?.mtimeMs).toBe(one?.mtimeMs);
    const alone = await request(opened, { paths: ['d/two'], base: 'd' });
    expect((await extractEntries(alone)).files).toBe(1);
    expect(await tree(alone.targetDir)).toEqual({ two: 'text' });
  });

  it('skips a hard link to a name outside the archive', async () => {
    const opened = await openTar([
      { name: '../evil', text: 'evil' },
      { name: 'l', hardLink: '../evil' },
    ]);
    const r = await request(opened);
    expect((await extractEntries(r)).skipped).toEqual(
      expect.arrayContaining([
        { path: '../evil', reason: 'outside' },
        { path: 'l', reason: 'link' },
      ]),
    );
    expect(await tree(r.targetDir)).toEqual({});
  });

  it('gives the good files when one is damaged', async () => {
    const texts = { bad: 'bad text', good: 'good', 'x : good': 'other text', '#0': 'number' };
    for (const name of ['x.zip', 'x.7z']) {
      const file = await pack(name, texts, { args: ['-mx=0'] });
      await damage(file, 'bad text');
      const r = await request(await open(file));
      expect(await extractEntries(r)).toEqual({
        files: posix ? 3 : 2,
        skipped: [
          ...(posix ? [] : [{ path: 'x : good', reason: 'invalidName' }]),
          { path: 'bad', reason: 'damaged' },
        ],
      });
      expect(await tree(r.targetDir)).toEqual({
        ...{ good: 'good', '#0': 'number' },
        ...(posix ? { 'x : good': 'other text' } : {}),
      });
    }
  });

  it('gives a good file from a block with a damaged one', async () => {
    const texts = { a: 'first', b: 'bad text', c: 'last' };
    const file = await pack('x.7z', texts, { args: ['-mx=0', '-ms=on'] });
    await damage(file, 'bad text');
    for (const [paths, files] of [
      [['a', 'b', 'c'], 2],
      [['c'], 1],
    ] as const) {
      const r = await request(await open(file), { paths });
      expect((await extractEntries(r)).files).toBe(files);
      expect(Object.keys(await tree(r.targetDir))).not.toContain('b');
    }
  });

  it('accepts an error for another entry of the same block', async () => {
    const opened = await openTar([
      { name: 'a', text: 'a' },
      { name: 'b', text: 'b' },
    ]);
    const engine: Engine = async (job, options) => ({
      ...(await testEngine(job, options)),
      ...{ code: 2, stderr: 'ERROR: Data Error : a\nERROR: Data Error : #0\n' },
    });
    const r = await request(opened, { engine, paths: ['b'] });
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({ b: 'b' });
  });

  it('keeps the target of a hard link when a name is there twice', async () => {
    const opened = await openTar([
      { name: 't', text: 'target' },
      { name: 'h', hardLink: 't' },
      { name: 'h', text: 'file' },
    ]);
    const r = await request(opened);
    expect(await extractEntries(r)).toEqual({
      files: 1,
      skipped: [{ path: 'h', reason: 'damaged' }],
    });
    expect(await tree(r.targetDir)).toEqual({ t: 'target' });
  });

  it('gives the good files when 7-Zip ignores a dangerous link', async () => {
    const opened = await openTar([
      { name: 'good', text: 'good' },
      { name: './a : b', hardLink: '../../x' },
      { name: './a : b', text: 'text' },
    ]);
    const r = await request(opened);
    expect(await extractEntries(r)).toEqual({
      files: 1,
      skipped: [{ path: 'a : b', reason: colonProblem }],
    });
    expect(await tree(r.targetDir)).toEqual({ good: 'good' });
  });

  it('names the right damaged file', async () => {
    const file = await pack('x.zip', { good: 'good', 'x : good': 'bad text' }, { args: ['-mx=0'] });
    await damage(file, 'bad text');
    const r = await request(await open(file));
    expect((await extractEntries(r)).skipped).toEqual([{ path: 'x : good', reason: colonProblem }]);
    expect(await tree(r.targetDir)).toEqual({ good: 'good' });
  });

  it('keeps no file when the message of 7-Zip has an unknown name', async () => {
    const engine: Engine = async (job, options) => ({
      ...(await testEngine(job, options)),
      ...{ code: 2, stderr: 'ERROR: CRC Failed : something else\n' },
    });
    const r = await request(await openTar([{ name: 'a', text: 'a' }]), { engine });
    await expect(extractEntries(r)).rejects.toMatchObject({ code: 'damaged' });
    expect(await tree(r.targetDir)).toEqual({});
  });

  it('skips a name that 7-Zip lists in another way', async () => {
    const r = await request(await openTar([{ name: 'a\nb', text: 'x' }, { name: 'c' }]));
    expect(await extractEntries(r)).toEqual({
      files: 1,
      skipped: [{ path: 'a_b', reason: 'invalidName' }],
    });
  });

  it('extracts an entry without a name', async () => {
    const file = path.join(await tempDir(), 'notes.txt.bz2');
    await testEngine(packJob('bzip2', await write('a', 'hello'), file));
    const r = await request(await open(file));
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({ 'notes.txt': 'hello' });
  });

  it('extracts from the tar in a tar.gz', async () => {
    const tar = buildTar([{ name: './d/a', text: 'hello' }]);
    const r = await request(await open(await write('x.tgz', gzipSync(tar))));
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({ 'd/a': 'hello' });
  });

  it('accepts data after the end of a gz file', async () => {
    const data = Buffer.concat([gzipSync('hello'), Buffer.alloc(20)]);
    const opened = await open(await write('n.gz', data));
    const r = await request(opened);
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [] });
    expect(await tree(r.targetDir)).toEqual({ n: 'hello' });
  });

  it('skips the second of README and readme', async () => {
    const opened = await openTar([
      { name: 'README', text: 'first' },
      { name: 'readme', text: 'second' },
      { name: 'Dir/a', text: 'a' },
      { name: 'dir/b', text: 'b' },
    ]);
    const r = await request(opened, { platform: 'win32' });
    const result = await extractEntries(r);
    expect(result).toEqual({ files: 3, skipped: [{ path: 'readme', reason: 'sameName' }] });
    expect(await readFile(path.join(r.targetDir, 'README'), 'utf8')).toBe('first');
  });

  it('tests if the target ignores upper and lower case', async () => {
    const opened = await openTar([
      { name: 'README', text: 'first' },
      { name: 'readme', text: 'second' },
      { name: composed, text: 'first' },
      { name: decomposed, text: 'second' },
      { name: 'a:b', text: 'x' },
    ]);
    disk.ignoresCase = true;
    try {
      const r = await request(opened, { platform: 'linux' });
      const result = await extractEntries(r);
      expect(result.files).toBe(2);
      expect(result.skipped).toEqual(
        expect.arrayContaining([
          { path: 'readme', reason: 'sameName' },
          { path: decomposed, reason: 'sameName' },
          { path: 'a:b', reason: 'invalidName' },
        ]),
      );
      expect(await tree(r.targetDir)).toEqual({ README: 'first', [composed]: 'first' });
    } finally {
      disk.ignoresCase = false;
    }
  });

  it.runIf(posix)('never puts two entries of the archive into one file', async () => {
    // "two" is a link of the user to "one", so both entries have the same place.
    const opened = await openTar([
      { name: 'one/x', text: 'first' },
      { name: 'two/x', text: 'second' },
    ]);
    const r = await request(opened);
    await mkdir(path.join(r.targetDir, 'one'));
    await symlink('one', path.join(r.targetDir, 'two'));
    const result = await extractEntries(r);
    expect(result).toEqual({ files: 1, skipped: [{ path: 'two/x', reason: 'sameName' }] });
    expect(await readFile(path.join(r.targetDir, 'one/x'), 'utf8')).toBe('first');
  });

  it('asks once for existing files', async () => {
    const opened = await openTar([
      { name: 'd/a', text: 'new a' },
      { name: 'd/b', text: 'new b' },
      { name: 'c', text: 'new c' },
    ]);
    for (const answer of ['skip', 'overwrite', 'cancel'] as const) {
      const onConflict = vi.fn(() => Promise.resolve(answer));
      const r = await request(opened, { onConflict });
      await mkdir(path.join(r.targetDir, 'd'));
      await writeFile(path.join(r.targetDir, 'd/a'), 'old');
      await writeFile(path.join(r.targetDir, 'c'), 'old');
      const work = extractEntries(r);
      if (answer === 'cancel') {
        await expect(work).rejects.toBeInstanceOf(CanceledError);
        expect(await tree(r.targetDir)).toEqual({ 'd/a': 'old', c: 'old' });
      } else if (answer === 'skip') {
        const { files, skipped } = await work;
        expect(files).toBe(1);
        expect(skipped).toHaveLength(2);
        expect(skipped).toContainEqual({ path: 'c', reason: 'exists' });
        expect(skipped).toContainEqual({ path: 'd/a', reason: 'exists' });
        expect(await tree(r.targetDir)).toEqual({ 'd/a': 'old', 'd/b': 'new b', c: 'old' });
      } else {
        expect(await work).toEqual({ files: 3, skipped: [] });
        expect(await tree(r.targetDir)).toEqual({ 'd/a': 'new a', 'd/b': 'new b', c: 'new c' });
      }
      expect(onConflict).toHaveBeenCalledTimes(1);
    }
  });

  it('never replaces a folder by a file or a file by a folder', async () => {
    const opened = await openTar([{ name: 'a' }, { name: 'f/x' }, { name: 'g', folder: true }]);
    const r = await request(opened);
    await mkdir(path.join(r.targetDir, 'a'));
    await writeFile(path.join(r.targetDir, 'f'), 'old');
    await writeFile(path.join(r.targetDir, 'g'), 'old');
    const { files, skipped } = await extractEntries(r);
    expect(files).toBe(0);
    expect(skipped.map((item) => item.reason)).toEqual(['exists', 'exists', 'exists']);
    expect(await tree(r.targetDir)).toEqual({ 'a/': '', f: 'old', g: 'old' });
  });

  it('leaves nothing after cancel', async () => {
    const opened = await openTar([{ name: 'a', text: 'a' }]);
    const abort = new AbortController();
    const engine: Engine = async (job) => {
      const out = job.mounts.find((mount) => mount.guest === '/out');
      await writeFile(path.join(out?.host ?? '', 'a'), 'half');
      abort.abort();
      throw new CanceledError();
    };
    const r = await request(opened, { engine, signal: abort.signal });
    await expect(extractEntries(r)).rejects.toBeInstanceOf(CanceledError);
    expect(await readdir(r.targetDir)).toEqual([]);
  });

  it('can be canceled while the question is open', async () => {
    const abort = new AbortController();
    const r = await request(await openTar([{ name: 'a', text: 'new' }]), {
      signal: abort.signal,
      onConflict: () => {
        abort.abort();
        return Promise.resolve('overwrite');
      },
    });
    await writeFile(path.join(r.targetDir, 'a'), 'old');
    await expect(extractEntries(r)).rejects.toBeInstanceOf(CanceledError);
    expect(await tree(r.targetDir)).toEqual({ a: 'old' });
  });

  it('reports noSpace before it starts', async () => {
    const engine = vi.fn<Engine>();
    const r = await request(await openTar([{ name: 'a', text: 'long text' }]), {
      engine,
      freeSpace: () => Promise.resolve(1),
    });
    await expect(extractEntries(r)).rejects.toMatchObject({ code: 'noSpace' });
    expect(engine).not.toHaveBeenCalled();
    expect(await readdir(r.targetDir)).toEqual([]);
  });

  it('starts without the check of the space when the user wants it', async () => {
    const r = await request(await openTar([{ name: 'a', text: 'long text' }]), {
      freeSpace: () => Promise.resolve(1),
      ignoreSpace: true,
    });
    expect(await extractEntries(r)).toEqual({ files: 1, skipped: [] });
  });

  it('reports noSpace when 7-Zip aborts on a full disk', async () => {
    const opened = await openTar([{ name: 'a', text: 'long text' }]);
    const stdout = 'Extracting archive: /archive/x.tar\n';
    const engine: Engine = () => Promise.resolve({ code: 'aborted', stdout, stderr: '' });
    const free = [1e9, 0];
    const freeSpace = (): Promise<number> => Promise.resolve(free.shift() ?? 0);
    const full = await request(opened, { engine, freeSpace });
    await expect(extractEntries(full)).rejects.toMatchObject({ code: 'noSpace' });
    expect(await readdir(full.targetDir)).toEqual([]);
    const other = await request(opened, { engine, freeSpace: () => Promise.resolve(1e9) });
    await expect(extractEntries(other)).rejects.toMatchObject({ code: 'damaged' });
  });

  it('asks for the password', async () => {
    const file = await pack('x.zip', { a: 'text' }, { password: 'secret' });
    const opened = await open(file);
    const wrong = async (password: string) => {
      const r = await request(opened, { password });
      return extractEntries(r).finally(async () => {
        expect(await readdir(r.targetDir)).toEqual([]);
      });
    };
    await expect(wrong('')).rejects.toMatchObject({ code: 'passwordNeeded' });
    await expect(wrong('x')).rejects.toMatchObject({ code: 'wrongPassword' });
    const r = await request(opened, { password: 'secret' });
    expect((await extractEntries(r)).files).toBe(1);
  });

  it('does not blame the password when it opens another file', async () => {
    const file = await pack('x.zip', { a: 'text', b: 'text' }, { password: 'secret' });
    const engine: Engine = async (job, options) => ({
      ...(await testEngine(job, options)),
      ...{ code: 2, stderr: 'ERROR: CRC Failed in encrypted file. Wrong password? : b\n' },
    });
    const r = await request(await open(file), { engine, password: 'secret' });
    expect(await extractEntries(r)).toEqual({
      files: 1,
      skipped: [{ path: 'b', reason: 'damaged' }],
    });
  });

  it('passes the progress on', async () => {
    const seen: number[] = [];
    const r = await request(await openTar([{ name: 'a', text: 'a' }]), {
      engine: (job, options) => {
        options?.onProgress?.(40);
        return testEngine(job);
      },
      onProgress: (percent) => seen.push(percent),
    });
    await extractEntries(r);
    expect(seen).toEqual([40]);
  });

  it.runIf(posix)('gives an error without a password when the target cannot be used', async () => {
    const opened = await openTar([{ name: 'a' }]);
    const targetDir = path.join(await tempDir(), 'missing');
    await expect(extractEntries(await request(opened, { targetDir }))).rejects.toMatchObject({
      name: 'ArchiveError',
      code: 'failed',
    });
  });
});

describe('planExtract', () => {
  const entry = (name: string, more: Partial<ListedEntry> = {}): ListedEntry => ({
    ...{ path: name, rawPaths: [name], folder: false, encrypted: false, method: '', size: 1 },
    ...more,
  });
  const link = (name: string, target = 'x'): ListedEntry =>
    entry(name, { link: { kind: 'symbolic', target } });
  const plan = (entries: ListedEntry[], platform: NodeJS.Platform, ignoresCase = false) =>
    planExtract({
      ...{ entries, model: new ArchiveModel(entries), paths: 'all', base: '' },
      ...{ platform, ignoresCase },
    });

  it.each(['linux', 'darwin'] as const)(
    'uses no link of the archive as a folder on %s',
    (platform) => {
      const { files, links, skipped } = plan([link('d/up'), entry('D/UP/x')], platform);
      expect(files.map((file) => file.path)).toEqual(['D/UP/x']);
      expect(links).toEqual([]);
      expect(skipped).toEqual([{ path: 'd/up', reason: 'link' }]);
    },
  );

  it('compares links and folders without the Unicode form', () => {
    const { links, skipped } = plan([link(composed), link(decomposed + '/l')], 'darwin');
    expect(links.map((item) => item.path)).toEqual([decomposed + '/l']);
    expect(skipped).toEqual([{ path: composed, reason: 'link' }]);
  });

  it('skips later files whose names differ only in upper and lower case', () => {
    const entries = ['README', 'readme', 'a/X', 'A/x'].map((name) => entry(name));
    for (const platform of ['win32', 'darwin'] as const) {
      expect(plan(entries, platform).skipped).toEqual([
        { path: 'readme', reason: 'sameName' },
        { path: 'A/x', reason: 'sameName' },
      ]);
    }
    expect(plan(entries, 'linux').skipped).toEqual([]);
  });

  it('knows that only macOS ignores the Unicode form of a name', () => {
    const entries = [entry(composed), entry(decomposed)];
    expect(plan(entries, 'darwin').skipped).toEqual([{ path: decomposed, reason: 'sameName' }]);
    expect(plan(entries, 'win32').skipped).toEqual([]);
  });

  it('skips a file with the name of a folder', () => {
    const entries = [entry('A'), entry('a/x')];
    expect(plan(entries, 'win32').skipped).toEqual([{ path: 'A', reason: 'sameName' }]);
    expect(plan(entries, 'linux', true).skipped).toEqual([{ path: 'A', reason: 'sameName' }]);
    expect(plan(entries, 'linux').skipped).toEqual([]);
  });

  it('reports a file that the model hides behind a folder', () => {
    const { skipped } = plan([entry('a'), entry('a/x'), link('b'), entry('b/x')], 'linux');
    expect(skipped).toEqual([
      { path: 'a', reason: 'sameName' },
      { path: 'b', reason: 'link' },
    ]);
  });

  it('extracts files alone that cannot be in one folder', () => {
    expect(planStaging(['a', 'b/c', '', 'A', 'B', './a'], (name) => name.toLowerCase())).toEqual({
      together: ['a', 'b/c'],
      alone: ['', 'A', 'B', './a'],
    });
  });
});

describe('extractContent', () => {
  const content = async (opened: Opened, rawPath: string, more: object = {}): Promise<string> => {
    const outFile = path.join(await tempDir(), 'content');
    const o = { engine: testEngine, archive: opened.archive, rawPath, outFile, password: '' };
    await extractContent({ ...o, ...more }).catch(async (error: unknown) => {
      expect(await readdir(path.dirname(outFile))).toEqual([]);
      throw error;
    });
    expect(await readdir(path.dirname(outFile))).toEqual(['content']);
    expect((await lstat(outFile)).isFile()).toBe(true);
    return readFile(outFile, 'utf8');
  };

  it('reads one entry into a new file', async () => {
    const opened = await openTar([
      { name: './d/a', text: 'text' },
      { name: '../evil', text: 'evil' },
      { name: 'l', link: '/etc/passwd' },
    ]);
    expect(await content(opened, './d/a')).toBe('text');
    // Save keeps the content of each deleted entry, also with such a name.
    expect(await content(opened, '../evil')).toBe('evil');
    await expect(content(opened, 'l')).rejects.toMatchObject({ code: 'failed' });
    await expect(content(opened, 'missing')).rejects.toMatchObject({ code: 'failed' });
    await expect(content(opened, 'a\nb')).rejects.toMatchObject({ name: 'ArchiveError' });
  });

  it('reads an entry without a name', async () => {
    const file = path.join(await tempDir(), 'n.bz2');
    await testEngine(packJob('bzip2', await write('a', 'hello'), file));
    expect(await content(await open(file), '')).toBe('hello');
  });

  it('gives no damaged content', async () => {
    const file = await pack('x.zip', { a: 'bad text' }, { args: ['-mx=0'] });
    await damage(file, 'bad text');
    await expect(content(await open(file), 'a')).rejects.toMatchObject({ code: 'damaged' });
  });

  it('reports a wrong password and a full disk', async () => {
    const opened = await open(await pack('x.zip', { a: 'text' }, { password: 'secret' }));
    await expect(content(opened, 'a')).rejects.toMatchObject({ code: 'passwordNeeded' });
    await expect(content(opened, 'a', { password: 'x' })).rejects.toMatchObject({
      code: 'wrongPassword',
    });
    expect(await content(opened, 'a', { password: 'secret' })).toBe('text');
    const freeSpace = (): Promise<number> => Promise.resolve(1);
    await expect(content(opened, 'a', { freeSpace })).rejects.toMatchObject({ code: 'noSpace' });
  });

  it.runIf(posix)('can read the new file, also when the archive forbids it', async () => {
    const file = await pack('x.7z', { a: 'text' });
    const engine: Engine = async (job, options) => {
      const result = await testEngine(job, options);
      const out = job.mounts.find((mount) => mount.guest === '/out')?.host ?? '';
      await chmod(path.join(out, 'a'), 0);
      return result;
    };
    expect(await content(await open(file), 'a', { engine })).toBe('text');
  });
});
