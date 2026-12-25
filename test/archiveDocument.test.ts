// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir, readFile, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { ArchiveDocument, type ArchiveDocumentOptions } from '../src/archives/archiveDocument';
import { addJob, packJob } from '../src/archives/commands';
import { CanceledError, type Engine } from '../src/archives/engine/client';
import type { WriteType } from '../src/archives/formats';
import type { Step } from '../src/archives/model';
import { ArchiveError, openArchive } from '../src/archives/reader';
import { buildTar, tempDir, testEngine } from './helpers/sevenZip';

async function pack(
  name: string,
  texts: Record<string, string>,
  password = '',
  dir?: string,
): Promise<string> {
  const file = path.join(dir ?? (await tempDir()), name);
  const copies = await tempDir();
  const items = await Promise.all(
    Object.entries(texts).map(async ([entry, text], index) => {
      const copy = path.join(copies, String(index));
      await writeFile(copy, text);
      return { path: entry, copy };
    }),
  );
  const job = addJob(file, name.split('.').at(-1) as WriteType, items, password, true);
  expect((await testEngine(job)).code).toBe(0);
  return file;
}

const noQuestion = (): Promise<boolean> => Promise.reject(new Error('There must be no question.'));

async function create(
  file: string,
  more: Partial<ArchiveDocumentOptions> = {},
): Promise<ArchiveDocument> {
  const document = new ArchiveDocument({
    ...{ engine: testEngine, file, workDir: await tempDir(), nested: false },
    ...{ isTrusted: () => true, unsavedTabs: () => [] },
    ...{ onChangedOnDisk: noQuestion, onCannotKeep: noQuestion },
    ...more,
  });
  onTestFinished(() => document.dispose());
  return document;
}

async function openWrite(
  file: string,
  more: Partial<ArchiveDocumentOptions> = {},
): Promise<ArchiveDocument> {
  const document = await create(file, more);
  await document.open();
  expect(document.setWrite(true)).toBe(true);
  return document;
}

const text = async (document: ArchiveDocument, entry: string): Promise<string> =>
  Buffer.from(await document.readContent(entry)).toString('utf8');

/** The names in the file on disk. */
async function namesIn(file: string): Promise<string[]> {
  const o = { file, workDir: await tempDir(), password: '' };
  return (await openArchive(testEngine, o)).entries.map((entry) => entry.path).sort();
}

const remove = (document: ArchiveDocument, ...paths: string[]): Promise<void> =>
  document.change('Delete', (model) => model.remove(paths));

function steps(document: ArchiveDocument): { label: string; step: Step }[] {
  const found: { label: string; step: Step }[] = [];
  document.onDidEdit((label, step) => found.push({ label, step }));
  return found;
}

/** An engine that waits before the first job with this name. */
function pausedEngine(name: string): { engine: Engine; reached: Promise<void>; go: () => void } {
  let go = (): void => undefined;
  let reach = (): void => undefined;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    go = resolve;
  });
  const engine: Engine = async (job, options) => {
    if (job.args[0] === name) {
      reach();
      await wait;
    }
    return testEngine(job, options);
  };
  return { engine, reached, go };
}

describe('open', () => {
  it('opens in Read-only mode', async () => {
    const document = await create(await pack('a.zip', { 'd/a.txt': 'a' }));
    expect(document.model).toBeUndefined();
    await document.open();
    expect(document.write).toBe(false);
    expect(document.state).toEqual({ kind: 'ready' });
    expect(document.model?.rows('').map((row) => row.path)).toEqual(['d']);
    expect(await text(document, 'd/a.txt')).toBe('a');
  });

  it('asks for the password, and never puts it into an error or a backup', async () => {
    const file = await pack('a.7z', { a: 'secret text' }, 'geheim');
    const added = addJob(file, '7z', [], 'geheim', true);
    expect(added.args.join(' ')).toContain('geheim');
    const document = await create(file);
    // The names are not hidden, so the list needs no password. The content does.
    await document.open();
    await expect(document.readContent('a')).rejects.toMatchObject({ code: 'passwordNeeded' });
    expect(await document.unlock('wrong')).toBe(false);
    expect(await document.unlock('geheim')).toBe(true);
    expect(await text(document, 'a')).toBe('secret text');
    document.setWrite(true);
    await remove(document, 'a');
    expect(JSON.stringify(document.backup())).not.toContain('geheim');
  });

  it('shows a missing file as an error, and can try again', async () => {
    const dir = await tempDir();
    const document = await create(path.join(dir, 'a.zip'));
    await expect(document.open()).rejects.toThrow();
    expect(document.state.kind).toBe('error');
    await expect(document.readContent('a')).rejects.toThrow();
    await pack('a.zip', { a: 'a' }, '', dir);
    await document.open();
    expect(document.state.kind).toBe('ready');
  });
});

