// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  endCommand,
  RECORDINGS_FOLDER,
  RECORD_NAME,
  RECORD_SCRIPT,
  quoteForSh,
  recordCommand,
  unwrapCommand,
} from '../src/terminals/record';

describe('quoteForSh', () => {
  it('quotes every argument', () => {
    expect(quoteForSh(["it's", 'a b', '$HOME', 'ä\nb', ''])).toBe(
      `'it'\\''s' 'a b' '$HOME' 'ä\nb' ''`,
    );
  });
});

describe('recordCommand and unwrapCommand', () => {
  it('wraps the command and keeps its arguments', () => {
    expect(recordCommand('id-1', ['claude', '--resume', 'a b'])).toEqual([
      'sh',
      '-c',
      RECORD_SCRIPT,
      RECORD_NAME,
      'id-1',
      "'claude' '--resume' 'a b'",
      'claude',
      '--resume',
      'a b',
    ]);
    expect(RECORD_SCRIPT).toContain(RECORDINGS_FOLDER);
  });

  it('reads the old and the new form', () => {
    expect(unwrapCommand(['claude', '--resume', '1'])).toEqual({
      command: ['claude', '--resume', '1'],
    });
    expect(unwrapCommand(recordCommand('id-1', ['claude', '--resume', '1']))).toEqual({
      id: 'id-1',
      command: ['claude', '--resume', '1'],
    });
    expect(unwrapCommand(['sh', '-c', 'echo', 'other', 'x'])).toEqual({
      command: ['sh', '-c', 'echo', 'other', 'x'],
    });
    expect(unwrapCommand([])).toEqual({ command: [] });
  });
});

