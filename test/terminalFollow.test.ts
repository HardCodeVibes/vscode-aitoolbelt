// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

import { buildSync } from 'esbuild';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { followerOptions } from '../scripts/build/follower';
import { follow, type FollowMessage } from '../src/terminals/follow';
import { quoteForSh, recordCommand } from '../src/terminals/record';
import { Timing } from '../src/terminals/timing';

const ROOT = path.join(__dirname, '..');
const ID = '0b0e7a52-3c1d-4b7e-9a55-0f6f3c2d1e4b';
const INFO = [
  'H 0.000000 START_TIME 2026-12-30 22:03:23+00:00',
  'H 0.000000 TERM xterm',
  'H 0.000000 TTY /dev/pts/2',
  'H 0.000000 COLUMNS 120',
  'H 0.000000 LINES 40',
  'H 0.000000 SHELL /bin/zsh',
  "H 0.000000 COMMAND exec 'claude' 'ä'",
  'H 0.000000 TIMING_LOG /x/time',
  'H 0.000000 OUTPUT_LOG /x/out',
];
const FIRST_LINE =
  'Script started on 2026-12-30 22:03:23+00:00 ' +
  `[COMMAND="exec 'claude' 'ä'" TERM="xterm" TTY="/dev/pts/2" COLUMNS="120" LINES="40"]\n`;

let script: string;
beforeAll(() => {
  const built = buildSync({ ...followerOptions(ROOT), write: false });
  script = built.outputFiles[0]?.text ?? '';
});

describe('dist/follower.js', () => {
  it('fits into a command line of Windows and is in the .vsix file', () => {
    expect(script.length).toBeGreaterThan(500);
    expect(Buffer.byteLength(script)).toBeLessThan(8 * 1024);
    // The script that records does not belong in here.
    expect(script).not.toContain('fallocate');
    expect(fs.readFileSync(path.join(ROOT, '.vscodeignore'), 'utf8').split('\n')).toContain(
      '!dist/follower.js',
    );
    expect(fs.readFileSync(path.join(ROOT, 'esbuild.mjs'), 'utf8')).toContain(
      "outfile: 'dist/follower.js'",
    );
  });
});

describe('Timing', () => {
  it('reads sizes', () => {
    const text = 'H 0 COLUMNS 120\nH 0 LINES 40\nO 0.1 8\nS 0.9 SIGWINCH ROWS=50 COLS=90\n';
    const whole = new Timing();
    whole.add(text);
    const parts = new Timing();
    for (const char of text) {
      parts.add(char);
    }
    for (const timing of [whole, parts]) {
      expect(timing.sizeAt(0)).toEqual({ cols: 120, rows: 40 });
      expect(timing.sizeAt(7)).toEqual({ cols: 120, rows: 40 });
      expect(timing.sizeAt(8)).toEqual({ cols: 90, rows: 50 });
      expect(timing.nextSizeAfter(0)).toBe(8);
      expect(timing.nextSizeAfter(8)).toBe(Infinity);
      expect(timing.total).toBe(8);
    }
  });

  it('has no size when the terminal has none', () => {
    const timing = new Timing();
    timing.add('H 0.000000 COLUMNS -1\nH 0.000000 LINES -1\nS 0.1 SIGWINCH ROWS=0 COLS=0\n');
    expect(timing.sizeAt(0)).toBeUndefined();
  });

  it('knows the length of the first line of the output', () => {
    const lengthOf = (lines: string[]) => {
      const timing = new Timing();
      timing.add(Buffer.from(`${lines.join('\n')}\n`).toString('latin1'));
      return timing.firstLineLength();
    };
    expect(lengthOf(INFO)).toBe(Buffer.byteLength(FIRST_LINE));
    // `script` writes "(null)" here when TERM is not set, but nothing into the output.
    expect(lengthOf(INFO.map((line) => line.replace('TERM xterm', 'TERM (null)')))).toBe(
      Buffer.byteLength(FIRST_LINE.replace(' TERM="xterm"', '')),
    );
  });
});