describe('Write mode', () => {
  it('refuses changes in Read-only mode', async () => {
    const document = await create(await pack('a.zip', { a: 'a' }));
    await document.open();
    await expect(remove(document, 'a')).rejects.toThrow('Read-only');
    await expect(document.writeContent('a', Buffer.from('b'))).rejects.toThrow('Read-only');
    expect(document.model?.dirty).toBe(false);
  });

  it('does not leave Write with unsaved changes or unsaved file tabs', async () => {
    let tabs: string[] = [];
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const document = await openWrite(file, { unsavedTabs: () => tabs });
    tabs = ['b'];
    expect(document.setWrite(false)).toBe(false);
    tabs = [];
    await remove(document, 'a');
    expect(document.setWrite(false)).toBe(false);
    expect(document.write).toBe(true);
    await document.save();
    expect(document.write).toBe(true);
    expect(document.setWrite(false)).toBe(true);
  });

  it('allows Write only in a trusted workspace, also when trust comes later', async () => {
    let trusted = false;
    const document = await create(await pack('a.zip', { a: 'a' }), { isTrusted: () => trusted });
    await document.open();
    expect(document.readOnlyReason).toBe('untrusted');
    expect(document.setWrite(true)).toBe(false);
    trusted = true;
    expect(document.readOnlyReason).toBeUndefined();
    expect(document.setWrite(true)).toBe(true);
  });

  it('uses the problems that the reader found', async () => {
    const file = path.join(await tempDir(), 'a.tar');
    // The hard link sorts before its target.
    await writeFile(
      file,
      buildTar([
        { name: 'z', text: 'z' },
        { name: 'a', hardLink: 'z' },
      ]),
    );
    const document = await create(file);
    await document.open();
    expect(document.readOnlyReason).toBe('hardLinks');
    const nested = await create(await pack('b.zip', { a: 'a' }), { nested: true });
    await nested.open();
    expect(nested.readOnlyReason).toBe('nested');
    expect(nested.setWrite(true)).toBe(false);
  });

  it('changes to Write on undo in Read-only mode', async () => {
    const document = await openWrite(await pack('a.zip', { a: 'a', b: 'b' }));
    const edits = steps(document);
    await remove(document, 'a');
    await document.save();
    expect(document.setWrite(false)).toBe(true);
    expect(await document.applyStep(edits[0]?.step as Step, 'undo')).toBe('done');
    expect(document.write).toBe(true);
    expect(document.model?.dirty).toBe(true);
    await document.save();
    expect(await text(document, 'a')).toBe('a');
  });

  it('refuses to delete a file with an unsaved tab', async () => {
    const file = await pack('a.zip', { 'd/a': 'a', b: 'b' });
    const document = await openWrite(file, { unsavedTabs: () => ['d/a'] });
    const edits = steps(document);
    await expect(remove(document, 'd')).rejects.toThrow('"d/a"');
    expect(document.model?.dirty).toBe(false);
    expect(edits).toEqual([]);
    // Saving the text of this tab must still work.
    await document.writeContent('d/a', Buffer.from('new'));
    expect(edits.map(({ label }) => label)).toEqual(['Edit a']);
  });
});

