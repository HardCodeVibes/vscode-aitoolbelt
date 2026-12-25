// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createCipheriv, createHmac, pbkdf2Sync } from 'node:crypto';
import {
  chmod,
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';
import process from 'node:process';
import { crc32 } from 'node:zlib';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { addJob, listJob, packJob } from '../src/archives/commands';
import { CanceledError, type Engine } from '../src/archives/engine/client';
import type { SevenZipResult } from '../src/archives/engine/core';
import { extractContent, extractContents } from '../src/archives/extract';
import type { PackType, WriteType } from '../src/archives/formats';
import type { ListedEntry } from '../src/archives/listing';
import { ArchiveModel } from '../src/archives/model';
import { ArchiveError, type OpenedArchive, openArchive } from '../src/archives/reader';
import { SaveCheckError, type SaveRequest, saveArchive } from '../src/archives/save';
import { checkEntries, expectEntries, fitPlan } from '../src/archives/saveCheck';
import { type TarEntry, buildTar, paxRecord, tempDir, testEngine } from './helpers/sevenZip';

const disk = vi.hoisted(() => ({
  /** Runs before each rename. It can throw. */
  beforeRename: undefined as ((to: string) => void | Promise<void>) | undefined,
}));

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      await disk.beforeRename?.(to);
      await fs.rename(from, to);
    },
  };
});

function onRename(action: (to: string) => void | Promise<void>): void {
  disk.beforeRename = action;
  onTestFinished(() => {
    disk.beforeRename = undefined;
  });
}

const posix = process.platform !== 'win32';
const isRoot = process.getuid?.() === 0;
const PACK_TYPES: Record<string, PackType> = { gz: 'gzip', bz2: 'bzip2', xz: 'xz' };

async function write(name: string, data: string | Uint8Array): Promise<string> {
  const file = path.join(await tempDir(), name);
  await writeFile(file, data);
  return file;
}

function zipCrypto(data: Buffer, password: string, crc: number): Buffer {
  const step = (old: number, byte: number): number => ~crc32(Buffer.from([byte]), ~old >>> 0);
  let [key0, key1, key2] = [0x12345678, 0x23456789, 0x34567890];
  const update = (byte: number): void => {
    key0 = step(key0, byte);
    key1 = (Math.imul(key1 + (key0 & 0xff), 134775813) + 1) | 0;
    key2 = step(key2, key1 >>> 24);
  };
  Buffer.from(password).forEach(update);
  const start = Buffer.alloc(12);
  start[11] = crc >>> 24;
  return Buffer.concat([start, data]).map((byte) => {
    const mask = (key2 & 0xffff) | 2;
    update(byte);
    return byte ^ (Math.imul(mask, mask ^ 1) >>> 8);
  }) as Buffer;
}

/** Only for texts up to 16 bytes. */
function zipAes(data: Buffer, password: string): Buffer {
  const salt = Buffer.alloc(16, 7);
  const keys = pbkdf2Sync(password, salt, 1000, 66, 'sha1');
  const counter = Buffer.alloc(16);
  counter[0] = 1;
  const mask = createCipheriv('aes-256-ecb', keys.subarray(0, 32), null).update(counter);
  const secret = data.map((byte, index) => byte ^ (mask[index] ?? 0));
  const mac = createHmac('sha1', keys.subarray(32, 64)).update(secret).digest().subarray(0, 10);
  return Buffer.concat([salt, keys.subarray(64), secret, mac]);
}

/** 7-Zip itself cannot create such a file here when the password is not ASCII. */
function encryptedZip(
  texts: Record<string, string>,
  password: string,
  method: 'ZipCrypto' | 'AES',
): Buffer {
  const isAes = method === 'AES';
  const files: Buffer[] = [];
  const list: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(texts)) {
    const data = Buffer.from(text);
    const crc = crc32(data);
    const secret = isAes ? zipAes(data, password) : zipCrypto(data, password, crc);
    // AE-1 with AES-256. The content is stored.
    const extra = isAes ? Buffer.from([0x01, 0x99, 7, 0, 1, 0, 0x41, 0x45, 3, 0, 0]) : Buffer.of();
    const common = Buffer.alloc(26);
    common.writeUInt16LE(isAes ? 51 : 20, 0);
    common.writeUInt16LE(1, 2);
    common.writeUInt16LE(isAes ? 99 : 0, 4);
    common.writeUInt16LE(0x21, 8);
    common.writeUInt32LE(crc, 10);
    common.writeUInt32LE(secret.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(Buffer.byteLength(name), 22);
    common.writeUInt16LE(extra.length, 24);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(offset, 10);
    const file = [Buffer.from('PK\x03\x04'), common, Buffer.from(name), extra, secret];
    files.push(...file);
    list.push(Buffer.from('PK\x01\x02\x14\x00'), common, place, Buffer.from(name), extra);
    offset += Buffer.concat(file).length;
  }
  const end = Buffer.alloc(18);
  const count = Object.keys(texts).length;
  end.writeUInt16LE(count, 4);
  end.writeUInt16LE(count, 6);
  end.writeUInt32LE(Buffer.concat(list).length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...files, ...list, Buffer.from('PK\x05\x06'), end]);
}

interface PackOptions {
  type?: WriteType;
  password?: string;
  args?: string[];
}

/** Packs texts. The names "x.tar.gz" and similar give a packed tar. */
async function pack(
  name: string,
  texts: Record<string, string>,
  { type, password = '', args = [] }: PackOptions = {},
): Promise<string> {
  const file = path.join(await tempDir(), name);
  const [inner = '', packType] = name.split(/\.(?=gz$|bz2$|xz$)/);
  const items = await Promise.all(
    Object.entries(texts).map(async ([entry, text]) => ({
      path: entry,
      copy: await write('copy', text),
    })),
  );
  const listed = packType === undefined ? file : path.join(await tempDir(), inner);
  const listedType = type ?? (inner.split('.').at(-1) as WriteType);
  const job = addJob(listed, listedType, items, password, true);
  expect((await testEngine({ ...job, args: [...job.args, ...args] })).code).toBe(0);
  if (packType !== undefined) {
    const outer = packJob(PACK_TYPES[packType] ?? 'gzip', listed, file);
    expect((await testEngine(outer)).code).toBe(0);
  }
  return file;
}

interface Opened {
  archive: OpenedArchive;
  model: ArchiveModel;
  workDir: string;
}

async function open(file: string, password = ''): Promise<Opened> {
  const workDir = await tempDir();
  const archive = await openArchive(testEngine, { file, workDir, password });
  return { archive, workDir, model: new ArchiveModel(archive.entries) };
}

const noQuestion = (): Promise<boolean> => Promise.reject(new Error('There must be no question.'));

const request = (opened: Opened, more: Partial<SaveRequest> = {}): SaveRequest => ({
  ...{ engine: testEngine, ...opened, target: opened.archive.file, password: '' },
  ...{ onChangedOnDisk: noQuestion, onCannotKeep: noQuestion },
  ...more,
});

/** Saves to the archive itself and goes on with the new list, like the editor. */
async function save(opened: Opened, more: Partial<SaveRequest> = {}): Promise<OpenedArchive> {
  const archive = await saveArchive(request(opened, more));
  opened.archive = archive;
  return archive;
}

