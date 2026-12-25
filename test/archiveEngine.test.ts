// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import process from 'node:process';
import { describe, expect, it, vi } from 'vitest';

import { CanceledError, createEngine } from '../src/archives/engine/client';
import { type SevenZipFactory, type SevenZipJob, runJob } from '../src/archives/engine/core';
import { buildTar, tempDir, testEngine } from './helpers/sevenZip';

function job(dir: string, ...args: string[]): SevenZipJob {
  return { args, mounts: [{ host: dir, guest: '/m' }] };
}

/** A module that writes the given text and then returns or throws. */
function fakeFactory(
  out: string,
  errText: string,
  end: number | Error,
  files: object = { streams: [] },
): SevenZipFactory {
  return (options) => {
    let stdout: (byte: number | null) => void = () => undefined;
    let stderr = stdout;
    const fs = {
      init: (_in: unknown, o: typeof stdout, e: typeof stdout) => {
        stdout = o;
        stderr = e;
      },
      mkdirTree: () => undefined,
      ...files,
    };
    const module = {
      FS: fs,
      NODEFS: {},
      callMain: () => {
        // 7-Zip writes signed bytes.
        new Int8Array(Buffer.from(out)).forEach(stdout);
        new Int8Array(Buffer.from(errText)).forEach(stderr);
        if (end instanceof Error) {
          throw end;
        }
        return end;
      },
    };
    const { preRun } = options as { preRun: ((m: unknown) => void)[] };
    preRun.forEach((run) => {
      run(module);
    });
    return Promise.resolve(module) as unknown as ReturnType<SevenZipFactory>;
  };
}