describe('content', () => {
  it('writes one change and reads it back', async () => {
    const file = await pack('a.zip', { 'd/a.txt': 'old' });
    const document = await openWrite(file);
    const edits = steps(document);
    const changed: unknown[] = [];
    document.onDidChange((paths) => changed.push(paths));
    await document.writeContent('d/a.txt', Buffer.from('new'));
    expect(await text(document, 'd/a.txt')).toBe('new');
    expect(edits.map(({ label }) => label)).toEqual(['Edit a.txt']);
    expect(changed).toEqual([['d/a.txt']]);
    expect(document.model?.rows('d')[0]?.mark).toBe('M');
    await expect(document.readContent('missing')).rejects.toThrow('missing');
    await expect(document.writeContent('missing', Buffer.from('x'))).rejects.toThrow('missing');
    await document.save();
    expect(await text(await openWrite(file), 'd/a.txt')).toBe('new');
  });

  it('gives a later mtime after undo', async () => {
    const document = await openWrite(await pack('a.zip', { a: 'old', b: 'b' }));
    const edits = steps(document);
    const times = [document.mtime('a')];
    const other = document.mtime('b');
    await document.writeContent('a', Buffer.from('new'));
    times.push(document.mtime('a'));
    await document.applyStep(edits[0]?.step as Step, 'undo');
    times.push(document.mtime('a'));
    await document.applyStep(edits[0]?.step as Step, 'redo');
    times.push(document.mtime('a'));
    await document.save();
    expect(document.mtime('a')).toBe(times[3]);
    expect(times).toEqual([...new Set(times)].sort((x, y) => x - y));
    expect(document.mtime('b')).toBe(other);
    expect(document.mtime('missing')).toBe(0);
  });

  it('gives a later mtime after revert, but only for changed entries', async () => {
    const document = await openWrite(await pack('a.zip', { a: 'old', b: 'b' }));
    const other = document.mtime('b');
    await document.writeContent('a', Buffer.from('new'));
    const before = document.mtime('a');
    await document.revert();
    expect(document.mtime('a')).toBeGreaterThan(before);
    expect(document.mtime('b')).toBe(other);
    expect(await text(document, 'a')).toBe('old');
    expect(document.write).toBe(true);
  });

  it('removes a listener', async () => {
    const document = await openWrite(await pack('a.zip', { a: 'a' }));
    const listener = vi.fn();
    const stops = [
      document.onDidEdit(listener),
      document.onDidChange(listener),
      document.onDidUpdate(listener),
    ];
    stops.forEach((stop) => {
      stop();
    });
    await remove(document, 'a');
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('save', () => {
  it('holds a change until the save ends', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b', c: 'c' });
    const { engine, reached, go } = pausedEngine('d');
    const events: string[] = [];
    const document = await openWrite(file, {
      engine,
      afterSave: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        events.push('VS Code knows the save');
      },
    });
    document.onDidEdit((label) => events.push(label));
    await remove(document, 'a');
    const saving = document.save().then(() => events.push('saved'));
    await reached;
    const change = document.change('Late', (model) => model.remove(['b']));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.isSaving).toBe(true);
    expect(events).toEqual(['Delete']);
    expect(document.setWrite(false)).toBe(false);
    go();
    await saving;
    await change;
    expect(events).toEqual(['Delete', 'saved', 'VS Code knows the save', 'Late']);
    expect(document.isSaving).toBe(false);
    expect(document.model?.dirty).toBe(true);
    expect(await namesIn(file)).toEqual(['b', 'c']);
  });

  it('keeps all changes after an error, and does not wait for VS Code then', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    let fail = true;
    const engine: Engine = (job, options) =>
      job.args[0] === 't' && fail ? Promise.reject(new CanceledError()) : testEngine(job, options);
    const afterSave = vi.fn(() => Promise.resolve());
    const document = await openWrite(file, { engine, afterSave });
    await remove(document, 'a');
    await expect(document.save()).rejects.toBeInstanceOf(CanceledError);
    expect(document.model?.dirty).toBe(true);
    expect(document.isSaving).toBe(false);
    expect(afterSave).not.toHaveBeenCalled();
    fail = false;
    await document.save();
    expect(afterSave).toHaveBeenCalledWith(true);
    expect(await namesIn(file)).toEqual(['b']);
  });

  it('saves a copy to another place, also in Read-only mode', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const document = await create(file);
    await document.open();
    const target = path.join(await tempDir(), 'copy.zip');
    await document.save(target);
    expect((await readFile(target)).equals(await readFile(file))).toBe(true);
    document.setWrite(true);
    await remove(document, 'a');
    await document.save(target);
    expect(await namesIn(target)).toEqual(['b']);
    expect(await namesIn(file)).toEqual(['a', 'b']);
    expect(document.model?.dirty).toBe(true);
    // The same file again is a normal save.
    await document.save(file);
    expect(document.model?.dirty).toBe(false);
    expect(await namesIn(file)).toEqual(['b']);
  });

  it('leaves nothing of an old tar.gz in the work folder', async () => {
    const tar = await pack('a.tar', { a: 'a', b: 'b', c: 'c' });
    const file = path.join(await tempDir(), 'a.tar.gz');
    await testEngine(packJob('gzip', tar, file));
    const workDir = await tempDir();
    const document = await openWrite(file, { workDir });
    const tars = async (): Promise<string[]> =>
      (await readdir(workDir, { recursive: true })).filter((name) => name.endsWith('inner.tar'));
    expect(await tars()).toHaveLength(1);
    await remove(document, 'a');
    await document.save();
    expect(await tars()).toHaveLength(1);
    await document.save(path.join(await tempDir(), 'copy.tar.gz'));
    expect(await tars()).toHaveLength(1);
    expect(await text(document, 'b')).toBe('b');
  });

  it('does not save in an untrusted workspace', async () => {
    let trusted = true;
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const document = await openWrite(file, { isTrusted: () => trusted });
    await remove(document, 'a');
    trusted = false;
    await expect(document.save()).rejects.toThrow('trusted');
    expect(await namesIn(file)).toEqual(['a', 'b']);
  });

  it('says that the content of a symbolic link is lost, and changes nothing then', async () => {
    const file = path.join(await tempDir(), 'a.tar');
    await writeFile(
      file,
      buildTar([
        { name: 'l', link: 'x' },
        { name: 'x', text: 'x' },
      ]),
    );
    const document = await openWrite(file);
    const edits = steps(document);
    await remove(document, 'l');
    await document.save();
    const before = await readFile(file);
    const step = edits[0]?.step as Step;
    expect(await document.applyStep(step, 'undo')).toBe('lost');
    expect(document.model?.dirty).toBe(false);
    // VS Code shows unsaved changes now. Its save must not write anything.
    await document.save();
    expect((await readFile(file)).equals(before)).toBe(true);
    expect(await document.applyStep(step, 'redo')).toBe('done');
    expect(document.model?.dirty).toBe(false);
  });
});