async function addTexts(model: ArchiveModel, texts: Record<string, string>) {
  const files = await Promise.all(
    Object.entries(texts).map(async ([entry, text]) => ({
      ...{ path: entry, copy: await write('new', text) },
      ...{ size: Buffer.byteLength(text), modified: 1_700_000_000_000 },
    })),
  );
  return model.addFiles(files);
}

async function readText(archive: OpenedArchive, rawPath: string, password = ''): Promise<string> {
  const outFile = path.join(await tempDir(), 'out');
  await extractContent({ engine: testEngine, archive, rawPath, outFile, password });
  return readFile(outFile, 'utf8');
}

/** The texts of all files, read again from the disk. */
async function textsOf(file: string, password = ''): Promise<Record<string, string>> {
  const { archive } = await open(file, password);
  const texts: Record<string, string> = {};
  for (const entry of archive.entries.filter(({ folder }) => !folder)) {
    expect(entry.rawPaths).toHaveLength(1);
    texts[entry.path] = await readText(archive, entry.rawPaths[0] ?? '', password);
  }
  return texts;
}

const failure = (saving: Promise<unknown>): Promise<unknown> =>
  saving.then(
    () => undefined,
    (error: unknown) => error,
  );

/** Runs a save that must fail, and checks that nothing changed. */
async function expectUnchanged(opened: Opened, more: Partial<SaveRequest> = {}): Promise<unknown> {
  const { archive, model, workDir } = opened;
  const folder = path.dirname(archive.file);
  const before = {
    data: await readFile(archive.file),
    names: await readdir(folder),
    work: await readdir(workDir),
    backup: model.toBackup(),
  };
  const error = await failure(saveArchive(request(opened, more)));
  expect(error).toBeInstanceOf(Error);
  expect(before.data.equals(await readFile(archive.file))).toBe(true);
  expect(await readdir(folder)).toEqual(before.names);
  expect(await readdir(workDir)).toEqual(before.work);
  expect(model.toBackup()).toEqual(before.backup);
  expect(model.dirty).toBe(true);
  return error;
}

/** Replaces the result of the 7-Zip command "name", or does something else before it. */
const intercept =
  (name: string, action: () => SevenZipResult | undefined | Promise<undefined>): Engine =>
  async (job, options) =>
    (job.args[0] === name ? await action() : undefined) ?? testEngine(job, options);

const RESULT: SevenZipResult = { code: 0, stdout: '', stderr: '' };

const ALL = ['a.zip', 'a.7z', 'a.tar', 'a.wim', 'a.tar.gz', 'a.tar.bz2', 'a.tar.xz'];

describe.each(ALL)('%s', (name) => {
  it('adds, replaces and deletes', async () => {
    const file = await pack(name, { 'd/old.txt': 'old', 'd/keep.txt': 'keep', b: 'b', gone: 'x' });
    const opened = await open(file);
    const { model } = opened;
    await addTexts(model, { 'new/n.txt': 'new', b: 'other b' });
    model.addFiles([], ['empty']);
    model.remove(['d/old.txt', 'gone']);
    const percents: number[] = [];
    const saved = await save(opened, { onProgress: (percent) => percents.push(percent) });
    expect(model.dirty).toBe(false);
    expect(model.node('empty')).toMatchObject({ kind: 'folder' });
    expect(await textsOf(file)).toEqual({ 'd/keep.txt': 'keep', b: 'other b', 'new/n.txt': 'new' });
    expect(saved).toEqual({
      ...(await openArchive(testEngine, { file, workDir: await tempDir(), password: '' })),
      listedFile: saved.listedFile,
    });
    expect(await readText(saved, 'b')).toBe('other b');
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents.at(-1)).toBeLessThanOrEqual(100);
    expect(await readdir(path.dirname(file))).toEqual([name]);
  });

  it('keeps odd names', async () => {
    const odd = { 'a*b': '1', '@x': '2', '-y': '3', 'ü b.txt': '4', ' s ': '5', 'q/a?': '6' };
    const file = await pack(name, { ...odd, axb: 'stays', 'a b': 'stays too' });
    const opened = await open(file);
    await addTexts(opened.model, { 'n*w': '7', '@new': '8', '-new': '9', '@x': 'x2' });
    opened.model.remove(['a*b', '-y', ' s ']);
    await save(opened);
    expect(await textsOf(file)).toEqual({
      ...{ '@x': 'x2', 'ü b.txt': '4', 'q/a?': '6', axb: 'stays', 'a b': 'stays too' },
      ...{ 'n*w': '7', '@new': '8', '-new': '9' },
    });
  });

  it('can delete everything and add again', async () => {
    const file = await pack(name, { 'd/a': 'a', b: 'b' });
    const opened = await open(file);
    opened.model.remove(['d', 'b']);
    expect((await save(opened)).entries).toEqual([]);
    await addTexts(opened.model, { c: 'c' });
    await save(opened);
    expect(await textsOf(file)).toEqual({ c: 'c' });
  });
});