/** Writes a recording as `script` does. */
class Recording {
  readonly folder: string;
  constructor(recordings: string) {
    this.folder = path.join(recordings, ID);
    fs.mkdirSync(this.folder, { recursive: true });
    fs.writeFileSync(this.file('out'), FIRST_LINE);
    fs.writeFileSync(this.file('time'), `${INFO.join('\n')}\n`);
  }
  file(name: string): string {
    return path.join(this.folder, name);
  }
  write(data: string | Buffer): void {
    fs.appendFileSync(this.file('out'), data);
    fs.appendFileSync(this.file('time'), `O 0.100000 ${String(Buffer.byteLength(data))}\n`);
  }
  resize(cols: number, rows: number): void {
    fs.appendFileSync(
      this.file('time'),
      `S 0.100000 SIGWINCH ROWS=${String(rows)} COLS=${String(cols)}\n`,
    );
  }
  /** First `cut`, then the hole. `offset` counts the bytes of the program. */
  cut(offset: number): void {
    const place = Buffer.byteLength(FIRST_LINE) + offset;
    fs.writeFileSync(this.file('cut.new'), `${String(place)}\n`);
    fs.renameSync(this.file('cut.new'), this.file('cut'));
    const out = fs.openSync(this.file('out'), 'r+');
    fs.writeSync(out, Buffer.alloc(place), 0, place, 0);
    fs.closeSync(out);
  }
  end(): void {
    fs.appendFileSync(
      this.file('out'),
      '\nScript done on 2026-12-30 22:03:23+00:00 [COMMAND_EXIT_CODE="0"]\n',
    );
    fs.appendFileSync(this.file('time'), 'H 0.000000 DURATION 1.0\nH 0.000000 EXIT_CODE 0\n');
  }
}

/** Joins data that follows each other, so a test does not depend on the parts. */
function joined(messages: readonly FollowMessage[]): (FollowMessage | string)[] {
  const result: (FollowMessage | string)[] = [];
  let bytes: Buffer[] = [];
  const flush = () => {
    if (bytes.length > 0) {
      result.push(Buffer.concat(bytes).toString());
      bytes = [];
    }
  };
  for (const message of messages) {
    if (message.kind === 'data') {
      bytes.push(Buffer.from(message.data, 'base64'));
    } else {
      flush();
      result.push(message);
    }
  }
  flush();
  return result;
}

const START = { kind: 'start', isCut: false };
const CUT_START = { kind: 'start', isCut: true };
const SIZE = { kind: 'size', cols: 120, rows: 40 };

