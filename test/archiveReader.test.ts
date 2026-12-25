// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  realpath,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';
import process from 'node:process';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { addJob, packJob } from '../src/archives/commands';
import { CanceledError, type Engine } from '../src/archives/engine/client';
import { ArchiveError, type OpenedArchive, openArchive } from '../src/archives/reader';
import { type TarEntry, buildTar, paxRecord, tempDir, testEngine } from './helpers/sevenZip';

async function open(file: string, password = '', engine = testEngine): Promise<OpenedArchive> {
  return openArchive(engine, { file, workDir: await tempDir(), password });
}

async function write(name: string, data: string | Uint8Array): Promise<string> {
  const file = path.join(await tempDir(), name);
  await writeFile(file, data);
  return file;
}

/** A 7z file with hidden names. */
async function hiddenNames(count: number): Promise<string> {
  const dir = await tempDir();
  const copy = await write('copy', 'text');
  const items = Array.from({ length: count }, (_, i) => ({ path: 'file' + String(i), copy }));
  const file = path.join(dir, 'x.7z');
  const job = addJob(file, '7z', items, 'secret', false);
  await testEngine({ ...job, args: [...job.args, '-mhe=on'] });
  return file;
}

/** A gzip file that stores this name for its file. */
function gzip(name: string, data: Uint8Array): Buffer {
  const packed = gzipSync(data);
  const header = Buffer.from(packed.subarray(0, 10));
  header[3] = 8; // "has a name"
  return Buffer.concat([header, Buffer.from(name + '\0'), packed.subarray(10)]);
}

const TAR = buildTar([{ name: './a.txt', text: 'hello' }]);