describe('names', () => {
  it.each(['x.tar', 'x.tar.gz'])('keeps names with ./ in %s', async (name) => {
    const tar = buildTar([
      { name: './', folder: true },
      ...['a', 'b', 'd/c', 'd/e'].map((entry) => ({ name: './' + entry, text: entry })),
    ]);
    const file = path.join(await tempDir(), name);
    await writeFile(name === 'x.tar' ? file : path.join(await tempDir(), 'x.tar'), tar);
    if (name !== 'x.tar') {
      expect((await testEngine(packJob('gzip', await write('x.tar', tar), file))).code).toBe(0);
    }
    const opened = await open(file);
    await addTexts(opened.model, { a: 'a2', n: 'n' });
    opened.model.remove(['d/c']);
    await save(opened);
    const { archive } = await open(file);
    const raw = archive.entries.filter(({ folder }) => !folder).flatMap(({ rawPaths }) => rawPaths);
    expect(raw.sort()).toEqual(['./b', './d/e', 'a', 'n']);
    expect(await textsOf(file)).toEqual({ a: 'a2', b: 'b', 'd/e': 'd/e', n: 'n' });
  });

  it.each(['x.docx', 'noext', '.zip', 'a b@-ü.jar'])('writes the zip %s', async (name) => {
    const made = await pack('a.zip', { a: 'a', b: 'b' });
    const file = await write(name, await readFile(made));
    const opened = await open(file);
    await addTexts(opened.model, { c: 'c' });
    opened.model.remove(['a']);
    await save(opened);
    expect(await textsOf(file)).toEqual({ b: 'b', c: 'c' });
    expect(await readdir(path.dirname(file))).toEqual([name]);
  });

  it('writes a tgz whose name says nothing about the tar inside', async () => {
    const outFile = path.join(await tempDir(), 'data.gz');
    const inner = await write('data.tar', buildTar([{ name: 'a', text: 'a' }]));
    expect((await testEngine(packJob('gzip', inner, outFile))).code).toBe(0);
    const opened = await open(outFile);
    expect(opened.archive.packedIn).toBe('gzip');
    await addTexts(opened.model, { b: 'b' });
    await save(opened);
    expect(await textsOf(outFile)).toEqual({ a: 'a', b: 'b' });
  });

  it('deletes both entries with the same name', async () => {
    const tar = [
      { name: 'x', text: 'one' },
      { name: './x', text: 'two' },
      { name: 'x', text: 'three' },
      { name: 'y', text: 'y' },
    ];
    const file = await write('x.tar', buildTar(tar));
    const opened = await open(file);
    opened.model.remove(['x']);
    await save(opened);
    expect(await textsOf(file)).toEqual({ y: 'y' });
  });

  it('keeps a file that has the same path as a folder', async () => {
    const tar = [
      { name: 'x', text: 'hidden' },
      { name: 'x/a', text: 'a' },
      { name: 'y', text: 'y' },
    ];
    const file = await write('x.tar', buildTar(tar));
    const opened = await open(file);
    opened.model.remove(['y']);
    await save(opened);
    expect((await open(file)).archive.entries.map((entry) => entry.path)).toEqual(['x', 'x/a']);
  });

  it('keeps links in the archive', async () => {
    const tar: TarEntry[] = [
      { name: 'x', text: 'x' },
      { name: 's', link: 'x' },
      { name: 'z', hardLink: 'x' },
      { name: 'y', text: 'y' },
    ];
    const file = await write('x.tar', buildTar(tar));
    const opened = await open(file);
    opened.model.remove(['y']);
    await save(opened);
    const links = (await open(file)).archive.entries.map(({ path: name, link: to }) => [name, to]);
    expect(new Map(links as [string, unknown][])).toEqual(
      new Map<string, unknown>([
        ['x', undefined],
        ['s', { kind: 'symbolic', target: 'x' }],
        ['z', { kind: 'hard', target: 'x' }],
      ]),
    );
  });

  // 7-Zip sorts a tar by name.
  it.each(['', 'text'])('refuses to move a hard link before its target ("%s")', async (text) => {
    const tar: TarEntry[] = [
      { name: 'x', text },
      { name: 'h', hardLink: 'x' },
      { name: 'y', text: 'y' },
    ];
    const opened = await open(await write('x.tar', buildTar(tar)));
    opened.model.remove(['y']);
    expect(opened.archive.readOnly).toBe('hardLinks');
    expect(await expectUnchanged(opened)).toMatchObject({ code: 'failed' });
    // The check of the new list finds it too.
    delete opened.archive.readOnly;
    expect(await expectUnchanged(opened)).toBeInstanceOf(SaveCheckError);
  });

  it('refuses another order of files with the same path', async () => {
    const tar = [
      { name: 'x', text: 'one' },
      { name: './x', text: 'two' },
      { name: 'y', text: 'y' },
    ];
    const opened = await open(await write('x.tar', buildTar(tar)));
    opened.model.remove(['y']);
    expect(await expectUnchanged(opened)).toBeInstanceOf(SaveCheckError);
  });

  it('keeps the order of files with the same name', async () => {
    const tar = [
      ...['one', 'two', 'six'].map((text) => ({ name: 'x', text })),
      { name: 'y', text: 'y' },
    ];
    const file = await write('x.tar', buildTar(tar));
    const opened = await open(file);
    opened.model.remove(['y']);
    await save(opened);
    await addTexts(opened.model, { n: 'n' });
    await save(opened);
    const data = (await readFile(file)).toString('latin1');
    const places = ['one', 'two', 'six'].map((text) => data.indexOf(text));
    expect(places[0]).toBeGreaterThan(0);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });
});

describe('the original stays the same', () => {
  const start = async (name = 'a.zip'): Promise<Opened> => {
    const opened = await open(await pack(name, { a: 'a', b: 'b', c: 'c' }));
    await addTexts(opened.model, { n: 'n', a: 'a2' });
    opened.model.remove(['b']);
    return opened;
  };

  it.each(
    ['d', 'a', 't', 'l', 'x'].flatMap((command) => [
      [command, 'a.zip'],
      [command, 'a.tar.gz'],
    ]),
  )('when the engine fails in "%s" for %s', async (command, name) => {
    const opened = await start(name);
    for (const code of [1, 2, 'aborted'] as const) {
      // "l" and "x" accept the code 1.
      if (code === 1 && ['l', 'x'].includes(command)) {
        continue;
      }
      const engine = intercept(command, () => ({ ...RESULT, code }));
      const error = await expectUnchanged(opened, {
        engine,
        onCannotKeep: () => Promise.resolve(false),
      });
      expect(error instanceof ArchiveError || error instanceof CanceledError).toBe(true);
    }
    const engine = intercept(command, () => {
      throw new Error('crash with -psecret');
    });
    const error = await expectUnchanged(opened, { engine, password: 'secret' });
    expect(error).toMatchObject({ code: 'failed', message: 'crash with -p***' });
  });

  it('when 7-Zip did not delete', async () => {
    const engine = intercept('d', () => RESULT);
    const error = await expectUnchanged(await start(), { engine });
    expect(error).toBeInstanceOf(SaveCheckError);
  });

  it('when 7-Zip did not add', async () => {
    const engine = intercept('a', () => RESULT);
    const error = await expectUnchanged(await start(), { engine });
    expect(error).toBeInstanceOf(SaveCheckError);
  });

  it('when a copy has another size than the model says', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    const copy = await write('copy', 'cut');
    opened.model.addFiles([{ path: 'n', copy, size: 30, modified: 1 }]);
    expect(await expectUnchanged(opened)).toBeInstanceOf(SaveCheckError);
  });

  it('when a copy is missing', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    opened.model.addFiles([{ path: 'n', copy: '/nothing/here', size: 3, modified: 1 }]);
    expect(await expectUnchanged(opened)).toMatchObject({ code: 'failed' });
  });

  it.each(['a.zip', 'a.tar.gz'])('after cancel in each step (%s)', async (name) => {
    const opened = await start(name);
    let jobs = 0;
    await saveArchive(
      request(opened, {
        target: path.join(await tempDir(), 'other'),
        engine: (job, options) => {
          jobs += 1;
          return testEngine(job, options);
        },
      }),
    );
    expect(jobs).toBeGreaterThan(3);
    // A normal save has one more job: it keeps old content.
    for (let stop = 1; stop <= jobs + 1; stop += 1) {
      const controller = new AbortController();
      let count = 0;
      const engine: Engine = async (job, options) => {
        count += 1;
        if (count === stop) {
          // Like a Worker that was stopped: a part of a file stays.
          const guest = job.args.find((arg) => arg.startsWith('/archive/'));
          const host = job.mounts.find((mount) => mount.guest === '/archive')?.host ?? '';
          if (guest !== undefined && host.includes('.aitoolbelt-save-')) {
            await writeFile(path.join(host, path.basename(guest) + '.tmp'), 'part');
          }
          controller.abort();
          throw new CanceledError();
        }
        return testEngine(job, options);
      };
      const { signal } = controller;
      expect(await expectUnchanged(opened, { engine, signal })).toBeInstanceOf(CanceledError);
      expect(count).toBe(stop);
    }
  });

  it('after a cancel directly before the replace', async () => {
    const opened = await start();
    const controller = new AbortController();
    onRename((to) => {
      if (to === opened.archive.file) {
        controller.abort();
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      }
    });
    const error = await expectUnchanged(opened, { signal: controller.signal });
    expect(error).toBeInstanceOf(CanceledError);
  });

  it('but a cancel after the replace is too late', async () => {
    const opened = await start();
    const controller = new AbortController();
    onRename((to) => {
      if (to === opened.archive.file) {
        controller.abort();
      }
    });
    await save(opened, { signal: controller.signal });
    expect(opened.model.dirty).toBe(false);
    expect(await textsOf(opened.archive.file)).toEqual({ a: 'a2', c: 'c', n: 'n' });
  });

  it('when the disk is full', async () => {
    const opened = await start();
    const freeSpace = () => Promise.resolve(10);
    expect(await expectUnchanged(opened, { freeSpace })).toMatchObject({ code: 'noSpace' });
  });

  it.each(['a.zip', 'a.tar.gz'])('when the disk gets full while 7-Zip works (%s)', async (name) => {
    const opened = await start(name);
    let free = Infinity;
    const engine = intercept('a', () => {
      free = 1000;
      return { ...RESULT, code: 'aborted' };
    });
    const error = await expectUnchanged(opened, { engine, freeSpace: () => Promise.resolve(free) });
    expect(error).toMatchObject({ code: 'noSpace' });
  });

  it('when the model changed while the save was running', async () => {
    const opened = await start();
    const { archive, model } = opened;
    const before = await readFile(archive.file);
    const engine = intercept('t', async () => {
      await addTexts(model, { late: 'late' });
      return undefined;
    });
    const error = await failure(saveArchive(request(opened, { engine })));
    expect(error).toMatchObject({ code: 'failed' });
    expect(before.equals(await readFile(archive.file))).toBe(true);
    expect(model.node('late')).toBeDefined();
  });

  it('when the archive has a warning', async () => {
    const opened = await start();
    opened.archive = { ...opened.archive, warning: 'There are data after the end of archive' };
    expect(await expectUnchanged(opened)).toMatchObject({ code: 'failed' });
    const target = path.join(await tempDir(), 'other.zip');
    expect(await expectUnchanged(opened, { target })).toMatchObject({ code: 'failed' });
    expect(await readdir(path.dirname(target))).toEqual([]);
  });

  it('when the type cannot be written', async () => {
    const opened = await start();
    opened.archive = { ...opened.archive, type: 'Rar5' };
    expect(await expectUnchanged(opened)).toMatchObject({ code: 'failed' });
  });

  it.runIf(posix && !isRoot)('when the file is write-protected', async () => {
    const opened = await start();
    await chmod(opened.archive.file, 0o444);
    expect(await expectUnchanged(opened)).toMatchObject({ code: 'failed' });
  });
});