describe.runIf(process.platform === 'linux')('the recording', () => {
  let temp: string;
  let recordings: string;
  let started: ChildProcess[];

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aitoolbelt-record-'));
    recordings = path.join(temp, 'recordings');
    started = [];
  });

  afterEach(() => {
    for (const child of started) {
      child.kill('SIGKILL');
    }
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  });

  /** Runs the wrapped command below a real terminal (90 columns, 30 rows), as Docker does. */
  function open(command: string[], env: Record<string, string> = {}) {
    const id = randomUUID();
    const ttyFile = path.join(temp, `${id}.tty`);
    // The size is set with the normal PATH. The changed values are only for the wrapped command.
    const values = { SHELL: '/bin/sh', AITOOLBELT_RECORDINGS: recordings, ...env };
    const line = [
      `tty >${quoteForSh([ttyFile])}`,
      'stty cols 90 rows 30',
      ...Object.entries(values).map(([name, value]) => `export ${name}=${quoteForSh([value])}`),
      `exec ${quoteForSh(recordCommand(id, command))}`,
    ].join('; ');
    const child = spawn('script', ['-qefc', line, '/dev/null'], {
      env: { ...process.env, SHELL: '/bin/sh' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    started.push(child);
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      output += data;
    });
    const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
    return {
      child,
      ended,
      folder: path.join(recordings, id),
      output: () => output,
      tty: () => fs.readFileSync(ttyFile, 'utf8').trim(),
    };
  }

  /** A PATH folder with links to only these programs. */
  function programs(...names: string[]): string {
    const folder = fs.mkdtempSync(path.join(temp, 'bin-'));
    for (const name of names) {
      const found = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
      fs.symlinkSync(found.stdout.trim(), path.join(folder, name));
    }
    return folder;
  }

  const basics = ['sh', 'mkdir', 'chmod', 'rm', 'sleep', 'stat', 'fallocate'];
  const shells = ['/bin/sh', '/bin/zsh'].filter((shell) => fs.existsSync(shell));

  it.each(shells)('keeps the arguments (%s)', async (shell) => {
    const terminal = open(['printf', '%s|', "it's", 'a b', '$HOME', 'ä', '', 'x\\y'], {
      SHELL: shell,
    });
    expect(await terminal.ended).toBe(0);
    // Exactly this: nothing of the recording may write into the terminal.
    expect(terminal.output()).toBe("it's|a b|$HOME|ä||x\\y|");
  });

  it('keeps the exit code', async () => {
    const recorded = open(['sh', '-c', 'exit 7']);
    const direct = open(['sh', '-c', 'exit 7'], { PATH: programs(...basics) });
    expect(await Promise.all([recorded.ended, direct.ended])).toEqual([7, 7]);
  });

  it('starts the command when it cannot record', async () => {
    fs.writeFileSync(path.join(temp, 'file'), '');
    const oldScript = programs(...basics);
    fs.writeFileSync(path.join(oldScript, 'script'), '#!/bin/sh\necho bad option >&2\nexit 1\n', {
      mode: 0o755,
    });
    const terminals = [
      open(['/bin/echo', 'it runs'], { PATH: programs(...basics) }),
      open(['/bin/echo', 'it runs'], { PATH: oldScript }),
      open(['/bin/echo', 'it runs'], { AITOOLBELT_RECORDINGS: path.join(temp, 'file', 'x') }),
    ];
    for (const terminal of terminals) {
      expect(await terminal.ended).toBe(0);
      expect(terminal.output()).toBe('it runs\r\n');
      expect(fs.existsSync(terminal.folder)).toBe(false);
    }
  });

  it('records output and size', async () => {
    const terminal = open(['sh', '-c', 'echo hello; read -r line; echo "got $line"']);
    const read = (name: string) => fs.readFileSync(path.join(terminal.folder, name), 'utf8');
    await vi.waitFor(() => {
      expect(read('out')).toContain('hello\r\n');
      expect(read('time')).toMatch(/^O \d+\.\d+ \d+$/m);
    }, 5000);
    expect(read('time')).toMatch(/^H \d+\.\d+ COLUMNS 90$/m);
    expect(read('time')).toMatch(/^H \d+\.\d+ LINES 30$/m);
    expect(read('pid')).toMatch(/^\d+\n$/);
    expect(fs.statSync(terminal.folder).mode & 0o777).toBe(0o700);

    terminal.child.stdin.write('text\n');
    expect(await terminal.ended).toBe(0);
    expect(terminal.output()).toContain('got text');
  });

  it('gives a new size to the command and records it', async () => {
    const terminal = open([
      'sh',
      '-c',
      'trap "stty size; exit 0" WINCH; echo ready; while :; do sleep 0.05; done',
    ]);
    await vi.waitFor(() => {
      expect(terminal.output()).toContain('ready');
    }, 5000);
    // Read the timing file through an open handle: the folder is deleted when the command ends.
    const time = fs.openSync(path.join(terminal.folder, 'time'), 'r');
    try {
      spawnSync('stty', ['-F', terminal.tty(), 'cols', '70', 'rows', '20']);
      expect(await terminal.ended).toBe(0);
      expect(terminal.output()).toContain('20 70');
      expect(fs.readFileSync(time, 'utf8')).toMatch(/^S \d+\.\d+ SIGWINCH ROWS=20 COLS=70$/m);
    } finally {
      fs.closeSync(time);
    }
  });

  it('sends Ctrl+C only to the command', async () => {
    const terminal = open([
      'sh',
      '-c',
      'trap "echo stopped; exit 5" INT; echo ready; while :; do sleep 0.05; done',
    ]);
    await vi.waitFor(() => {
      expect(terminal.output()).toContain('ready');
    }, 5000);
    terminal.child.stdin.write('\x03');
    expect(await terminal.ended).toBe(5);
    expect(terminal.output()).toContain('stopped');
    expect(fs.existsSync(terminal.folder)).toBe(false);
  });

  it('deletes its folder at the end, and dead ones', async () => {
    const dead = path.join(recordings, 'dead');
    const alive = path.join(recordings, 'alive');
    const starting = path.join(recordings, 'starting');
    for (const folder of [dead, alive, starting]) {
      fs.mkdirSync(folder, { recursive: true });
    }
    const gone = spawnSync('true').pid;
    fs.writeFileSync(path.join(dead, 'pid'), `${String(gone)}\n`);
    fs.writeFileSync(path.join(alive, 'pid'), `${String(process.pid)}\n`);

    const terminal = open(['true']);
    expect(await terminal.ended).toBe(0);
    expect(fs.readdirSync(recordings).sort()).toEqual(['alive', 'starting']);
  });

  it('leaves nothing behind when the terminal is closed', async () => {
    const terminal = open(['sh', '-c', 'echo "pid $$"; while :; do sleep 0.05; done']);
    await vi.waitFor(() => {
      expect(terminal.output()).toMatch(/pid \d+/);
    }, 5000);
    const command = Number(/pid (\d+)/.exec(terminal.output())?.[1]);
    const wrapper = Number(fs.readFileSync(path.join(terminal.folder, 'pid'), 'utf8'));
    terminal.child.kill('SIGKILL');
    await vi.waitFor(() => {
      expect(fs.existsSync(terminal.folder)).toBe(false);
      expect(isRunning(command)).toBe(false);
      expect(isRunning(wrapper)).toBe(false);
    }, 5000);
  });

  describe('endCommand', () => {
    /** Runs it as `docker compose exec` does: not in the process group of the terminal. */
    async function end(id: string): Promise<{ code: number | null; output: string }> {
      const [program = '', ...args] = endCommand(id);
      const child = spawn(program, args, {
        env: { ...process.env, AITOOLBELT_RECORDINGS: recordings },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      started.push(child);
      let output = '';
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8').on('data', (data: string) => {
          output += data;
        });
      }
      const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
      return { code, output };
    }

    const quiet = { code: 0, output: '' };
    const idOf = (terminal: { folder: string }): string => path.basename(terminal.folder);

    /** Opens a command that first writes its process ID. */
    async function openLoop(before = '', env: Record<string, string> = {}) {
      const loop = `${before} echo "pid $$ "; while :; do sleep 0.05; done`;
      const terminal = open(['sh', '-c', loop], env);
      await vi.waitFor(() => {
        expect(terminal.output()).toMatch(/pid \d+ /);
      }, 5000);
      return { ...terminal, command: Number(/pid (\d+) /.exec(terminal.output())?.[1]) };
    }

    it('ends the command with HUP, also while the loop sleeps, and nothing else', async () => {
      const got = path.join(temp, 'got');
      const other = await openLoop();
      const terminal = await openLoop(`trap 'echo HUP >${got}; exit' HUP;`);
      const wrapper = Number(fs.readFileSync(path.join(terminal.folder, 'pid'), 'utf8'));
      expect(await end(idOf(terminal))).toEqual(quiet);
      await vi.waitFor(() => {
        expect(fs.readFileSync(got, 'utf8')).toBe('HUP\n');
        expect(fs.existsSync(terminal.folder)).toBe(false);
        expect(isRunning(terminal.command)).toBe(false);
        expect(isRunning(wrapper)).toBe(false);
      }, 5000);
      expect(isRunning(other.command)).toBe(true);
      expect(fs.existsSync(path.join(other.folder, 'out'))).toBe(true);
    });

    it('ends the command with HUP when the loop does not see the signal', async () => {
      const bin = fs.mkdtempSync(path.join(temp, 'bin-'));
      const real = path.join(programs('sleep'), 'sleep');
      fs.writeFileSync(path.join(bin, 'sleep'), `#!/bin/sh\ntrap '' HUP\nexec '${real}' "$@"\n`, {
        mode: 0o755,
      });
      const got = path.join(temp, 'got');
      const terminal = await openLoop(`trap 'echo HUP >${got}; exit' HUP;`, {
        PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      });
      expect(await end(idOf(terminal))).toEqual(quiet);
      await vi.waitFor(() => {
        expect(fs.readFileSync(got, 'utf8')).toBe('HUP\n');
        expect(fs.existsSync(terminal.folder)).toBe(false);
        expect(isRunning(terminal.command)).toBe(false);
      }, 5000);
    });

    it('does not signal a process that has the old process ID now', async () => {
      const foreign = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
      started.push(foreign);
      const alive = await openLoop();
      // The wrapper of another recording is also a wrong process.
      const pids = [foreign.pid, fs.readFileSync(path.join(alive.folder, 'pid'), 'utf8').trim()];
      for (const pid of [...pids, 0, 1, -1, '', 'x']) {
        const id = randomUUID();
        fs.mkdirSync(path.join(recordings, id));
        fs.writeFileSync(path.join(recordings, id, 'pid'), `${String(pid)}\n`);
        expect((await end(id)).output).toBe('');
      }
      expect(foreign.exitCode ?? foreign.signalCode).toBeNull();
      expect(isRunning(alive.command)).toBe(true);
    }, 20_000);

    it('gives up quietly when there is no recording', async () => {
      const start = Date.now();
      expect((await end(randomUUID())).output).toBe('');
      expect(Date.now() - start).toBeGreaterThan(1500);
      expect(Date.now() - start).toBeLessThan(5000);
    });

    it('works directly after the start', async () => {
      const file = path.join(temp, 'late');
      const terminals = Array.from({ length: 5 }, () =>
        open(['sh', '-c', `sleep 3; echo >${file}`]),
      );
      await Promise.all(terminals.map((terminal) => end(idOf(terminal))));
      await Promise.all(terminals.map(({ ended }) => ended));
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(fs.existsSync(file)).toBe(false);
      expect(fs.readdirSync(recordings)).toEqual([]);
    }, 15_000);

    it('does not signal the group of another program', async () => {
      // Here, the wrapper is not the first process of its group.
      const id = randomUUID();
      const file = path.join(temp, 'pid');
      const loop = `echo $$ >${file}; while :; do sleep 0.05; done`;
      const line = `${quoteForSh(recordCommand(id, ['sh', '-c', loop]))}; echo after; sleep 30`;
      const child = spawn('script', ['-qefc', line, '/dev/null'], {
        env: { ...process.env, SHELL: '/bin/sh', AITOOLBELT_RECORDINGS: recordings },
        stdio: ['pipe', 'pipe', 'inherit'],
      });
      started.push(child);
      let output = '';
      child.stdout.setEncoding('utf8').on('data', (data: string) => {
        output += data;
      });
      await vi.waitFor(() => {
        expect(fs.readFileSync(file, 'utf8')).toMatch(/^\d+\n$/);
      }, 5000);
      expect(await end(id)).toEqual(quiet);
      await vi.waitFor(() => {
        expect(isRunning(Number(fs.readFileSync(file, 'utf8')))).toBe(false);
        expect(output).toContain('after');
        expect(fs.existsSync(path.join(recordings, id))).toBe(false);
      }, 5000);
      expect(child.exitCode).toBeNull();
    });
  });

  it('keeps only the last 16 MB on the disk', async () => {
    // This `fallocate` writes down its length and what `cut` says before the hole is made.
    const calls = path.join(temp, 'calls');
    const real = path.join(programs('fallocate'), 'fallocate');
    const bin = fs.mkdtempSync(path.join(temp, 'bin-'));
    fs.writeFileSync(
      path.join(bin, 'fallocate'),
      `#!/bin/sh\necho "$5 $(cat "\${6%/out}/cut")" >>'${calls}'\nexec '${real}' "$@"\n`,
      { mode: 0o755 },
    );
    const terminal = open(
      ['sh', '-c', 'head -c 20000000 /dev/zero | tr "\\0" x; echo; echo ready; read -r line'],
      { AITOOLBELT_PAUSE: '0.1', PATH: `${bin}:${process.env['PATH'] ?? ''}` },
    );
    const cutFile = path.join(terminal.folder, 'cut');
    await vi.waitFor(() => {
      expect(terminal.output().slice(-20)).toContain('ready');
      const { size, blocks } = fs.statSync(path.join(terminal.folder, 'out'));
      expect(size).toBeGreaterThan(20_000_000);
      expect(Number(fs.readFileSync(cutFile, 'utf8'))).toBe(size - 16 * 1024 * 1024);
      expect(blocks * 512).toBeLessThan(17 * 1024 * 1024);
    }, 15_000);
    for (const call of fs.readFileSync(calls, 'utf8').trim().split('\n')) {
      expect(call).toMatch(/^(\d+) \1$/);
    }
    terminal.child.stdin.write('\n');
    expect(await terminal.ended).toBe(0);
  }, 20_000);
});

/** False also for a process that ended but is still in the list of processes (state Z). */
function isRunning(pid: number): boolean {
  try {
    return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${String(pid)}/status`, 'utf8'));
  } catch {
    return false;
  }
}