describe('a file that another program changes', () => {
  it('keeps unsaved changes when the file on disk changes, and reloads without them', async () => {
    const dir = await tempDir();
    const file = await pack('a.zip', { a: 'a', b: 'b' }, '', dir);
    const document = await openWrite(file, { onChangedOnDisk: () => Promise.resolve(true) });
    const other = async (texts: Record<string, string>): Promise<void> => {
      await rename(await pack('other.zip', texts), file);
      await document.checkDisk();
    };
    await other({ a: 'a', b: 'b', c: 'c' });
    expect(document.model?.rows('').map((row) => row.path)).toEqual(['a', 'b', 'c']);
    expect(document.diskChange).toBeUndefined();
    await remove(document, 'a');
    const before = document.mtime('b');
    await other({ a: 'a', b: 'other', d: 'd' });
    expect(document.diskChange).toBe('changed');
    expect(document.model?.dirty).toBe(true);
    await document.save();
    expect(document.diskChange).toBeUndefined();
    expect(await namesIn(file)).toEqual(['b', 'd']);
    expect(document.mtime('b')).toBeGreaterThan(before);
  });

  it('keeps everything when the file is deleted, and goes on when it is back', async () => {
    const dir = await tempDir();
    const file = await pack('a.zip', { a: 'a', b: 'b' }, '', dir);
    const document = await openWrite(file);
    await remove(document, 'a');
    await rename(file, file + '.away');
    await document.checkDisk();
    expect(document.diskChange).toBe('missing');
    await expect(document.save()).rejects.toThrow('does not exist anymore');
    expect(document.model?.dirty).toBe(true);
    await rename(file + '.away', file);
    await document.checkDisk();
    expect(document.diskChange).toBeUndefined();
    await document.save();
    expect(await namesIn(file)).toEqual(['b']);
  });

  it('shows an error for a broken new version, and reads the next one', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const document = await openWrite(file);
    await writeFile(file, 'half');
    await document.checkDisk();
    expect(document.state.kind).toBe('error');
    await rename(await pack('b.zip', { b: 'b' }), file);
    await document.checkDisk();
    expect(document.state.kind).toBe('ready');
    expect(document.model?.rows('').map((row) => row.path)).toEqual(['b']);
  });

  it('drops the changes on revert, also when the file cannot be read', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const document = await openWrite(file);
    await remove(document, 'a');
    await rm(file);
    await expect(document.revert()).rejects.toThrow();
    expect(document.model?.dirty).toBe(false);
    expect(document.state.kind).toBe('error');
    await expect(remove(document, 'a')).rejects.toThrow();
  });
});