describe('openArchive', () => {
  it('opens an archive', async () => {
    const file = await write('x.tar', TAR);
    const opened = await open(file);
    const { size, mtimeMs } = await stat(file);
    expect(opened).toMatchObject({ file, listedFile: file, type: 'tar', split: false });
    expect(opened.packedIn).toBeUndefined();
    expect(opened.stamp).toEqual({ size, mtimeMs });
    expect(opened.entries.map((e) => e.path)).toEqual(['a.txt']);
  });

  it.each([
    ['gzip', 'x.tar.gz'],
    ['gzip', 'x.tgz'],
    ['bzip2', 'x.tar.bz2'],
    ['xz', 'x.tar.xz'],
  ] as const)('opens the tar in a %s file (%s)', async (packedIn, name) => {
    const inner = await write('x.tar', TAR);
    const file = path.join(await tempDir(), name);
    expect((await testEngine(packJob(packedIn, inner, file))).code).toBe(0);
    const workDir = await tempDir();
    const opened = await openArchive(testEngine, { file, workDir, password: '' });
    expect(opened).toMatchObject({ file, type: 'tar', packedIn });
    expect(opened.entries.map((e) => e.rawPaths)).toEqual([['./a.txt']]);
    expect(path.relative(workDir, opened.listedFile)).not.toMatch(/^\.\./);
    expect(await readFile(opened.listedFile)).toEqual(Buffer.from(TAR));
  });

  it('opens a single packed file', async () => {
    const opened = await open(await write('notes.txt.gz', gzipSync('hello')));
    expect(opened.type).toBe('gzip');
    expect(opened.packedIn).toBeUndefined();
    expect(opened.entries).toHaveLength(1);
  });

  it('names an entry without a name like the archive', async () => {
    const inner = await write('a', 'hello');
    const file = path.join(await tempDir(), 'notes.txt.bz2');
    await testEngine(packJob('bzip2', inner, file));
    expect((await open(file)).entries).toMatchObject([{ path: 'notes.txt', rawPaths: [] }]);
  });

  it('shows the packed file when it is no tar, and removes the unpacked copy', async () => {
    const file = await write('x.tar.gz', gzipSync('not a tar'));
    const workDir = await tempDir();
    const opened = await openArchive(testEngine, { file, workDir, password: '' });
    expect(opened).toMatchObject({ type: 'gzip', listedFile: file });
    expect(await readdir(workDir)).toEqual([]);
  });

  // With few names 7-Zip aborts instead of the text "Wrong password".
  it.each([1, 60])('asks for the password of hidden names (%s files)', async (count) => {
    const file = await hiddenNames(count);
    await expect(open(file)).rejects.toMatchObject({ code: 'passwordNeeded' });
    await expect(open(file, 'x')).rejects.toMatchObject({ code: 'wrongPassword' });
    expect((await open(file, 'secret')).entries).toHaveLength(count);
  });

  it('refuses a file that is no archive, also with a misleading name', async () => {
    // Windows allows no "?" in a name.
    const misleading = process.platform === 'win32' ? [] : ['Wrong password?'];
    for (const name of ['junk.zip', ...misleading]) {
      const junk = await write(name, 'just some text');
      await expect(open(junk)).rejects.toMatchObject({ code: 'notArchive' });
    }
  });

  it.each(['x.zip', 'x.7z', 'x.tar'])('says that a cut off file is damaged (%s)', async (name) => {
    const copy = await write('copy', 'text');
    const file = path.join(await tempDir(), name);
    const type = name.slice(2) as 'zip' | '7z' | 'tar';
    await testEngine(addJob(file, type, [{ path: 'a', copy }], '', false));
    await truncate(file, type === 'tar' ? 700 : (await stat(file)).size - 10);
    await expect(open(file)).rejects.toMatchObject({ code: 'damaged' });
  });

  it('opens a split archive by its first part', async () => {
    const copy = await write('copy', 'x'.repeat(3000));
    const file = path.join(await tempDir(), 's.7z');
    const job = addJob(file, '7z', [{ path: 'big', copy }], '', false);
    await testEngine({ ...job, args: [...job.args, '-v1k', '-mx=0'] });
    const opened = await open(file + '.001');
    expect(opened).toMatchObject({ type: '7z', split: true });
    expect(opened.entries.map((e) => e.path)).toEqual(['big']);
  });

  it('fails clearly for a missing file', async () => {
    const missing = path.join(await tempDir(), 'missing.zip');
    const failed = open(missing);
    await expect(failed).rejects.toBeInstanceOf(ArchiveError);
    await expect(failed).rejects.toMatchObject({ code: 'failed' });
  });

  it('passes a cancel on and removes the unpacked copy', async () => {
    const file = await write('x.tar.gz', gzipSync(TAR));
    const workDir = await tempDir();
    const engine: Engine = async (job, options) => {
      const out = job.mounts.find((mount) => mount.host.startsWith(workDir));
      if (out === undefined) {
        return testEngine(job, options);
      }
      await writeFile(path.join(out.host, 'half.tar'), 'half');
      throw new CanceledError();
    };
    await expect(openArchive(engine, { file, workDir, password: '' })).rejects.toBeInstanceOf(
      CanceledError,
    );
    expect(await readdir(workDir)).toEqual([]);
  });

  it('knows a full disk, and shows no password in the error', async () => {
    const file = await write('x.zip', '');
    const stderr = 'ERROR: errno=51 : No space left on device -psecret';
    const engine: Engine = () => Promise.resolve({ code: 2, stdout: '', stderr });
    const failed = open(file, 'secret', engine);
    await expect(failed).rejects.toMatchObject({ code: 'noSpace' });
    await expect(failed).rejects.not.toThrow('secret');
  });

  it('finds the password message after many other lines, and cuts the text', async () => {
    const stderr = 'ERROR: CRC Failed : file\n'.repeat(200) + 'ERROR: Wrong password? : a\n';
    const engine: Engine = () => Promise.resolve({ code: 2, stdout: '', stderr });
    const failed = open(await write('x.zip', ''), 'secret', engine);
    const error: unknown = await failed.catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'wrongPassword' });
    expect((error as Error).message).toHaveLength(1000);
  });

  it.runIf(process.platform !== 'win32').each(['absolute', 'relative'])(
    'opens an archive behind a link to another folder (%s)',
    async (kind) => {
      const root = await realpath(await tempDir());
      await mkdir(path.join(root, 'real'));
      await mkdir(path.join(root, 'links'));
      for (const [name, data] of [
        ['x.tar', TAR],
        ['y.tar.gz', gzipSync(TAR)],
      ] as const) {
        const real = path.join(root, 'real', name);
        const link = path.join(root, 'links', 'link-' + name);
        await writeFile(real, data);
        await symlink(kind === 'absolute' ? real : path.join('..', 'real', name), link);
        const opened = await open(link);
        expect(opened).toMatchObject({ file: link, type: 'tar' });
        expect(opened.entries.map((e) => e.path)).toEqual(['a.txt']);
        if (name === 'x.tar') {
          expect(opened.listedFile).toBe(real);
        }
      }
    },
  );

  it.each([
    'No space left on device.tar',
    'errno=51 : x.tar',
    'Cannot open encrypted archive.tar',
    'Wrong password? : x.tar',
    'archive : Cannot open encrypted archive.tar',
    'Cannot open the file as archive.tar',
    'There are some data after the end of the payload data : x.tar',
  ])('does not take the error from the name of an entry (%s)', async (name) => {
    const data = gzip(name, TAR);
    data[data.length - 8] = (data[data.length - 8] ?? 0) ^ 0xff; // the checksum
    await expect(open(await write('x.tar.gz', data))).rejects.toMatchObject({ code: 'damaged' });
  });

  it.each(['gzip', 'bzip2', 'xz'] as const)(
    'opens a tar in %s with data after its end',
    async (t) => {
      const file = path.join(await tempDir(), { gzip: 'x.tgz', bzip2: 'x.tbz', xz: 'x.txz' }[t]);
      await testEngine(packJob(t, await write('x.tar', TAR), file));
      await appendFile(file, 'more data than a header');
      const opened = await open(file);
      expect(opened).toMatchObject({ type: 'tar', packedIn: t });
      expect(opened.warning).toBe('There are some data after the end of the payload data');
      expect(opened.entries.map((e) => e.path)).toEqual(['a.txt']);
    },
  );

  it('gives the warnings of 7-Zip', async () => {
    const more = await open(await write('x.tar', Buffer.concat([TAR, Buffer.from('more')])));
    expect(more.warning).toBe('There are data after the end of archive');
    const otherEnding = await open(await write('x.zip', TAR), 'secret');
    expect(otherEnding.warning).toBe('Cannot open the file as [zip] archive');
    expect(await open(await write('x.tar', TAR))).not.toHaveProperty('warning');
  });

  it('gives a warning for exit code 1, without the password', async () => {
    const file = await write('x.zip', '');
    const answer = (stderr: string): Engine => {
      return () => Promise.resolve({ code: 1, stdout: '', stderr });
    };
    const opened = await open(file, 'secret', answer('WARNING: something -psecret'));
    expect(opened.warning).toBe('WARNING: something -p***');
    expect((await open(file, '', answer(''))).warning).toBe(
      '7-Zip opened the archive with a warning.',
    );
  });

  it('gives only ArchiveError for other problems, without the password', async () => {
    await expect(open(await tempDir())).rejects.toMatchObject({
      name: 'ArchiveError',
      code: 'failed',
    });
    const file = await write('x.zip', '');
    const engine: Engine = () => Promise.reject(new Error('crash -psecret'));
    const failed = open(file, 'secret', engine);
    await expect(failed).rejects.toMatchObject({ code: 'failed', message: 'crash -p***' });
    const workDir = path.join(await tempDir(), 'missing');
    const noWorkDir = openArchive(testEngine, {
      file: await write('x.tgz', gzipSync(TAR)),
      workDir,
      password: '',
    });
    await expect(noWorkDir).rejects.toMatchObject({ code: 'failed' });
  });

  it('refuses more than 256 folder levels', async () => {
    const copy = await write('copy', 'text');
    const archive = async (levels: number): Promise<string> => {
      const file = path.join(await tempDir(), 'x.zip');
      // addJob refuses such a name, so the folders and the name come later.
      const job = addJob(file, 'zip', [{ path: 'f', copy }], '', false);
      const dir = '/add/' + 'a/'.repeat(levels);
      const result = await testEngine({
        ...job,
        folders: [dir],
        links: (job.links ?? []).map((link) => ({ ...link, guest: dir + 'f' })),
        files: [{ guest: '/names.txt', text: 'a/'.repeat(levels) + 'f' }],
      });
      expect(result.code).toBe(0);
      return file;
    };
    expect((await open(await archive(256))).entries).toHaveLength(1);
    const failed = open(await archive(257));
    await expect(failed).rejects.toMatchObject({ code: 'failed' });
    await expect(failed).rejects.toThrow('256 folder levels');
  });
});