describe('the replace', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('tries again after %s', async (code) => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    opened.model.remove(['a']);
    let count = 0;
    onRename((to) => {
      if (to === opened.archive.file && ++count < 3) {
        throw Object.assign(new Error(code), { code });
      }
    });
    await save(opened);
    expect(count).toBe(3);
    expect(opened.model.dirty).toBe(false);
  });

  /** The first rename fails, and another program writes in this moment. */
  const writeDuringRename = (place: string, data: string | Uint8Array): void => {
    let count = 0;
    onRename(async (to) => {
      if (to === place && ++count === 1) {
        await writeFile(place, data);
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      }
    });
  };

  it('asks when another program writes while the file is locked', async () => {
    const opened = await open(await pack('a.zip', { a: 'a', b: 'b' }));
    opened.model.remove(['a']);
    const { file } = opened.archive;
    const other = await readFile(await pack('a.zip', { a: 'a', b: 'b', other: 'other' }));
    writeDuringRename(file, other);
    const onChangedOnDisk = vi.fn(() => Promise.resolve(false));
    const error = await failure(saveArchive(request(opened, { onChangedOnDisk })));
    expect(error).toBeInstanceOf(CanceledError);
    expect(other.equals(await readFile(file))).toBe(true);
    expect(opened.model.dirty).toBe(true);
    onChangedOnDisk.mockResolvedValue(true);
    await save(opened, { onChangedOnDisk });
    expect(await textsOf(file)).toEqual({ b: 'b', other: 'other' });
  });

  it('asks when another program writes the file of Save As', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    await addTexts(opened.model, { n: 'n' });
    const target = await write('old.zip', 'old');
    writeDuringRename(target, 'of another program');
    const onChangedOnDisk = vi.fn(() => Promise.resolve(false));
    const error = await failure(saveArchive(request(opened, { target, onChangedOnDisk })));
    expect(error).toBeInstanceOf(CanceledError);
    expect(await readFile(target, 'utf8')).toBe('of another program');
    expect(onChangedOnDisk).toHaveBeenCalledTimes(1);
    writeDuringRename(target, 'again');
    onChangedOnDisk.mockResolvedValue(true);
    await saveArchive(request(opened, { target, onChangedOnDisk }));
    expect(onChangedOnDisk).toHaveBeenCalledTimes(2);
    expect(await textsOf(target)).toEqual({ a: 'a', n: 'n' });
  });

  it('asks when the file of Save As appears during the save', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    await addTexts(opened.model, { n: 'n' });
    const target = path.join(await tempDir(), 'new.zip');
    const engine = intercept('t', async () => {
      await writeFile(target, 'of another program');
      return undefined;
    });
    const onChangedOnDisk = () => Promise.resolve(false);
    const error = await failure(saveArchive(request(opened, { target, engine, onChangedOnDisk })));
    expect(error).toBeInstanceOf(CanceledError);
    expect(await readFile(target, 'utf8')).toBe('of another program');
  });

  it.runIf(posix)('refuses a broken link as target', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    await addTexts(opened.model, { n: 'n' });
    const target = path.join(await tempDir(), 'l.zip');
    await symlink('missing', target);
    expect(await expectUnchanged(opened, { target })).toMatchObject({ code: 'failed' });
    expect((await lstat(target)).isSymbolicLink()).toBe(true);
  });

  it.runIf(posix)('works in a folder that only the user can open', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    await addTexts(opened.model, { n: 'n' });
    const modes: number[] = [];
    const engine: Engine = async (job, options) => {
      const host = job.mounts.find((mount) => mount.guest === '/archive')?.host ?? '';
      if (path.basename(host).startsWith('.aitoolbelt-save-')) {
        expect(path.dirname(host)).toBe(path.dirname(opened.archive.file));
        modes.push((await stat(host)).mode & 0o777);
      }
      return testEngine(job, options);
    };
    await save(opened, { engine });
    expect(modes.length).toBeGreaterThan(1);
    expect(new Set(modes)).toEqual(new Set([0o700]));
  });

  it('fails when the file stays locked', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    opened.model.remove(['a']);
    onRename((to) => {
      if (to === opened.archive.file) {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      }
    });
    expect(await expectUnchanged(opened)).toMatchObject({ code: 'failed' });
  });

  it.runIf(posix)('keeps the file mode and the link', async () => {
    const file = await pack('a.zip', { a: 'a' });
    await chmod(file, 0o640);
    const place = path.join(await tempDir(), 'link.zip');
    await symlink(file, place);
    const opened = await open(place);
    await addTexts(opened.model, { b: 'b' });
    const saved = await save(opened);
    expect(saved).toMatchObject({ file: place, listedFile: file });
    expect((await lstat(place)).isSymbolicLink()).toBe(true);
    expect((await stat(file)).mode & 0o777).toBe(0o640);
    expect(await textsOf(file)).toEqual({ a: 'a', b: 'b' });
    expect(await readdir(path.dirname(place))).toEqual(['link.zip']);
  });
});