describe('add', () => {
  it('copies the files at once, in one step', async () => {
    const source = path.join(await tempDir(), 'new.txt');
    await writeFile(source, 'first');
    await utimes(source, 1_600_000_000, 1_600_000_000);
    const file = await pack('a.zip', { a: 'a' });
    const document = await openWrite(file);
    const edits = steps(document);
    const files = [{ path: 'd/new.txt', source }];
    await document.addFiles('Add new.txt', files, ['empty']);
    await writeFile(source, 'later');
    expect(edits.map(({ label }) => label)).toEqual(['Add new.txt']);
    expect(await text(document, 'd/new.txt')).toBe('first');
    expect(document.model?.rows('d')[0]).toMatchObject({ mark: 'A', modified: 1_600_000_000_000 });
    await document.save();
    expect(await namesIn(file)).toEqual(['a', 'd/new.txt', 'empty']);
  });

  it('leaves no copies after an error or a cancel', async () => {
    const workDir = await tempDir();
    const document = await openWrite(await pack('a.zip', { a: 'a' }), { workDir });
    const source = path.join(await tempDir(), 'new');
    await writeFile(source, 'x');
    const before = await readdir(workDir, { recursive: true });
    await expect(document.addFiles('Add', [{ path: 'a/b', source }], [])).rejects.toThrow('"a"');
    const signal = AbortSignal.abort();
    const canceled = document.addFiles('Add', [{ path: 'b', source }], [], signal);
    await expect(canceled).rejects.toBeInstanceOf(CanceledError);
    const missing = [
      { path: 'b', source },
      { path: 'c', source: source + '-missing' },
    ];
    await expect(document.addFiles('Add', missing, [])).rejects.toThrow('new-missing');
    expect(await readdir(workDir, { recursive: true })).toEqual(before);
    expect(document.model?.dirty).toBe(false);
  });
});

