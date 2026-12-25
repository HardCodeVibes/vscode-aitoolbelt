// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile, readdir, utimes, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import process from 'node:process';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type AddItem,
  addJob,
  deleteBatches,
  deleteJob,
  extractJob,
  listJob,
  packJob,
  testJob,
} from '../src/archives/commands';
import type { PackType, WriteType } from '../src/archives/formats';
import { type ListedEntry, type Listing, parseListing } from '../src/archives/listing';
import {
  CLOCK_TIME_ARCHIVES,
  type TarEntry,
  buildTar,
  paxRecord,
  tempDir,
  testEngine,
} from './helpers/sevenZip';

const posix = process.platform !== 'win32';

async function list(file: string, password = ''): Promise<Listing> {
  const result = await testEngine(listJob(file, password));
  expect(result.code).toBe(0);
  return parseListing(result.stdout);
}

async function listTar(entries: TarEntry[]): Promise<Listing> {
  const file = path.join(await tempDir(), 'x.tar');
  await writeFile(file, buildTar(entries));
  return list(file);
}

async function pack(
  dir: string,
  name: string,
  type: WriteType,
  items: readonly AddItem[],
  password = '',
): Promise<string> {
  const file = path.join(dir, name);
  const result = await testEngine(addJob(file, type, items, password, password !== ''));
  expect(result).toMatchObject({ code: 0 });
  return file;
}

async function textFile(dir: string, name: string, text: string): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, text);
  return file;
}

/** The output of 7-Zip with the given entry lines. */
const output = (header: string, entries: string): string =>
  ['Listing archive: /m/x', '', '--', 'Path = /m/x', header, '', '----------', entries, ''].join(
    '\n',
  );

/** A zip with stored empty files and comments, which 7-Zip itself cannot write. */
function buildZip(files: { name: string; comment: string }[], comment: string): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const note = Buffer.from(file.comment);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(name.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt16LE(note.length, 32);
    header.writeUInt32LE(offset, 42);
    locals.push(local, name);
    central.push(header, name, note);
    offset += local.length + name.length;
  }
  const directory = Buffer.concat(central);
  const text = Buffer.from(comment);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(text.length, 20);
  return Buffer.concat([...locals, directory, end, text]);
}