describe('the file changed on disk', () => {
  const start = async (name = 'a.zip'): Promise<Opened> => {
    const opened = await open(await pack(name, { 'd/a': 'a', b: 'b' }));
    await addTexts(opened.model, { n: 'n' });
    opened.model.remove(['d']);
    return opened;
  };
  const touch = (file: string): Promise<void> => utimes(file, 1000, 1000);

  it('asks before the save', async () => {
    const opened = await start();
    await touch(opened.archive.file);
    const onChangedOnDisk = vi.fn(() => Promise.resolve(false));
    expect(await expectUnchanged(opened, { onChangedOnDisk })).toBeInstanceOf(CanceledError);
    onChangedOnDisk.mockResolvedValue(true);
    await save(opened, { onChangedOnDisk });
    expect(onChangedOnDisk).toHaveBeenCalledTimes(2);
    expect(await textsOf(opened.archive.file)).toEqual({ b: 'b', n: 'n' });
  });

  it.each(['a.zip', 'a.tar.gz'])('keeps what the other program wrote (%s)', async (name) => {
    const opened = await start(name);
    const other = await pack(name, { 'd/a': 'a', 'd/other': 'other', b: 'b2', n: 'other n' });
    await writeFile(opened.archive.file, await readFile(other));
    await touch(opened.archive.file);
    await save(opened, { onChangedOnDisk: () => Promise.resolve(true) });
    expect(await textsOf(opened.archive.file)).toEqual({ 'd/other': 'other', b: 'b2', n: 'n' });
    expect(opened.model.dirty).toBe(false);
    expect(opened.model.children('d')).toEqual(['d/other']);
  });

  it('asks again when it changes during the save', async () => {
    const opened = await start();
    const { file } = opened.archive;
    let changes = 0;
    const engine = intercept('t', async () => {
      if (changes++ === 0) {
        await touch(file);
      }
      return undefined;
    });
    const before = await readFile(file);
    const onChangedOnDisk = vi.fn(() => Promise.resolve(false));
    const error = await failure(saveArchive(request(opened, { engine, onChangedOnDisk })));
    expect(error).toBeInstanceOf(CanceledError);
    expect(before.equals(await readFile(file))).toBe(true);
    expect(opened.model.dirty).toBe(true);
    onChangedOnDisk.mockResolvedValue(true);
    changes = 0;
    await save(opened, { engine, onChangedOnDisk });
    expect(await textsOf(file)).toEqual({ b: 'b', n: 'n' });
    expect(await readdir(path.dirname(file))).toEqual([path.basename(file)]);
  });

  it('fails clearly when the archive was deleted', async () => {
    const opened = await start();
    await rm(opened.archive.file);
    const error = await failure(saveArchive(request(opened)));
    expect(error).toBeInstanceOf(ArchiveError);
    expect(error).toMatchObject({ code: 'failed', message: 'The archive does not exist anymore.' });
    expect(opened.model.dirty).toBe(true);
    expect(await readdir(path.dirname(opened.archive.file))).toEqual([]);
  });

  it('fails clearly when the archive is deleted during the save', async () => {
    const opened = await start();
    const engine = intercept('t', async () => {
      await rm(opened.archive.file);
      return undefined;
    });
    expect(await failure(saveArchive(request(opened, { engine })))).toMatchObject({
      code: 'failed',
    });
    expect(opened.model.dirty).toBe(true);
    expect(await readdir(path.dirname(opened.archive.file))).toEqual([]);
  });

  it.runIf(posix)('refuses a link that leads to another file now', async () => {
    const place = path.join(await tempDir(), 'l.zip');
    await symlink(await pack('a.zip', { a: 'a' }), place);
    const opened = await open(place);
    opened.model.remove(['a']);
    const other = await pack('b.zip', { b: 'b' });
    await rm(place);
    await symlink(other, place);
    expect(await expectUnchanged(opened)).toMatchObject({ code: 'failed' });
  });
});

describe('passwords', () => {
  const methods = (archive: OpenedArchive): string[] =>
    archive.entries.map(({ path: name, encrypted, method }) => name + String(encrypted) + method);

  it('encrypts new files of a zip like the old ones', async () => {
    const aes = await open(await pack('a.zip', { a: 'a' }, { password: 'pw' }), 'pw');
    await addTexts(aes.model, { b: 'b' });
    expect(methods(await save(aes, { password: 'pw' }))[1]).toMatch(/^btrueAES-256/);
    expect(await textsOf(aes.archive.file, 'pw')).toEqual({ a: 'a', b: 'b' });

    const args = ['-mem=ZipCrypto'];
    const old = await open(await pack('a.zip', { a: 'a' }, { password: 'pw', args }), 'pw');
    await addTexts(old.model, { b: 'b' });
    expect(methods(await save(old, { password: 'pw' }))[1]).toMatch(/^btrueZipCrypto/);
  });

  it('keeps the names of a 7z hidden, also after everything was deleted', async () => {
    const file = await pack('a.7z', { a: 'a' }, { password: 'pw', args: ['-mhe=on'] });
    const opened = await open(file, 'pw');
    const isHidden = async (): Promise<boolean> => {
      const { code, stdout } = await testEngine(listJob(file, ''));
      return code !== 0 && !stdout.includes('secret-name');
    };
    await addTexts(opened.model, { 'secret-name': 'b' });
    await save(opened, { password: 'pw' });
    expect(await isHidden()).toBe(true);
    // In one save.
    opened.model.remove(['a', 'secret-name']);
    await addTexts(opened.model, { 'secret-name-2': 'c' });
    await save(opened, { password: 'pw' });
    expect(await isHidden()).toBe(true);
    // In two saves.
    opened.model.remove(['secret-name-2']);
    await save(opened, { password: 'pw' });
    await addTexts(opened.model, { 'secret-name-3': 'd' });
    await save(opened, { password: 'pw' });
    expect(await isHidden()).toBe(true);
    expect(await textsOf(file, 'pw')).toEqual({ 'secret-name-3': 'd' });
  });

  it.each([
    ['a.zip', 'other', 'wrongPassword'],
    ['a.7z', 'other', 'wrongPassword'],
    ['a.zip', '', 'passwordNeeded'],
    ['a.7z', '', 'passwordNeeded'],
  ])('refuses a second password: %s with "%s"', async (name, password, code) => {
    const opened = await open(await pack(name, { a: 'text' }, { password: 'first' }));
    await addTexts(opened.model, { b: 'b' });
    const error = await expectUnchanged(opened, { password });
    expect(error).toMatchObject({ code });
    expect(String(error)).not.toMatch(/other|first/);
  });

  it('checks the password also when all encrypted files are deleted', async () => {
    const opened = await open(await pack('a.zip', { a: 'text' }, { password: 'first' }), 'first');
    opened.model.remove(['a']);
    await addTexts(opened.model, { b: 'b' });
    const onCannotKeep = () => Promise.resolve(true);
    const error = await expectUnchanged(opened, { password: 'other', onCannotKeep });
    expect(error).toMatchObject({ code: 'wrongPassword' });
  });

  it('refuses a result that is not encrypted', async () => {
    const opened = await open(await pack('a.zip', { a: 'text' }, { password: 'pw' }), 'pw');
    await addTexts(opened.model, { b: 'b' });
    const engine: Engine = (job, options) =>
      testEngine(
        job.args[0] === 'a'
          ? { ...job, args: job.args.filter((arg) => !/^-(p|mem)/.test(arg)) }
          : job,
        options,
      );
    const error = await expectUnchanged(opened, { password: 'pw', engine });
    expect(error).toBeInstanceOf(SaveCheckError);
  });
});