describe('backup', () => {
  async function changed(file: string, workDir: string): Promise<unknown> {
    const document = await openWrite(file, { workDir });
    await document.writeContent('a', Buffer.from('unsaved'));
    const backup: unknown = JSON.parse(JSON.stringify(document.backup()));
    await document.shutdown();
    return backup;
  }

  it('opens in Write mode with the changes', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const workDir = await tempDir();
    const changes = await changed(file, workDir);
    const document = await create(file);
    void document.restore({ workDirs: [workDir], changes });
    await document.open();
    expect(document.write).toBe(true);
    expect(document.isRestoreFailed).toBe(false);
    expect(await text(document, 'a')).toBe('unsaved');
    await document.save();
    expect(await text(await openWrite(file), 'a')).toBe('unsaved');
    await document.dispose();
    await expect(readdir(workDir)).rejects.toThrow('ENOENT');
  });

  it('waits for the password, and keeps the changes until then', async () => {
    const workDir = await tempDir();
    // Hidden names: 7-Zip needs the password for the list.
    const file = path.join(await tempDir(), 'a.7z');
    const copy = path.join(workDir, 'copy');
    await writeFile(copy, 'content');
    const job = addJob(file, '7z', [{ path: 'a', copy }], 'pw', true, true);
    expect((await testEngine(job)).code).toBe(0);
    const document = await create(file);
    const changes = {
      ...{ version: 1, removed: [], folders: [] },
      files: [{ path: 'new', copy, size: 7, modified: 1_700_000_000_000 }],
    };
    void document.restore({ workDirs: [workDir], changes });
    await expect(document.open()).rejects.toBeInstanceOf(ArchiveError);
    expect(document.state).toEqual({ kind: 'password', wrong: false });
    // Else VS Code would think that the changes are saved.
    await expect(document.save()).rejects.toThrow('password');
    expect(document.backup()).toEqual(changes);
    await expect(document.open('no')).rejects.toBeInstanceOf(ArchiveError);
    expect(document.state).toEqual({ kind: 'password', wrong: true });
    await document.open('pw');
    expect(document.model?.dirty).toBe(true);
    expect(await text(document, 'new')).toBe('content');
  });

  it('keeps the copied files when the changes do not fit anymore', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const workDir = await tempDir();
    const changes = await changed(file, workDir);
    await rename(await pack('b.zip', { a: 'a much longer text' }), file);
    const document = await create(file);
    void document.restore({ workDirs: [workDir], changes });
    await document.open();
    expect(document.isRestoreFailed).toBe(true);
    expect(document.model?.dirty).toBe(false);
    expect(document.backup()).toEqual(changes);
    await document.dispose();
    expect((await readdir(workDir)).length).toBeGreaterThan(0);
  });

  it('also gets into an open archive, but never over other changes', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const workDir = await tempDir();
    const changes = await changed(file, workDir);
    const document = await create(file);
    await document.open();
    await document.restore({ workDirs: [workDir], changes });
    expect(document.write).toBe(true);
    expect(await text(document, 'a')).toBe('unsaved');
    await document.restore({ workDirs: [], changes });
    expect(document.isRestoreFailed).toBe(false);
    await document.restore({ workDirs: [], changes: { other: true } });
    expect(document.isRestoreFailed).toBe(true);
    expect(await text(document, 'a')).toBe('unsaved');
  });

  it('is not in Write mode in an untrusted workspace, but keeps the changes', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const workDir = await tempDir();
    const changes = await changed(file, workDir);
    const document = await create(file, { isTrusted: () => false });
    void document.restore({ workDirs: [workDir], changes });
    await document.open();
    expect(document.write).toBe(false);
    expect(document.model?.dirty).toBe(true);
    expect(document.backup()).toEqual(changes);
  });

  it('leaves its files to another document', async () => {
    const workDir = await tempDir();
    const document = await create(await pack('a.zip', { a: 'a' }), { workDir });
    await document.open();
    document.leaveFiles();
    await document.dispose();
    expect(await readdir(workDir)).toEqual([]);
  });

  it('does not use a backup without its copied files', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const workDir = await tempDir();
    const changes = await changed(file, workDir);
    await rm(workDir, { recursive: true });
    await mkdir(workDir);
    const document = await create(file);
    void document.restore({ workDirs: [workDir], changes });
    await document.open();
    expect(document.isRestoreFailed).toBe(true);
    expect(document.model?.dirty).toBe(false);
  });
});

describe('end', () => {
  it('removes the work folder after running reads, and stops them at a shutdown', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const { engine, reached, go } = pausedEngine('x');
    const workDir = await tempDir();
    const document = await create(file, { engine, workDir });
    await document.open();
    const target = await tempDir();
    const extracting = document.extract({
      ...{ paths: 'all', base: '', targetDir: target },
      onConflict: () => Promise.resolve('cancel'),
    });
    await reached;
    const disposed = document.dispose();
    expect(await readdir(workDir)).toBeDefined();
    go();
    expect((await extracting).files).toBe(1);
    await disposed;
    await expect(readdir(workDir)).rejects.toThrow('ENOENT');
    expect(await readdir(target)).toEqual(['a']);
  });

  it('never leaves a staging folder at a shutdown', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const { engine, reached, go } = pausedEngine('x');
    const document = await create(file, { engine });
    await document.open();
    const target = await tempDir();
    const extracting = document.extract({
      ...{ paths: 'all', base: '', targetDir: target },
      onConflict: () => Promise.resolve('cancel'),
    });
    await reached;
    const end = document.shutdown();
    go();
    await expect(extracting).rejects.toBeInstanceOf(CanceledError);
    await end;
    expect(await readdir(target)).toEqual([]);
  });

  it('keeps the work folder at a shutdown with unsaved changes', async () => {
    const workDir = await tempDir();
    const document = await openWrite(await pack('a.zip', { a: 'a' }), { workDir });
    await document.writeContent('a', Buffer.from('x'));
    await document.shutdown();
    expect((await readdir(workDir)).length).toBeGreaterThan(0);
  });

  it('opens an archive behind a link', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const link = path.join(await tempDir(), 'link.zip');
    await symlink(file, link);
    const document = await openWrite(link);
    await remove(document, 'a');
    await document.save(file);
    expect(document.model?.dirty).toBe(false);
    expect(await namesIn(link)).toEqual(['b']);
  });
});