describe('runJob with 7-Zip', () => {
  it('packs and lists with real folders', async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'a.txt'), 'hello');
    const result = await testEngine(job(dir, 'a', '-tzip', '/m/x.zip', '/m/a.txt'));
    expect(result.code).toBe(0);
    const list = await testEngine(job(dir, 'l', '-slt', '/m/x.zip'));
    expect(list.stdout).toContain('Path = a.txt');
  });

  it('returns "aborted" and works again after it', async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'a.txt'), 'a');
    await writeFile(path.join(dir, 'b.txt'), 'b');
    await testEngine(job(dir, 'a', '-tgzip', '/m/x.gz', '/m/a.txt'));
    const first = await testEngine(job(dir, 'a', '-tgzip', '/m/x.gz', '/m/b.txt'));
    const second = await testEngine(job(dir, 'l', '/m/x.gz'));
    expect(first.code).toBe('aborted');
    expect(first.stdout).toContain('7-Zip');
    expect(first.stderr).not.toBe('');
    expect(second.code).toBe(0);
  });

  it('keeps UTF-8 names', async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'ü b.txt'), 'x');
    await testEngine(job(dir, 'a', '-tzip', '/m/x.zip', '/m/ü b.txt'));
    const list = await testEngine(job(dir, 'l', '-slt', '/m/x.zip'));
    expect(list.stdout).toContain('Path = ü b.txt');
  });

  it('reports progress before the end', async () => {
    const dir = await tempDir();
    // Small but slow: random data at -mx=9. 7-Zip reports a value about every 200 ms.
    await writeFile(path.join(dir, 'f.bin'), randomBytes(2 * 1024 * 1024));
    const archive = path.join(dir, 'x.zip');
    const values: number[] = [];
    const sizes: number[] = [];
    const args = ['a', '-tzip', '-mx=9', '-bsp1', '/m/x.zip', '/m/f.bin'];
    await testEngine(job(dir, ...args), {
      onProgress: (percent) => {
        values.push(percent);
        sizes.push(statSync(archive, { throwIfNoEntry: false })?.size ?? 0);
      },
    });
    expect(values.length).toBeGreaterThan(1);
    expect(values).toEqual([...new Set(values)].sort((a, b) => a - b));
    // The values came while 7-Zip was still writing the archive.
    expect(sizes[1]).toBeLessThan(statSync(archive).size);
  }, 60_000);

  it('lists names that contain the password argument unchanged', async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'my-page.txt'), 'x');
    await testEngine(job(dir, 'a', '-tzip', '-pa', '/m/x.zip', '/m/my-page.txt'));
    const list = await testEngine(job(dir, 'l', '-slt', '-pa', '/m/x.zip'));
    expect(list.stdout).toContain('Path = my-page.txt');
  });

  it('gives a clear error for a missing mount folder', async () => {
    const missing = path.join(await tempDir(), 'missing');
    await expect(testEngine(job(missing, 'l', '/m/x.zip'))).rejects.toThrow(
      `7-Zip could not use the files (errno 44): ${missing}`,
    );
  });

  it('gives a clear error for a link that exists already', async () => {
    const link = { guest: '/l', target: '/t' };
    await expect(testEngine({ args: ['i'], mounts: [], links: [link, link] })).rejects.toThrow(
      '7-Zip could not use the files (errno 20): /l',
    );
  });

  it('uses list files, links and cwd of the memory file system', async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'a.txt'), 'linked');
    const result = await testEngine({
      args: ['a', '-tzip', '/m/x.zip', '@/work/list.txt'],
      cwd: '/work/tree',
      mounts: [{ host: dir, guest: '/m' }],
      folders: ['/work', '/work/tree', '/work/tree/sub'],
      files: [{ guest: '/work/list.txt', text: 'sub/n.txt\n' }],
      links: [{ guest: '/work/tree/sub/n.txt', target: '/m/a.txt' }],
    });
    expect(result.code).toBe(0);
    const list = await testEngine(job(dir, 'l', '-slt', '/m/x.zip'));
    expect(list.stdout).toContain('Path = sub/n.txt');
    expect(list.stdout).toContain('Size = 6');
  });

  it('lists a tar file of the test helper with raw names and links', async () => {
    const dir = await tempDir();
    await writeFile(
      path.join(dir, 'x.tar'),
      buildTar([
        { name: 'd', folder: true },
        { name: './a', text: 'abc' },
        { name: '../b', text: '' },
        { name: 's', link: 'a' },
        { name: 'h', hardLink: './a' },
      ]),
    );
    const list = await testEngine(job(dir, 'l', '-slt', '/m/x.tar'));
    expect(list.code).toBe(0);
    for (const line of ['Path = d', 'Path = ./a', 'Path = ../b', 'Symbolic Link = a']) {
      expect(list.stdout).toContain(line);
    }
    expect(list.stdout).toContain('Hard Link = ./a');
  });

  it('does not change the exit code of the process', async () => {
    const before = process.exitCode;
    const dir = await tempDir();
    await writeFile(path.join(dir, 'x.zip'), 'no archive');
    const result = await testEngine(job(dir, 'l', '/m/x.zip'));
    expect(result.code).toBe(2);
    expect(process.exitCode).toBe(before);
  });
});