describe('delete in an encrypted archive', () => {
  it.each([
    ['a.zip', []],
    ['a.zip', ['-mem=ZipCrypto']],
    ['a.7z', []],
    ['a.7z', ['-mhe=on']],
  ])('keeps the other files: %s %j', async (name, args) => {
    const file = await pack(name, { a: 'a', 'd/b': 'b', c: 'c' }, { password: 'pw', args });
    const opened = await open(file, 'pw');
    opened.model.remove(['d/b']);
    const saved = await save(opened, { password: 'pw' });
    expect(saved.entries.filter(({ folder }) => !folder).every((e) => e.encrypted)).toBe(true);
    expect(await textsOf(file, 'pw')).toEqual({ a: 'a', c: 'c' });
  });

  it('adds, edits and deletes in a 7z with a password that is not ASCII', async () => {
    const password = 'pässwörd €';
    const file = await pack('a.7z', { a: 'a', b: 'b', c: 'c' }, { password });
    const opened = await open(file, password);
    opened.model.remove(['a']);
    await addTexts(opened.model, { b: 'new', d: 'd' });
    await save(opened, { password });
    expect(await textsOf(file, password)).toEqual({ b: 'new', c: 'c', d: 'd' });
  });

  it.each(['ZipCrypto', 'AES'] as const)(
    'works in a zip with a password that is not ASCII: %s',
    async (method) => {
      const password = 'pässwörd €';
      const file = await write('a.zip', encryptedZip({ a: 'a', b: 'b' }, password, method));
      expect(await textsOf(file, password)).toEqual({ a: 'a', b: 'b' });
      const opened = await open(file, password);
      opened.model.remove(['a']);
      await save(opened, { password });
      expect(await textsOf(file, password)).toEqual({ b: 'b' });
    },
  );
});

describe('a 7z with several encrypted blocks', () => {
  it.each([false, true])('replaces files of two blocks (hidden names: %s)', async (hidden) => {
    const args = hidden ? ['-mhe=on'] : [];
    const texts = { a: 'a', 'd/b': 'b' };
    const file = await pack('a.7z', texts, { password: 'pw', args });
    const opened = await open(file, 'pw');
    await addTexts(opened.model, { c: 'c', 'd/e': 'e' });
    await save(opened, { password: 'pw' });
    expect(new Set(opened.archive.entries.flatMap(({ blocks = [] }) => blocks)).size).toBe(2);
    await addTexts(opened.model, { a: 'a2', c: 'c2' });
    const percents: number[] = [];
    await save(opened, { password: 'pw', onProgress: (percent) => percents.push(percent) });
    expect(percents.at(-1)).toBeLessThanOrEqual(100);
    expect(await textsOf(file, 'pw')).toEqual({ a: 'a2', c: 'c2', 'd/b': 'b', 'd/e': 'e' });
    opened.model.remove(['d', 'a']);
    await save(opened, { password: 'pw' });
    expect(await textsOf(file, 'pw')).toEqual({ c: 'c2' });
  });

  it('never calls an abort a wrong password', async () => {
    const file = await pack('a.7z', { a: 'a' }, { password: 'pw', args: ['-mhe=on'] });
    const opened = await open(file, 'pw');
    await addTexts(opened.model, { b: 'b' });
    for (const command of ['a', 't']) {
      const engine = intercept(command, () => ({
        ...{ code: 'aborted', stdout: '', stderr: 'Aborted(undefined)\n' },
      }));
      expect(await expectUnchanged(opened, { password: 'pw', engine })).toMatchObject({
        code: 'failed',
        message: '7-Zip stopped because of an internal error.',
      });
    }
  });

  it('refuses a zip password that 7-Zip cannot write', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    await addTexts(opened.model, { b: 'b' });
    let writes = 0;
    const engine = intercept('a', () => {
      writes += 1;
      return undefined;
    });
    const error = await expectUnchanged(opened, { password: 'pässword', engine });
    expect(error).toMatchObject({ code: 'failed' });
    expect(String(error)).toMatch(/special characters/);
    expect(String(error)).not.toMatch(/pässword/);
    expect(writes).toBe(0);
  });
});

describe('the global header of a tar', () => {
  const header = {
    ...{ name: 'pax_global_header', global: true },
    text: paxRecord('comment', '0123456789'.repeat(4)),
  };
  const start = async (name: string): Promise<Opened> => {
    const inner = await write(
      'x.tar',
      buildTar([header, ...['a', 'b'].map((n) => ({ name: n, text: n }))]),
    );
    if (name === 'x.tar') {
      return open(inner);
    }
    const file = path.join(await tempDir(), name);
    expect((await testEngine(packJob('gzip', inner, file))).code).toBe(0);
    return open(file);
  };
  const expected = Buffer.from(buildTar([header])).subarray(0, 1024);

  it.each(['x.tar', 'x.tar.gz'])('stays at the start (%s)', async (name) => {
    const opened = await start(name);
    await addTexts(opened.model, { n: 'n' });
    opened.model.remove(['a']);
    await save(opened);
    expect((await readFile(opened.archive.listedFile)).subarray(0, 1024)).toEqual(expected);
    expect(await textsOf(opened.archive.file)).toEqual({ b: 'b', n: 'n' });
    expect(opened.archive.readOnly).toBeUndefined();
    // Also in an empty archive.
    opened.model.remove(['b', 'n']);
    await save(opened);
    await addTexts(opened.model, { c: 'c' });
    await save(opened);
    expect((await readFile(opened.archive.listedFile)).subarray(0, 1024)).toEqual(expected);
    expect(await textsOf(opened.archive.file)).toEqual({ c: 'c' });
  });

  it('makes the archive read-only when it holds more', async () => {
    const other = { ...header, text: paxRecord('mtime', '5') };
    const file = await write('x.tar', buildTar([other, { name: 'a', text: 'a' }]));
    const opened = await open(file);
    opened.model.remove(['a']);
    expect(String(await expectUnchanged(opened))).toMatch(/global header.* read-only/);
  });
});