describe('parseListing', () => {
  it('reads folders of a 7z file, which have no "Folder" line', async () => {
    const dir = await tempDir();
    const copy = await textFile(dir, 'copy', 'hello');
    const file = await pack(dir, 'x.7z', '7z', [{ path: 'src' }, { path: 'src/a.txt', copy }]);
    const listing = await list(file);
    expect(listing).toMatchObject({ type: '7z', split: false });
    expect(listing.entries.find((e) => e.path === 'src')?.folder).toBe(true);
    expect(listing.entries.find((e) => e.path === 'src/a.txt')).toMatchObject({
      folder: false,
      size: 5,
      encrypted: false,
    });
  });

  it('keeps the raw name and drops the entry "."', async () => {
    const { type, entries } = await listTar([
      { name: '.', folder: true },
      { name: './a.txt', text: 'a' },
      { name: './d/', folder: true },
    ]);
    expect(type).toBe('tar');
    expect(entries.map((e) => [e.path, e.rawPaths, e.folder])).toEqual([
      ['a.txt', ['./a.txt'], false],
      ['d', ['./d'], true],
    ]);
  });

  it('reads links, and gives a hard link the size of its target', async () => {
    const { entries } = await listTar([
      { name: './a.txt', text: 'hello' },
      { name: 's', link: 'a.txt' },
      { name: 'h', hardLink: './a.txt' },
    ]);
    expect(entries[0]?.link).toBeUndefined();
    expect(entries[1]?.link).toEqual({ kind: 'symbolic', target: 'a.txt' });
    expect(entries[2]).toMatchObject({ link: { kind: 'hard', target: './a.txt' }, size: 5 });
  });

  it.each([
    ['A -rwxr-x---', 0o750],
    ['-rwsr-Sr-T', 0o744],
    ['RA -r--r--r--', 0o444],
    ['drwxr-xr-x', 0o755],
    ['A', undefined],
    ['', undefined],
  ])('reads the mode in "%s"', (attributes, mode) => {
    const block = 'Path = x\nAttributes = ' + attributes;
    expect(parseListing(output('Type = zip', block)).entries[0]?.mode).toBe(mode);
  });

  it('reads the blocks of a 7z, also when a name is there twice', () => {
    const entries = ['Path = x\nBlock = 0', 'Path = y\nBlock = ', 'Path = x\nBlock = 3'];
    const listing = parseListing(output('Type = 7z', entries.join('\n\n')));
    expect(listing.entries.map(({ blocks }) => blocks)).toEqual([[0, 3], undefined]);
  });

  it('finds the global headers of a tar', async () => {
    const header = { name: 'pax_global_header', text: paxRecord('comment', 'x'), global: true };
    const a = { name: 'a', text: 'a' };
    expect((await listTar([a])).globalHeader).toBeUndefined();
    expect((await listTar([header, a])).globalHeader).toBe('one');
    expect((await listTar([a, header])).globalHeader).toBe('one');
    expect((await listTar([header, a, header])).globalHeader).toBe('several');
    // The text of a header cannot hide another one.
    const fake = paxRecord('comment', 'x\n}\n\n----------\nCharacteristics = PAX_GLOBAL_ERROR');
    expect((await listTar([{ ...header, text: fake }, a])).globalHeader).toBe('one');
    expect((await listTar([{ ...header, text: fake }, a, header])).globalHeader).toBe('several');
    expect(parseListing(output('Type = zip\nComment = x', 'Path = a'))).not.toHaveProperty(
      'globalHeader',
    );
  });

  it('marks a link without a known target (zip and 7z do not list it)', () => {
    const block = 'Path = ln\nSize = 5\nAttributes = A lrwxrwxrwx';
    expect(parseListing(output('Type = 7z', block)).entries[0]?.link).toEqual({
      kind: 'symbolic',
      target: '',
    });
  });

  it('joins entries with the same name, with the data of the last one', async () => {
    const { entries } = await listTar([
      { name: 'a.txt', text: '1' },
      { name: 'a.txt', text: '22' },
      { name: './a.txt', text: '333' },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ size: 3, rawPaths: ['a.txt', 'a.txt', './a.txt'] });
  });

  it('keeps a file and a folder with the same name apart', async () => {
    const { entries } = await listTar([
      { name: 'x', text: '1' },
      { name: 'x', folder: true },
    ]);
    expect(entries.map((e) => [e.path, e.folder])).toEqual([
      ['x', false],
      ['x', true],
    ]);
  });

  it('keeps bad names visible, so that later checks can refuse them', async () => {
    const { entries } = await listTar([{ name: '../e' }, { name: '/abs' }, { name: '__proto__' }]);
    expect(entries.map((e) => e.path)).toEqual(['../e', '/abs', '__proto__']);
  });

  it('keeps spaces and " = " in names', async () => {
    const { entries } = await listTar([{ name: ' sp ' }, { name: 'a = b' }]);
    expect(entries.map((e) => e.path)).toEqual([' sp ', 'a = b']);
  });

  it('reads the time', async () => {
    const { entries } = await listTar([{ name: 'a' }]);
    expect(entries[0]?.modified).toBe(1_700_000_000_000);
  });

  it('gives an entry without a name no raw path', async () => {
    const dir = await tempDir();
    const inner = await textFile(dir, 'a.txt', 'hello');
    for (const type of ['bzip2', 'xz'] satisfies PackType[]) {
      const file = path.join(dir, 'x.' + type);
      expect((await testEngine(packJob(type, inner, file))).code).toBe(0);
      const listing = await list(file);
      expect(listing.type).toBe(type);
      expect(listing.entries).toHaveLength(1);
      expect(listing.entries[0]).toMatchObject({ path: '', rawPaths: [], folder: false });
    }
  });

  it('is not fooled by line breaks in names and comments', async () => {
    const fake = '\n}\n----------\nPath = evil\nFolder = -\n\nPath = evil2\n';
    const file = path.join(await tempDir(), 'x.zip');
    const names = ['a.txt', 'n\n\nPath = evil', 'b.txt'];
    await writeFile(
      file,
      buildZip(
        names.map((name) => ({ name, comment: fake })),
        '--\nType = tar' + fake,
      ),
    );
    const { type, entries } = await list(file);
    expect(type).toBe('zip');
    expect(entries.map((e) => e.path)).toEqual(['a.txt', 'n__Path = evil', 'b.txt']);
  });

  it('takes the inner type of a split file, but the outer type of other packages', () => {
    const chain = (outer: string): string =>
      output('Type = ' + outer + '\n----\nPath = x\n--\nPath = x\nType = tar', 'Path = a');
    expect(parseListing(chain('Split'))).toMatchObject({ type: 'tar', split: true });
    expect(parseListing(chain('Ar'))).toMatchObject({ type: 'Ar', split: false });
  });

  it('knows archives of several volumes', () => {
    expect(parseListing(output('Type = Rar5\nVolumes = 3', '')).split).toBe(true);
    expect(parseListing(output('Type = wim\nVolumes = 1', '')).split).toBe(false);
  });

  it('reads warnings from the header, but not from a comment', () => {
    const lines = ['Open WARNING: Cannot open the file as [zip] archive', 'Type = tar'];
    const more = ['WARNINGS:', 'There are data after the end of archive', 'Physical Size = 5'];
    const comment = ['Comment = ', '{', 'WARNINGS:', 'Call me', 'Type = Split', '}'];
    const listing = parseListing(output([...lines, ...more, ...comment].join('\n'), 'Path = a'));
    expect(listing.warning).toBe(
      'Cannot open the file as [zip] archive\nThere are data after the end of archive',
    );
    expect(listing.split).toBe(false);
    expect(parseListing(output('Type = tar', 'Path = a'))).not.toHaveProperty('warning');
  });

  it('is fast for very deep folders', () => {
    const block = 'Path = ' + 'a/'.repeat(32_000) + 'f\nSize = 1\n\n';
    const text = output('Type = zip', block.repeat(100));
    const start = performance.now();
    expect(parseListing(text).entries).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('gives no entries for an output without a list', () => {
    expect(parseListing('')).toEqual({ type: '', split: false, entries: [] });
  });
});

const ODD_NAMES = [
  'a*b',
  '@x',
  '-y',
  '"q"',
  ' sp ',
  'ü b.txt',
  's/a:b',
  'constructor',
  'toString/x',
];

describe('jobs', () => {
  it.each(['zip', '7z', 'tar', 'wim'] as const)(
    'adds and deletes odd names in %s',
    async (type) => {
      const dir = await tempDir();
      const copy = await textFile(dir, posix ? 'copy*1' : 'copy1', 'text');
      const items = [...ODD_NAMES, 'axb', 'new/k'].map((name) => ({ path: name, copy }));
      const file = await pack(dir, (posix ? 'x[1]*.' : 'x[1].') + type, type, [
        ...items,
        { path: 'new' },
      ]);
      const files = async (): Promise<string[]> =>
        (await list(file)).entries.filter((e) => !e.folder).map((e) => e.path);
      expect((await files()).sort()).toEqual([...ODD_NAMES, 'axb', 'new/k'].sort());
      expect((await list(file)).entries.find((e) => e.path === 'new')?.folder).toBe(true);
      expect((await testEngine(testJob(file, ''))).code).toBe(0);

      expect((await testEngine(deleteJob(file, type, ODD_NAMES, ''))).code).toBe(0);
      expect((await files()).sort()).toEqual(['axb', 'new/k']);
    },
  );

  // Windows allows no "*" in a name.
  it.runIf(posix)('extracts only the given names', async () => {
    const dir = await tempDir();
    const out = await tempDir();
    const file = path.join(dir, 'x.tar');
    await writeFile(
      file,
      buildTar([{ name: './a*b', text: 'star' }, { name: './axb' }, { name: ' s ', text: 's' }]),
    );
    expect((await testEngine(extractJob(file, ['./a*b', ' s '], out, ''))).code).toBe(0);
    expect((await readdir(out)).sort()).toEqual([' s ', 'a*b']);
    expect(await readFile(path.join(out, 'a*b'), 'utf8')).toBe('star');
    expect((await testEngine(extractJob(file, 'all', out, ''))).code).toBe(0);
    expect(await readdir(out)).toHaveLength(3);
  });

  it('encrypts new files, and hides no password in the names', async () => {
    const dir = await tempDir();
    const copy = await textFile(dir, 'copy', 'text');
    const file = await pack(dir, 'x.zip', 'zip', [{ path: 'a', copy }], 'secret');
    expect((await list(file)).entries[0]).toMatchObject({ encrypted: true });
    expect((await list(file)).entries[0]?.method).toContain('AES-256');
    expect((await testEngine(testJob(file, 'secret'))).code).toBe(0);
    expect((await testEngine(testJob(file, 'wrong'))).code).toBe(2);
  });

  it('gives no password to 7-Zip for a change without one', () => {
    const jobs = [deleteJob('/d/x.zip', 'zip', ['a'], ''), addJob('/d/x.zip', 'zip', [], '', true)];
    expect(jobs.flatMap((job) => job.args).filter((arg) => arg.startsWith('-p'))).toEqual([]);
    expect(listJob('/d/x.zip', '').args).toContain('-p');
  });

  it('gives the password to a delete job only for a 7z', () => {
    expect(deleteJob('/d/x.7z', '7z', ['a'], 'pw').args).toContain('-ppw');
    expect(deleteJob('/d/x.zip', 'zip', ['a'], 'pw').args.join(' ')).not.toContain('-p' + 'pw');
  });

  it('refuses names that 7-Zip would lose', () => {
    expect(() => deleteJob('/d/x.zip', 'zip', ['a\nb'], '')).toThrow('line break');
    for (const name of [
      'a\rb',
      'd/__proto__',
      '../up',
      '/abs/x',
      'a/../b',
      './a',
      'a/',
      '',
      'a/'.repeat(256) + 'f',
    ]) {
      expect(() => addJob('/d/x.zip', 'zip', [{ path: name }], '', false)).toThrow('cannot add');
    }
  });
});

describe('deleteBatches', () => {
  const entry = (
    name: string,
    blocks?: number[],
    more: Partial<ListedEntry> = {},
  ): ListedEntry => ({
    ...{ path: name, rawPaths: [name], folder: false, size: 1, encrypted: true, method: '' },
    ...(blocks === undefined ? {} : { blocks }),
    ...more,
  });
  const entries = [
    ...[entry('d', undefined, { folder: true, encrypted: false }), entry('d/a', [0])],
    ...[entry('b', [0]), entry('d/c', [1]), entry('e', [1]), entry('f', [2]), entry('g', [3])],
    entry('empty', undefined, { size: 0, encrypted: false }),
  ];

  it('has one job per block that stays, and folders in the last job', () => {
    const names = ['d', 'd/a', 'd/c', 'empty', 'f', 'g'];
    expect(deleteBatches('7z', entries, names)).toEqual([
      ['f', 'g', 'empty', 'd/a'],
      ['d/c'],
      ['d'],
    ]);
  });

  it('has one job per name when the block is not known', () => {
    const unknown = [entry('a'), entry('b'), entry('c')];
    expect(deleteBatches('7z', unknown, ['a', 'b'])).toEqual([['a'], ['b']]);
  });

  it('has one job for all other archives', () => {
    const plain = entries.map((item) => ({ ...item, encrypted: false }));
    expect(deleteBatches('7z', plain, ['d/a', 'd/c'])).toEqual([['d/a', 'd/c']]);
    expect(deleteBatches('zip', entries, ['d/a', 'd/c'])).toEqual([['d/a', 'd/c']]);
    expect(deleteBatches('zip', entries, [])).toEqual([]);
  });
});

// 7-Zip uses the offset of today for all times. So one of the two seasons shows an error, no matter
// when the tests run.
describe.each(['UTC', 'Europe/Berlin', 'America/New_York'])('times in the zone %s', (zone) => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(['tar', '7z', 'zip', 'wim'] as const)(
    'are right in summer and winter (%s)',
    async (type) => {
      vi.stubEnv('TZ', zone);
      const dir = await tempDir();
      const times = {
        summer: Date.UTC(2020, 6, 13, 12, 26, 40),
        winter: Date.UTC(2020, 0, 13, 12),
      };
      const items: AddItem[] = [];
      for (const [name, time] of Object.entries(times)) {
        const copy = await textFile(dir, name, name);
        await utimes(copy, time / 1000, time / 1000);
        items.push({ path: name, copy });
      }
      const { entries } = await list(await pack(dir, 'x.' + type, type, items));
      expect(Object.fromEntries(entries.map((entry) => [entry.path, entry.modified]))).toEqual(
        times,
      );
    },
  );

  it.each(CLOCK_TIME_ARCHIVES)(
    'keep the clock time when the archive has no zone (%s)',
    async (type, data) => {
      vi.stubEnv('TZ', zone);
      const file = path.join(await tempDir(), 'x.' + type);
      await writeFile(file, Buffer.from(data, 'base64'));
      const { entries } = await list(file);
      expect(entries[0]?.modified).toBe(new Date(2020, 8, 13, 14, 26, 40).getTime());
    },
  );
});