describe('a tar that must not be changed', () => {
  const header = (text: string): TarEntry => ({ name: 'pax_global_header', text, global: true });
  const comment = header(paxRecord('comment', 'a'.repeat(40)));
  const a = { name: 'a', text: 'a' };

  const cases: [string, TarEntry[], string | undefined][] = [
    ['no header', [a], undefined],
    ['a comment', [comment, a], undefined],
    ['only a comment', [comment], undefined],
    ['a comment later', [a, comment], 'globalHeader'],
    ['two comments', [comment, comment, a], 'globalHeader'],
    ['a second one at the end', [comment, a, comment], 'globalHeader'],
    ['another key', [header(paxRecord('mtime', '5')), a], 'globalHeader'],
    ['two keys', [header(paxRecord('comment', 'x') + paxRecord('uid', '5')), a], 'globalHeader'],
    [
      'a link before its target',
      [
        { name: 'x', text: 'x' },
        { name: 'h', hardLink: 'x' },
      ],
      'hardLinks',
    ],
    [
      'a link after its target',
      [
        { name: 'x', text: 'x' },
        { name: 'z', hardLink: 'x' },
      ],
      undefined,
    ],
    // "/" comes before all other characters.
    [
      'a folder name',
      [
        { name: 'a b', text: 'x' },
        { name: 'a/b', hardLink: 'a b' },
      ],
      'hardLinks',
    ],
    [
      'a raw name',
      [
        { name: 'x', text: 'x' },
        { name: './z', hardLink: 'x' },
      ],
      'hardLinks',
    ],
    ['a missing target', [a, { name: 'h', hardLink: 'x' }], undefined],
  ];

  it.each(cases)('%s', async (_, entries, reason) => {
    const tar = buildTar(entries);
    expect((await open(await write('x.tar', tar))).readOnly).toBe(reason);
    expect((await open(await write('x.tar.gz', gzipSync(tar)))).readOnly).toBe(reason);
  });

  it('gives a clear text when 7-Zip aborts', async () => {
    const engine: Engine = () =>
      Promise.resolve({ code: 'aborted', stdout: '', stderr: 'Aborted(undefined)\n' });
    const error: unknown = await open(await write('x.tar', buildTar([a])), '', engine).catch(
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject({
      code: 'failed',
      message: '7-Zip stopped because of an internal error.',
    });
  });
});