describe('mode and time', () => {
  const modeOf = async (file: string, name: string): Promise<number | undefined> =>
    (await open(file)).archive.entries.find((entry) => entry.path === name)?.mode;

  const start = async (type: 'tar' | 'zip'): Promise<string> => {
    const file = path.join(await tempDir(), 'x.' + type);
    const copy = await write('run.sh', 'old');
    await chmod(copy, 0o755);
    const items = [
      { path: 'run.sh', copy },
      { path: 'other', copy: await write('other', 'other') },
    ];
    expect((await testEngine(addJob(file, type, items, '', false))).code).toBe(0);
    return file;
  };

  it.runIf(posix).each(['tar', 'zip'] as const)(
    'an edited file keeps its mode (%s)',
    async (type) => {
      const file = await start(type);
      const opened = await open(file);
      const copy = await write('new', 'new');
      await chmod(copy, 0o600);
      const step = opened.model.edit('run.sh', { copy, size: 3, modified: 1_600_000_000_000 });
      await save(opened);
      expect(await modeOf(file, 'run.sh')).toBe(0o755);
      expect(opened.archive.entries.find((entry) => entry.path === 'run.sh')?.modified).toBe(
        1_600_000_000_000,
      );
      // The copy itself has its own mode again.
      expect((await stat(copy)).mode & 0o777).toBe(0o600);
      expect(step.undo()).toBe('done');
      await save(opened);
      expect(await textsOf(file)).toEqual({ 'run.sh': 'old', other: 'other' });
      expect(await modeOf(file, 'run.sh')).toBe(0o755);
      expect(step.redo()).toBe('done');
      await save(opened);
      expect(await textsOf(file)).toEqual({ 'run.sh': 'new', other: 'other' });
      expect(await modeOf(file, 'run.sh')).toBe(0o755);
      expect(await modeOf(file, 'other')).toBe(0o644);
    },
  );

  it.runIf(posix)(
    'a new file keeps the mode of its copy, a replaced one that of the old file',
    async () => {
      const file = await start('tar');
      const opened = await open(file);
      const copy = await write('new', 'new');
      await chmod(copy, 0o700);
      const more = { copy, size: 3 };
      // Both entries use the same copy.
      opened.model.addFiles([
        { path: 'other', ...more, modified: 1_600_000_000_000 },
        { path: 'z', ...more, modified: 1_500_000_000_000 },
      ]);
      await save(opened);
      expect(await modeOf(file, 'other')).toBe(0o644);
      expect(await modeOf(file, 'z')).toBe(0o700);
      const times = opened.archive.entries.map((entry) => [entry.path, entry.modified]);
      expect(times).toContainEqual(['other', 1_600_000_000_000]);
      expect(times).toContainEqual(['z', 1_500_000_000_000]);
    },
  );

  it.runIf(posix)('can save a file that nobody may read', async () => {
    const file = await write('x.tar', buildTar([{ name: 'a', text: 'a', mode: 0 }]));
    const opened = await open(file);
    await addTexts(opened.model, { a: 'a2' });
    await save(opened);
    expect(await textsOf(file)).toEqual({ a: 'a2' });
    expect(await modeOf(file, 'a')).toBe(0o400);
  });
});

describe('undo after a save', () => {
  it.runIf(posix)('keeps the old content in a work folder behind a link', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b', c: 'c' });
    const opened = await open(file);
    // On macOS, the temp folder is one: /var leads to /private/var.
    const link = path.join(await tempDir(), 'link');
    await symlink(opened.workDir, link);
    opened.workDir = link;
    const step = opened.model.remove(['a', 'b']);
    await save(opened);
    expect(step.undo()).toBe('done');
    await save(opened);
    expect(await textsOf(file)).toEqual({ a: 'a', b: 'b', c: 'c' });
  });

  it.each(ALL)('undoes a delete after a save, and saves again (%s)', async (name) => {
    const file = await pack(name, { 'd/a': 'a', 'd/b': 'b', c: 'c' });
    const opened = await open(file);
    const removing = opened.model.remove(['d', 'c']);
    const adding = await addTexts(opened.model, { n: 'n' });
    await save(opened);
    expect(await textsOf(file)).toEqual({ n: 'n' });
    expect(adding.undo()).toBe('done');
    expect(removing.undo()).toBe('done');
    await save(opened);
    expect(await textsOf(file)).toEqual({ 'd/a': 'a', 'd/b': 'b', c: 'c' });
    expect(removing.redo()).toBe('done');
    await save(opened);
    expect(await textsOf(file)).toEqual({});
    expect(removing.undo()).toBe('done');
    await save(opened);
    expect(await textsOf(file)).toEqual({ 'd/a': 'a', 'd/b': 'b', c: 'c' });
  });

  it('keeps the content of a hard link and its target', async () => {
    const tar = [
      { name: 'x', text: 'x' },
      { name: 'z', hardLink: 'x' },
      { name: 'y', text: 'y' },
    ];
    const file = await write('x.tar', buildTar(tar));
    const opened = await open(file);
    const step = opened.model.remove(['x', 'z']);
    await save(opened);
    expect(step.undo()).toBe('done');
    await save(opened);
    expect(await textsOf(file)).toEqual({ z: 'x', x: 'x', y: 'y' });
  });

  it('asks when the old content cannot be kept', async () => {
    const opened = await open(await pack('a.zip', { a: 'aaaa', b: 'b' }));
    const step = opened.model.remove(['a']);
    // Only the folder for the copies is full.
    const freeSpace = (dir: string) =>
      Promise.resolve(dir.startsWith(opened.workDir) ? 1 : Infinity);
    const onCannotKeep = vi.fn(() => Promise.resolve(false));
    const error = await expectUnchanged(opened, { freeSpace, onCannotKeep });
    expect(error).toBeInstanceOf(CanceledError);
    onCannotKeep.mockResolvedValue(true);
    await save(opened, { freeSpace, onCannotKeep });
    expect(step.undo()).toBe('lost');
    expect(await textsOf(opened.archive.file)).toEqual({ b: 'b' });
  });

  it('can delete a damaged file, and keeps the other one', async () => {
    const file = await pack(
      'a.zip',
      { bad: 'damaged-text', good: 'good', c: 'c' },
      { args: ['-mx=0'] },
    );
    const data = await readFile(file);
    const at = data.indexOf('damaged-text');
    data[at] = 0;
    await writeFile(file, data);
    const opened = await open(file);
    const bad = opened.model.remove(['bad']);
    const good = opened.model.remove(['good']);
    await save(opened, { onCannotKeep: () => Promise.resolve(true) });
    expect(good.undo()).toBe('done');
    expect(bad.undo()).toBe('lost');
    expect(await textsOf(file)).toEqual({ c: 'c' });
  });
});

describe('extractContents', () => {
  it('extracts names that are the same on other systems, or lead out of the folder', async () => {
    const names = ['a', 'A', 'd/x', 'D/x', '../up', 'nul', 'c:d'];
    const file = await write('x.tar', buildTar(names.map((name) => ({ name, text: name }))));
    const { archive } = await open(file);
    const outDir = await tempDir();
    const o = { engine: testEngine, archive, outDir, password: '' };
    const files = await extractContents({ ...o, rawPaths: [...names, 'missing', 'a'] });
    expect([...files.keys()].sort()).toEqual([...names].sort());
    for (const [name, copy] of files) {
      expect(await readFile(copy, 'utf8')).toBe(name);
      expect(path.dirname(copy)).toBe(outDir);
    }
    expect(await readdir(outDir)).toHaveLength(names.length);
  });

  it('never writes names to the disk that Windows does not allow', async () => {
    const names = ['a?b', 'c:d', 'nul', 'x/y*', ' s ', 'back\\slash', 'e.'];
    const file = await write('x.tar', buildTar(names.map((name) => ({ name, text: name }))));
    const { archive } = await open(file);
    const outDir = await tempDir();
    const guests: string[] = [];
    const engine: Engine = (job, options) => {
      guests.push(...job.mounts.map(({ guest }) => guest));
      return testEngine(job, options);
    };
    const o = { engine, archive, password: '', platform: 'win32' } as const;
    const files = await extractContents({ ...o, outDir, rawPaths: names });
    expect([...files.keys()].sort()).toEqual([...names].sort());
    for (const [name, copy] of files) {
      expect(await readFile(copy, 'utf8')).toBe(name);
    }
    const outFile = path.join(outDir, 'one');
    await extractContent({ ...o, rawPath: 'a?b', outFile });
    expect(await readFile(outFile, 'utf8')).toBe('a?b');
    expect(guests).not.toContain('/out');
  });

  it.each(['one', 'all'])('can be canceled (%s)', async (kind) => {
    const { archive } = await open(await pack('a.zip', { a: 'a' }));
    const o = { engine: testEngine, archive, password: '', signal: AbortSignal.abort() };
    const outDir = await tempDir();
    const work =
      kind === 'one'
        ? extractContent({ ...o, rawPath: 'a', outFile: path.join(outDir, 'a') })
        : extractContents({ ...o, rawPaths: ['a'], outDir });
    expect(await failure(work)).toBeInstanceOf(CanceledError);
    expect(await readdir(outDir)).toEqual([]);
  });
});