// The program only ever runs in a Linux container. macOS is near enough to test it there too.
describe.skipIf(process.platform === 'win32')('the follower', () => {
  let recordings: string;
  let stops: (() => void)[];

  beforeEach(() => {
    recordings = fs.mkdtempSync(path.join(os.tmpdir(), 'aitoolbelt-follow-'));
    stops = [];
  });
  afterEach(() => {
    for (const stop of stops) {
      stop();
    }
    fs.rmSync(recordings, { recursive: true, force: true, maxRetries: 5 });
  });

  function environment(env: Record<string, string> = {}): NodeJS.ProcessEnv {
    return { ...process.env, AITOOLBELT_RECORDINGS: recordings, ...env };
  }

  /** `follow` with the real program, but without Docker. */
  function start(id = ID, env: Record<string, string> = {}) {
    const messages: FollowMessage[] = [];
    const onEnd = vi.fn<(reason: 'closed' | 'failed') => void>();
    let child: ChildProcess | undefined;
    const follower = follow({
      id,
      cwd: recordings,
      script,
      on: (message) => messages.push(message),
      onEnd,
      spawn: ((_command: string, args: string[], options: object) => {
        child = spawn(process.execPath, args.slice(5), { ...options, env: environment(env) });
        return child;
      }) as unknown as typeof spawn,
    });
    stops.push(() => {
      follower.stop();
      child?.kill('SIGKILL');
    });
    return { follower, messages, onEnd, child: () => child };
  }

  /** Only the program. */
  function run(args: string[], env: Record<string, string> = {}) {
    const child = spawn(process.execPath, ['-e', script, ...args], {
      env: environment(env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => undefined);
    stops.push(() => child.kill('SIGKILL'));
    const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
    return { child, ended };
  }

  it('sends the past, then new output', async () => {
    const recording = new Recording(recordings);
    recording.write('hello ä\r\n');
    const { messages } = start();
    await vi.waitFor(() => {
      expect(joined(messages)).toEqual([START, SIZE, 'hello ä\r\n']);
    }, 5000);
    const before = Date.now();
    recording.write('more');
    await vi.waitFor(
      () => {
        expect(joined(messages)).toEqual([START, SIZE, 'hello ä\r\nmore']);
      },
      { timeout: 5000, interval: 10 },
    );
    expect(Date.now() - before).toBeLessThan(500);
  });

  it('keeps every byte and sends small parts', async () => {
    const recording = new Recording(recordings);
    // Not a multiple of the size of a part, so characters are cut.
    const text = 'aäöü€😀\x1b[31m'.repeat(20_000);
    recording.write(text);
    const { messages } = start();
    await vi.waitFor(() => {
      expect(joined(messages)[2]).toBe(text);
    }, 5000);
    for (const message of messages) {
      expect(JSON.stringify(message).length).toBeLessThan(66_000);
    }
  });

  it('puts sizes between the data', async () => {
    const recording = new Recording(recordings);
    recording.write('one');
    recording.resize(90, 50);
    recording.write('two');
    recording.resize(80, 20);
    const { messages } = start();
    const first = [START, SIZE, 'one', { kind: 'size', cols: 90, rows: 50 }, 'two'];
    await vi.waitFor(() => {
      expect(joined(messages)).toEqual([...first, { kind: 'size', cols: 80, rows: 20 }]);
    }, 5000);
    recording.write('three');
    await vi.waitFor(() => {
      expect(joined(messages).slice(5)).toEqual([{ kind: 'size', cols: 80, rows: 20 }, 'three']);
    }, 5000);
  });

  it('starts after the cut', async () => {
    const recording = new Recording(recordings);
    recording.write('old\nhalf');
    recording.resize(90, 50);
    recording.write(' line\r\nnew\n');
    recording.cut(6);
    const { messages } = start();
    await vi.waitFor(() => {
      expect(joined(messages)).toEqual([CUT_START, { kind: 'size', cols: 90, rows: 50 }, 'new\n']);
    }, 5000);
  });

  it('starts at an escape code when there is no new line after the cut', async () => {
    const recording = new Recording(recordings);
    recording.write('old;5m\x1b[2Hscreen');
    recording.cut(3);
    const { messages } = start();
    await vi.waitFor(() => {
      expect(joined(messages)).toEqual([CUT_START, SIZE, '\x1b[2Hscreen']);
    }, 5000);
  });

  it('starts again when the hole is faster than the reader', async () => {
    const recording = new Recording(recordings);
    const line = `${'x'.repeat(99)}\n`;
    recording.write(line.repeat(30_000));
    const { child } = run([ID]);
    // Nobody reads, so the program waits with most of the data.
    await new Promise((resolve) => child.stdout.once('readable', resolve));
    await new Promise((resolve) => setTimeout(resolve, 300));
    recording.cut(2_500_050);
    const messages: FollowMessage[] = [];
    createInterface({ input: child.stdout }).on('line', (text) => {
      messages.push(JSON.parse(text) as FollowMessage);
    });
    await vi.waitFor(() => {
      const [start1, size1, past, ...rest] = joined(messages);
      expect([start1, size1]).toEqual([START, SIZE]);
      expect(rest).toEqual([CUT_START, SIZE, line.repeat(4999)]);
      expect(typeof past === 'string' && past.replaceAll(line, '')).toMatch(/^x*$/);
    }, 5000);
  });

  it('starts again when the cut is after all that it knew', async () => {
    const recording = new Recording(recordings);
    const line = `${'x'.repeat(99)}\n`;
    recording.write(line.repeat(20_000));
    const { child } = run([ID]);
    await new Promise((resolve) => child.stdout.once('readable', resolve));
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The program waits in the middle of the first 2 MB, and does not know the next ones.
    recording.write(line.repeat(20_000));
    recording.cut(3_500_050);
    const messages: FollowMessage[] = [];
    createInterface({ input: child.stdout }).on('line', (text) => {
      messages.push(JSON.parse(text) as FollowMessage);
    });
    await vi.waitFor(() => {
      expect(joined(messages).slice(3)).toEqual([CUT_START, SIZE, line.repeat(4999)]);
    }, 5000);
  });

  it('waits when the cut is ahead of the timing file', async () => {
    const recording = new Recording(recordings);
    recording.write('old\n');
    fs.appendFileSync(recording.file('out'), 'half\nnew\n');
    recording.cut(6);
    const { messages, onEnd } = start();
    await vi.waitFor(() => {
      expect(joined(messages)).toEqual([CUT_START]);
    }, 5000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.appendFileSync(recording.file('time'), 'O 0.100000 9\n');
    await vi.waitFor(() => {
      expect(joined(messages)).toEqual([CUT_START, SIZE, 'new\n']);
    }, 5000);
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('waits for a recording that is just starting', async () => {
    const { messages, onEnd } = start();
    await new Promise((resolve) => setTimeout(resolve, 600));
    new Recording(recordings).write('hello');
    await vi.waitFor(() => {
      expect(joined(messages)).toEqual([START, SIZE, 'hello']);
    }, 5000);
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('says when the terminal is closed, after the last output', async () => {
    const recording = new Recording(recordings);
    recording.write('hello');
    const { messages, onEnd } = start();
    await vi.waitFor(() => {
      expect(joined(messages)).toContain('hello');
    }, 5000);
    recording.write(' bye');
    recording.end();
    fs.rmSync(recording.folder, { recursive: true });
    await vi.waitFor(() => {
      expect(onEnd).toHaveBeenCalled();
    }, 5000);
    expect(joined(messages)).toEqual([START, SIZE, 'hello bye', { kind: 'end' }]);
    expect(onEnd.mock.calls).toEqual([['closed']]);
  });

  it('says that a terminal is closed that is not there, or whose process is gone', async () => {
    const missing = start(randomUUID());
    const recording = new Recording(recordings);
    recording.write('last');
    fs.writeFileSync(recording.file('pid'), `${String(spawnSync('true').pid)}\n`);
    const dead = start();
    await vi.waitFor(() => {
      expect(missing.onEnd.mock.calls).toEqual([['closed']]);
      expect(dead.onEnd.mock.calls).toEqual([['closed']]);
    }, 5000);
    expect(joined(dead.messages)).toContain('last');
  });

  it('ends without a sign of life', async () => {
    new Recording(recordings).write('x');
    const silent = run([ID], { AITOOLBELT_SILENCE: '1' });
    const kept = run([ID], { AITOOLBELT_SILENCE: '1' });
    silent.child.stdout.resume();
    kept.child.stdout.resume();
    const timer = setInterval(() => {
      kept.child.stdin.write('\n');
    }, 200);
    try {
      expect(await silent.ended).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(kept.child.exitCode).toBeNull();
    } finally {
      clearInterval(timer);
    }
    expect(await kept.ended).toBe(0);
  });

  it('ends when its input closes, also by stop()', async () => {
    new Recording(recordings).write('x');
    const { child, ended } = run([ID]);
    child.stdout.resume();
    child.stdin.end();
    expect(await ended).toBe(0);

    const followed = start();
    await vi.waitFor(() => {
      expect(joined(followed.messages)).toContain('x');
    }, 5000);
    followed.follower.stop();
    await vi.waitFor(() => {
      expect(followed.child()?.exitCode).toBe(0);
    }, 5000);
    expect(followed.onEnd).not.toHaveBeenCalled();
  });

  it('refuses a wrong id in the container too', async () => {
    for (const args of [['../x'], [`${ID}/..`], []]) {
      const { child, ended } = run(args);
      let output = '';
      child.stdout.on('data', (data) => (output += String(data)));
      child.stderr.on('data', (data) => (output += String(data)));
      expect(await ended).toBe(1);
      expect(output).toBe('');
    }
  });

  describe.runIf(process.platform === 'linux')('with the real recording', () => {
    /** Runs a command as in a container terminal with 90 columns and 30 rows. */
    function open(command: string[], env: Record<string, string> = {}) {
      const id = randomUUID();
      const ttyFile = path.join(recordings, 'tty');
      const line = [
        `tty >${quoteForSh([ttyFile])}`,
        'stty cols 90 rows 30',
        `exec ${quoteForSh(recordCommand(id, command))}`,
      ].join('; ');
      const child = spawn('script', ['-qefc', line, '/dev/null'], {
        env: environment({ SHELL: '/bin/sh', ...env }),
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      child.stdout.resume();
      stops.push(() => child.kill('SIGKILL'));
      return {
        id,
        child,
        folder: path.join(recordings, id),
        resize: (cols: number, rows: number) => {
          const tty = fs.readFileSync(ttyFile, 'utf8').trim();
          spawnSync('stty', ['-F', tty, 'cols', String(cols), 'rows', String(rows)]);
        },
      };
    }

    it('follows a terminal from its start to its end', async () => {
      const terminal = open([
        'sh',
        '-c',
        'trap "stty size" WINCH; echo "it\'s ä"; while [ ! -e "$0" ]; do sleep 0.02; done; printf bye',
        path.join(recordings, 'stop'),
      ]);
      await vi.waitFor(() => {
        expect(fs.existsSync(path.join(terminal.folder, 'time'))).toBe(true);
      }, 5000);
      const { messages, onEnd } = start(terminal.id);
      const first = [START, { kind: 'size', cols: 90, rows: 30 }, "it's ä\r\n"];
      await vi.waitFor(() => {
        expect(joined(messages)).toEqual(first);
      }, 5000);
      terminal.resize(70, 20);
      const second = [...first, { kind: 'size', cols: 70, rows: 20 }];
      await vi.waitFor(() => {
        expect(joined(messages)).toEqual([...second, '20 70\r\n']);
      }, 5000);
      fs.writeFileSync(path.join(recordings, 'stop'), '');
      await vi.waitFor(() => {
        expect(onEnd.mock.calls).toEqual([['closed']]);
      }, 5000);
      expect(joined(messages)).toEqual([...second, '20 70\r\nbye', { kind: 'end' }]);
    });

    it('makes the program draw again after a cut, and gives the size back', async () => {
      const terminal = open(
        [
          'sh',
          '-c',
          'head -c 17000000 /dev/zero | tr "\\0" x; echo; echo ready;' +
            'trap "stty size" WINCH; while :; do sleep 0.02; done',
        ],
        { AITOOLBELT_PAUSE: '0.1' },
      );
      await vi.waitFor(() => {
        const size = fs.statSync(path.join(terminal.folder, 'out')).size;
        const cut = Number(fs.readFileSync(path.join(terminal.folder, 'cut'), 'utf8'));
        expect(size).toBeGreaterThan(17_000_000);
        expect(cut).toBe(size - 16 * 1024 * 1024);
      }, 15_000);
      const { messages } = start(terminal.id);
      await vi.waitFor(() => {
        const [first, size, text, ...rest] = joined(messages);
        expect([first, size, rest]).toEqual([CUT_START, { kind: 'size', cols: 90, rows: 30 }, []]);
        expect(typeof text === 'string' && text.slice(-40)).toMatch(
          /x\r\nready\r\n30 89\r\n30 90\r\n$/,
        );
      }, 10_000);
    }, 30_000);
  });
});

describe('follow', () => {
  /** A `docker` that only does what the test says. */
  function fake() {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      exitCode: null,
      signalCode: null,
      kill: vi.fn(() => true),
    });
    const spawned = vi.fn(() => child);
    const messages: FollowMessage[] = [];
    const onEnd = vi.fn<(reason: 'closed' | 'failed') => void>();
    const begin = (id = ID) =>
      follow({
        id,
        cwd: '/project',
        script: 'the script',
        on: (message) => messages.push(message),
        onEnd,
        spawn: spawned as unknown as typeof spawn,
      });
    const send = async (text: string) => {
      child.stdout.write(text);
      await new Promise<void>((resolve) => {
        process.nextTick(resolve);
      });
      await Promise.resolve();
    };
    return { child, spawned, messages, onEnd, begin, send };
  }
  const line = (message: unknown) => `${JSON.stringify(message)}\n`;

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts without a shell', () => {
    const { spawned, begin } = fake();
    begin();
    expect(spawned.mock.calls).toEqual([
      [
        'docker',
        ['compose', 'exec', '-T', 'dev', 'node', '-e', 'the script', ID],
        // stderr can have output of the terminal, so nobody reads it.
        { cwd: '/project', stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
      ],
    ]);
  });

  it('refuses a wrong id', () => {
    const { spawned, begin } = fake();
    for (const id of ['', 'x', '../..', `${ID} `, `${ID}\n`, `-${ID}`]) {
      expect(() => begin(id)).toThrow();
    }
    expect(spawned).not.toHaveBeenCalled();
  });

  it('goes on after a long silence', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { child, messages, onEnd, begin, send } = fake();
    const follower = begin();
    await send(line(START));
    for (let second = 0; second < 90; second += 20) {
      follower.keep();
      vi.advanceTimersByTime(20_000);
    }
    expect(String(child.stdin.read())).toBe('\n'.repeat(5));
    await send(line({ kind: 'data', data: 'eA==' }));
    expect(messages).toEqual([START, { kind: 'data', data: 'eA==' }]);
    expect(onEnd).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('says when Docker fails', async () => {
    const ended = fake();
    ended.begin();
    ended.child.emit('close', 1);
    const missing = fake();
    missing.begin();
    missing.child.emit('error', new Error('spawn docker ENOENT'));
    missing.child.emit('close', -2);
    const stopped = fake();
    stopped.begin();
    await stopped.send(line(START));
    stopped.child.emit('close', 137);
    for (const { onEnd } of [ended, missing, stopped]) {
      expect(onEnd.mock.calls).toEqual([['failed']]);
    }
  });

  it('gives on only what it knows, also in pieces', async () => {
    const { messages, onEnd, begin, send } = fake();
    begin();
    const text = line({ ...START, more: 1 }) + line(SIZE) + line({ kind: 'end' }) + line(SIZE);
    for (const char of text) {
      await send(char);
    }
    expect(messages).toEqual([START, SIZE, { kind: 'end' }]);
    expect(onEnd.mock.calls).toEqual([['closed']]);
  });

  it.each([
    ['no JSON', 'secret\n'],
    ['no object', 'null\n'],
    ['an unknown kind', line({ kind: 'other' })],
    ['data before the start', line({ kind: 'data', data: 'eA==' })],
    ['a wrong start', line({ kind: 'start', isCut: 1 })],
    ['a size of 0', line(START) + line({ kind: 'size', cols: 0, rows: 5 })],
    ['a very big size', line(START) + line({ kind: 'size', cols: 5, rows: 100_000 })],
    ['a size with a fraction', line(START) + line({ kind: 'size', cols: 5.5, rows: 5 })],
    ['data that is no Base64', line(START) + line({ kind: 'data', data: 'e$==' })],
    ['data that is no text', line(START) + line({ kind: 'data', data: 5 })],
    ['a line that is too long', line(START) + line({ kind: 'data', data: 'e'.repeat(200_000) })],
    ['a line without an end', 'x'.repeat(200_001)],
  ])('ends at %s', async (_name, text) => {
    const { child, messages, onEnd, begin, send } = fake();
    begin();
    await send(text);
    expect(onEnd.mock.calls).toEqual([['failed']]);
    expect(messages.filter(({ kind }) => kind !== 'start')).toEqual([]);
    await send(line(START));
    child.emit('close', 0);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(messages.length).toBeLessThan(2);
    expect(child.stdin.writableEnded).toBe(true);
  });

  it('is quiet after stop()', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { child, messages, onEnd, begin, send } = fake();
    const follower = begin();
    follower.stop();
    follower.stop();
    follower.keep();
    expect(child.stdin.writableEnded).toBe(true);
    await send(line(START));
    // The program gets some time to see the end of its input. Then nothing may stay here.
    vi.advanceTimersByTime(1000);
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.stdin.emit('error', new Error('EPIPE'));
    child.emit('close', null);
    expect(messages).toEqual([]);
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('can be stopped by a message', async () => {
    const { child, spawned, onEnd } = fake();
    const seen: string[] = [];
    const follower = follow({
      id: ID,
      cwd: '/project',
      script: '',
      on: ({ kind }) => {
        seen.push(kind);
        follower.stop();
      },
      onEnd,
      spawn: spawned as unknown as typeof spawn,
    });
    child.stdout.write(line(START) + line(SIZE) + line({ kind: 'end' }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(seen).toEqual(['start']);
    expect(onEnd).not.toHaveBeenCalled();
  });
});