describe('runJob output', () => {
  const none: SevenZipJob = { args: [], mounts: [] };

  it('reads each progress value once and only rising', async () => {
    const out =
      'Path = 7%\n  0%\b\b\b\b    \b\b\b\b 12% 1 + 90%.txt\b\b 12%\b\b  5%\b\b100%\r101%\n';
    const values: number[] = [];
    const result = await runJob(fakeFactory(out, '', 0), none, (value) => values.push(value));
    expect(values).toEqual([0, 12, 100]);
    expect(result.stdout).toBe(out);
  });

  it('keeps the last output when 7-Zip aborts', async () => {
    const factory = fakeFactory('last ü', 'boom', new Error('abort'));
    expect(await runJob(factory, none)).toEqual({
      code: 'aborted',
      stdout: 'last ü',
      stderr: 'boom',
    });
  });

  it('closes the real files that are still open after an abort', async () => {
    const [inMemory, first, second] = [{}, { nfd: 7 }, { nfd: 8 }];
    const close = vi.fn((stream: object) => {
      if (stream === first) {
        throw new Error('EIO');
      }
    });
    const files = { streams: [inMemory, null, first, second], close };
    const result = await runJob(fakeFactory('', '', new Error('abort'), files), none);
    expect(result.code).toBe('aborted');
    expect(close.mock.calls).toEqual([[first], [second]]);
  });

  it('does not change the output when it contains the password argument', async () => {
    const factory = fakeFactory('my-page.txt -pa', 'bad: -pa', 2);
    const result = await runJob(factory, { args: ['l', '-pa'], mounts: [] });
    expect(result).toEqual({ code: 2, stdout: 'my-page.txt -pa', stderr: 'bad: -pa' });
  });

  it('does not read a percent value from a long text', async () => {
    const out = '  123456%\n    5abc%\n     7%\b\b 8%';
    const values: number[] = [];
    await runJob(fakeFactory(out, '', 0), none, (value) => values.push(value));
    expect(values).toEqual([8]);
  });

  it('removes password arguments from errors', async () => {
    const factory: SevenZipFactory = () => Promise.reject(new Error('cannot run -psecret'));
    await expect(runJob(factory, { args: ['-psecret'], mounts: [] })).rejects.toThrow(
      'cannot run -p***',
    );
  });
});

// A fake Worker: the first argument of the job says what it does.
const FAKE_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const [mode] = workerData.args;
if (mode === 'crash') { throw new Error('boom ' + workerData.args[1]); }
if (mode === 'exit') { process.exit(3); }
if (mode === 'hang') { parentPort.postMessage({ type: 'progress', percent: 1 }); for (;;) {} }
if (mode === 'fail') { parentPort.postMessage({ type: 'error', message: 'no package' }); }
if (mode === 'ok') {
  parentPort.postMessage({ type: 'progress', percent: 50 });
  parentPort.postMessage({ type: 'done', result: { code: 0, stdout: 'out', stderr: '' } });
}
`;

async function fakeEngine() {
  const file = path.join(await tempDir(), 'fake-worker.cjs');
  await writeFile(file, FAKE_WORKER);
  return createEngine(file);
}

describe('createEngine', () => {
  const run = (...args: string[]): SevenZipJob => ({ args, mounts: [] });

  it('returns the result and the progress of the Worker', async () => {
    const engine = await fakeEngine();
    const onProgress = vi.fn();
    const result = await engine(run('ok'), { onProgress });
    expect(result).toEqual({ code: 0, stdout: 'out', stderr: '' });
    expect(onProgress.mock.calls).toEqual([[50]]);
  });

  it('stops the Worker on abort', async () => {
    const engine = await fakeEngine();
    const controller = new AbortController();
    const hanging = engine(run('hang'), {
      signal: controller.signal,
      onProgress: () => {
        controller.abort();
      },
    });
    await expect(hanging).rejects.toBeInstanceOf(CanceledError);
  });

  it('does not start a Worker after an abort', async () => {
    const engine = createEngine('/missing/worker.js');
    await expect(engine(run('ok'), { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(
      CanceledError,
    );
  });

  it('fails with the error of onProgress', async () => {
    const engine = await fakeEngine();
    const hanging = engine(run('hang'), {
      onProgress: () => {
        throw new Error('bad callback');
      },
    });
    await expect(hanging).rejects.toThrow('bad callback');
  });

  it('fails when the Worker exits', async () => {
    const engine = await fakeEngine();
    await expect(engine(run('exit'))).rejects.toThrow('exit code 3');
  });

  it('fails when the Worker reports an error', async () => {
    const engine = await fakeEngine();
    await expect(engine(run('fail'))).rejects.toThrow('no package');
  });

  it('does not put the password into the error of a crash', async () => {
    const engine = await fakeEngine();
    await expect(engine(run('crash', '-psecret'))).rejects.toThrow(/boom -p\*\*\*$/);
  });

  it('fails when the Worker file does not exist', async () => {
    const engine = createEngine(path.join(await tempDir(), 'missing.js'));
    await expect(engine(run('ok'))).rejects.toThrow();
  });
});