describe('Save As', () => {
  it.each(['a.zip', 'a.tar.gz'])('saves %s to a new place and keeps the original', async (name) => {
    const file = await pack(name, { a: 'a', b: 'b' });
    const before = await readFile(file);
    const opened = await open(file);
    await addTexts(opened.model, { n: 'n' });
    opened.model.remove(['a']);
    const backup = opened.model.toBackup();
    const target = path.join(await tempDir(), 'new-' + name);
    const saved = await saveArchive(request(opened, { target }));
    expect(saved.file).toBe(target);
    const { size, mtimeMs } = await stat(target);
    expect(saved.stamp).toEqual({ size, mtimeMs });
    expect(await readText(saved, 'n')).toBe('n');
    expect(await textsOf(target)).toEqual({ b: 'b', n: 'n' });
    expect(before.equals(await readFile(file))).toBe(true);
    expect(opened.model.toBackup()).toEqual(backup);
    expect(await readdir(path.dirname(target))).toEqual(['new-' + name]);
    // The original can still be saved.
    await save(opened);
    expect(await textsOf(file)).toEqual({ b: 'b', n: 'n' });
  });

  it('replaces another file', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    await addTexts(opened.model, { n: 'n' });
    const target = await write('old.zip', 'something else');
    await saveArchive(request(opened, { target }));
    expect(await textsOf(target)).toEqual({ a: 'a', n: 'n' });
  });

  it.runIf(posix)('is a normal save when the target is the archive', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    await addTexts(opened.model, { n: 'n' });
    const target = path.join(await tempDir(), 'l.zip');
    await symlink(opened.archive.file, target);
    await saveArchive(request(opened, { target }));
    expect(opened.model.dirty).toBe(false);
    expect(await textsOf(opened.archive.file)).toEqual({ a: 'a', n: 'n' });
    expect((await lstat(target)).isSymbolicLink()).toBe(true);
  });

  it.runIf(posix)('keeps the original when the target is a hard link to it', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    await addTexts(opened.model, { n: 'n' });
    const target = path.join(path.dirname(opened.archive.file), 'other.zip');
    await link(opened.archive.file, target);
    await saveArchive(request(opened, { target }));
    expect(opened.model.dirty).toBe(true);
    expect(await textsOf(opened.archive.file)).toEqual({ a: 'a' });
    expect(await textsOf(target)).toEqual({ a: 'a', n: 'n' });
  });

  it('copies an archive without changes, also a read-only one', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const opened = await open(file);
    opened.archive = { ...opened.archive, type: 'Rar5', warning: 'odd' };
    await chmod(file, 0o444);
    const target = path.join(await tempDir(), 'copy.rar');
    const saved = await saveArchive(request(opened, { target }));
    expect((await readFile(target)).equals(await readFile(file))).toBe(true);
    expect(saved).toMatchObject({ file: target, listedFile: target, type: 'Rar5', warning: 'odd' });
    await writeFile(target, 'the new file is not write-protected');
  });

  it('refuses a split archive and a folder', async () => {
    const opened = await open(await pack('a.zip', { a: 'a' }));
    const dir = path.join(await tempDir(), 'folder');
    await mkdir(dir);
    expect(await failure(saveArchive(request(opened, { target: dir })))).toMatchObject({
      code: 'failed',
    });
    opened.archive = { ...opened.archive, split: true };
    const target = path.join(dir, 'x');
    expect(await failure(saveArchive(request(opened, { target })))).toMatchObject({
      code: 'failed',
    });
    expect(await readdir(dir)).toEqual([]);
  });
});

it('does nothing without a change', async () => {
  const opened = await open(await pack('a.zip', { a: 'a' }));
  const { mtimeMs } = await stat(opened.archive.file);
  const engine: Engine = () => Promise.reject(new Error('No job is needed.'));
  expect(await saveArchive(request(opened, { engine }))).toBe(opened.archive);
  expect((await stat(opened.archive.file)).mtimeMs).toBe(mtimeMs);
});

describe('the check of the new list', () => {
  const entry = (name: string, more: Partial<ListedEntry> = {}): ListedEntry => ({
    ...{ path: name, rawPaths: [name], folder: false, size: 1, encrypted: false, method: '' },
    ...more,
  });
  const folder = (name: string): ListedEntry => entry(name, { folder: true });
  const before = [folder('d'), entry('d/a'), entry('b')];
  const check =
    (after: ListedEntry[], deletes: string[] = [], old = before) =>
    () => {
      const plan = { deletes, adds: [] };
      checkEntries(expectEntries(old, plan, new ArchiveModel(old), false), after);
    };

  it('accepts the same list, and folders that 7-Zip adds or drops', () => {
    expect(check(before)).not.toThrow();
    expect(check([entry('b'), entry('d/a')])).not.toThrow();
    expect(check([...before], [], [entry('d/a'), entry('b')])).not.toThrow();
  });

  it.each<[string, ListedEntry[], string[]]>([
    ['a missing file', [folder('d'), entry('b')], []],
    ['a new file', [...before, entry('c')], []],
    ['another size', [folder('d'), entry('d/a'), entry('b', { size: 2 })], []],
    [
      'a name that is there twice',
      [...before.slice(0, 2), entry('b', { rawPaths: ['b', 'b'] })],
      [],
    ],
    ['a file that is a folder now', [folder('d'), entry('d/a'), folder('b')], []],
    ['a folder that is still there', before.slice(0, 1).concat(entry('b')), ['d', 'd/a']],
    ['a missing empty folder', [entry('b')], ['d/a']],
  ])('refuses %s', (_, after, deletes) => {
    expect(check(after, deletes)).toThrow(SaveCheckError);
  });

  it('refuses a file that lost its encryption', () => {
    const old = [entry('b', { encrypted: true })];
    expect(check(old, [], old)).not.toThrow();
    expect(check([entry('b')], [], old)).toThrow(SaveCheckError);
  });

  it('fits the changes to another list', () => {
    const plan = { deletes: ['./d', './d/a', 'b'], adds: [{ path: 'n', copy: '/n' }] };
    expect(fitPlan(plan, [folder('d'), entry('d/a'), entry('b')])).toEqual({
      ...plan,
      deletes: ['d', 'd/a', 'b'],
    });
    expect(fitPlan(plan, [folder('d'), entry('d/a'), entry('d/x'), entry('n')])).toEqual({
      ...plan,
      deletes: ['d/a', 'n'],
    });
    expect(() => fitPlan(plan, [entry('n/below')])).toThrow(ArchiveError);
    const hard = entry('y', { link: { kind: 'hard', target: './b' } });
    expect(() => fitPlan(plan, [entry('b'), hard])).toThrow(/"y" is a hard link/);
    expect(fitPlan({ ...plan, deletes: [] }, [entry('b'), hard]).deletes).toEqual([]);
    const below = { deletes: [], adds: [{ path: 'b/new', copy: '/n' }] };
    expect(() => fitPlan(below, [entry('b')])).toThrow(ArchiveError);
  });
});
