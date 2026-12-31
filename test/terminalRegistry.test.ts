// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import * as vscode from 'vscode';

import type { FollowMessage, FollowOptions } from '../src/terminals/follow';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/remoteVscode')>('./helpers/remoteVscode')
  ).fakeVscode(),
);

const mocks = vi.hoisted(() => ({
  followers: [] as {
    options: FollowOptions;
    keep: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }[],
  endRecording: vi.fn<(recording: { id: string; folder: string }) => void>(),
  saveImage: vi.fn<(folder: string, data: Uint8Array, maxBytes: number) => Promise<string>>(),
}));
vi.mock('../src/terminals/endRecording', () => ({ endRecording: mocks.endRecording }));
vi.mock('../src/images/saveImage', () => ({ saveImage: mocks.saveImage }));
vi.mock('../src/terminals/follow', () => ({
  follow: (options: FollowOptions) => {
    const follower = { options, keep: vi.fn(), stop: vi.fn() };
    mocks.followers.push(follower);
    return follower;
  },
}));

import { buildContainerTerminalSpec } from '../src/environment/compose';
import type { ScreenPart, TerminalView } from '../src/remote/types';
import { TerminalRegistry } from '../src/terminals/registry';
import { RECORDINGS_KEY, rememberRecordings } from '../src/terminals/remember';
import { watchShells } from '../src/terminals/watch';
import { host } from './helpers/boardVscode';
import { FakeUri } from './helpers/fakeUri';
import {
  addTerminal,
  type FakeTerminal,
  type FakeTerminalOptions,
  remote,
  resetRemote,
  startCommand,
  startIntegration,
  TerminalExitReason,
} from './helpers/remoteVscode';
import { memento } from './helpers/tabsVscode';

const FOLDER = FakeUri.file('/work/shop');
const { followers } = mocks;

type Event = Parameters<ConstructorParameters<typeof TerminalRegistry>[0]['changed']>[0];

let context: vscode.ExtensionContext;
let events: Event[];
let isAllowed: () => Promise<boolean>;
let registry: TerminalRegistry;
let readFile: MockInstance<typeof vscode.workspace.fs.readFile>;
const extra: { dispose(): unknown }[] = [];

function makeRegistry(): TerminalRegistry {
  return new TerminalRegistry({
    context,
    isInputAllowed: () => isAllowed(),
    changed: (event) => events.push(event),
  });
}

beforeEach(() => {
  resetRemote();
  vi.useFakeTimers();
  followers.length = 0;
  mocks.endRecording.mockReset();
  mocks.saveImage
    .mockReset()
    .mockImplementation(() => Promise.resolve(`/images/${mocks.saveImage.mock.calls.length}.png`));
  events = [];
  isAllowed = () => Promise.resolve(true);
  context = {
    workspaceState: memento(),
    extensionUri: FakeUri.file('/extension'),
  } as unknown as vscode.ExtensionContext;
  readFile = vi.spyOn(vscode.workspace.fs, 'readFile').mockResolvedValue(Buffer.from('the script'));
  extra.push(watchShells());
  // From here on, a new terminal is not one that VS Code has connected to again.
  vi.advanceTimersByTime(60_000);
  registry = makeRegistry();
});

afterEach(() => {
  registry.dispose();
  extra.splice(0).forEach((item) => item.dispose());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Lets promises and the emulator work, then gives the result. */
async function done<T>(result: Promise<T>, ms = 20): Promise<T> {
  result.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(ms);
  return result;
}

/** A terminal as "Open Coding Environment" makes it. */
function addRecorded(name: string, command = ['claude'], id: string = randomUUID()): FakeTerminal {
  const spec = buildContainerTerminalSpec({ name, command, recordId: id });
  return addTerminal(name, { creationOptions: { ...spec, cwd: FOLDER } });
}

let nextProcess = 1000;

const addShell = (name = 'zsh', options: FakeTerminalOptions = {}): FakeTerminal =>
  addTerminal(name, { hasShellIntegration: true, processId: nextProcess++, ...options });

function viewAt(index: number): TerminalView {
  return registry.views()[index] ?? expect.fail();
}

const idAt = (index: number): string => viewAt(index).id;

const textOf = (parts: ScreenPart[]): string => parts.map(({ text }) => text).join('');

async function screenOf(id: string, ms = 20) {
  const result = await done(registry.screen(id), ms);
  return result.ok ? result.value : expect.fail(result.error);
}

async function linesOf(id: string): Promise<string[]> {
  return (await screenOf(id)).lines.map(({ parts }) => textOf(parts));
}

function tell(message: FollowMessage | string, index = followers.length - 1): void {
  const follower = followers[index] ?? expect.fail();
  follower.options.on(
    typeof message === 'string'
      ? { kind: 'data', data: Buffer.from(message).toString('base64') }
      : message,
  );
}

/** Opens the terminal on the phone. Its recording has this output. */
async function look(id: string, ...output: (FollowMessage | string)[]): Promise<void> {
  const count = followers.length;
  const result = registry.screen(id);
  result.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(0);
  expect(followers).toHaveLength(count + 1);
  tell({ kind: 'start', isCut: false });
  output.forEach((message) => {
    tell(message);
  });
  await vi.advanceTimersByTimeAsync(1500);
  await result;
}

const sent = (terminal: FakeTerminal): string[] =>
  terminal.sendText.mock.calls.map(([text]) => text);

describe('views', () => {
  it('sorts the kinds', async () => {
    addRecorded('new');
    addTerminal('old', {
      creationOptions: {
        shellPath: 'docker',
        shellArgs: ['compose', 'exec', '--workdir', '/x', 'dev', 'claude', '--resume'],
        cwd: FOLDER,
      },
    });
    addRecorded('container', ['zsh']);
    addShell();
    addTerminal('pty', { creationOptions: { name: 'pty', pty: {} }, hasShellIntegration: true });
    addShell('task', { processId: 50 });
    remote.startedTask.fire({ processId: 50 });
    addTerminal('no integration');
    await vi.advanceTimersByTimeAsync(0);
    expect(registry.views().map(({ name, show }) => [name, show])).toEqual([
      ['new', 'screen'],
      ['old', 'old'],
      ['container', 'screen'],
      ['zsh', 'commands'],
      ['pty', 'none'],
      ['task', 'none'],
      ['no integration', 'none'],
    ]);
    expect(registry.views().map(({ canType }) => canType)).toEqual([
      true,
      false,
      true,
      true,
      false,
      false,
      false,
    ]);
    // Only an agent of AI ToolBelt can read a picture in the container.
    expect(registry.views().map(({ canAttach }) => canAttach)).toEqual([
      true,
      ...Array<boolean>(6).fill(false),
    ]);
    expect(viewAt(0)).toMatchObject({ agent: 'Claude Code', isRunning: true });
    expect(viewAt(1)).toMatchObject({ agent: 'Claude Code', isRunning: false });
    expect(viewAt(2)).toMatchObject({ command: 'zsh', isRunning: true });
    expect(viewAt(3)).not.toHaveProperty('command');
  });

  it('gives names and commands as one short line', () => {
    const terminal = addShell('a\nb\x1b]0;x\x07');
    startCommand(terminal, `for x in 1; do\n\techo ${'y'.repeat(500)}`);
    expect(viewAt(0).name).toBe('a b ]0;x');
    expect(viewAt(0).command).toMatch(/^for x in 1; do echo y+$/);
    expect(viewAt(0).command).toHaveLength(200);
  });

  it('tells when a shell starts its integration, and only then', () => {
    const terminal = addTerminal('zsh');
    vi.advanceTimersByTime(1000);
    events.length = 0;
    startIntegration(terminal);
    expect(viewAt(0).show).toBe('commands');
    expect(events).toEqual([{ kind: 'tabs' }]);
    vi.advanceTimersByTime(1000);
    // "cd" in the shell.
    startIntegration(terminal);
    expect(events).toHaveLength(1);
  });

  it('does not run Docker in an untrusted folder', async () => {
    addRecorded('claude');
    addShell();
    host.progress.trusted = false;
    expect(viewAt(0)).toMatchObject({ show: 'none', canType: false });
    expect(viewAt(1)).toMatchObject({ show: 'commands', canType: false });
    await expect(done(registry.screen(idAt(0)))).resolves.toEqual({
      ok: false,
      error: 'not-shown',
    });
    expect(followers).toHaveLength(0);
    await screenOf(idAt(1));
  });
});

describe('input', () => {
  it('presses Enter after the text', async () => {
    const terminal = addShell();
    const result = registry.text(idAt(0), 'npm test');
    await vi.advanceTimersByTimeAsync(149);
    expect(terminal.sendText.mock.calls).toEqual([['npm test', false]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(terminal.sendText.mock.calls).toEqual([
      ['npm test', false],
      ['\r', false],
    ]);
    await expect(result).resolves.toEqual({ ok: true, value: undefined });
    expect(terminal.show).not.toHaveBeenCalled();
  });

  it('keeps the order', async () => {
    const terminal = addShell();
    const id = idAt(0);
    await done(
      Promise.all([
        registry.text(id, 'one'),
        registry.key(id, 'interrupt'),
        registry.text(id, 'two'),
      ]),
      1000,
    );
    expect(sent(terminal)).toEqual(['one', '\r', '\x03', 'two', '\r']);
  });

  it('goes on after a text that failed', async () => {
    const terminal = addShell();
    const id = idAt(0);
    terminal.sendText.mockImplementationOnce(() => {
      throw new Error('secret');
    });
    const results = Promise.all([registry.text(id, 'one'), registry.text(id, 'two')]);
    await expect(done(results, 1000)).resolves.toEqual([
      { ok: false, error: 'gone' },
      { ok: true, value: undefined },
    ]);
    expect(sent(terminal)).toEqual(['one', 'two', '\r']);
  });

  it('pastes into an agent in a shell', async () => {
    const terminal = addShell();
    const id = idAt(0);
    const command = startCommand(terminal, 'claude');
    command.write('\x1b[?2004h');
    await vi.advanceTimersByTimeAsync(20);
    await done(registry.text(id, 'a\nb'), 200);
    expect(sent(terminal)).toEqual(['\x1b[200~a\nb\x1b[201~', '\r']);
    // The agent was killed, so it did not turn off the mode.
    await command.end();
    await done(registry.text(id, 'a\nb'), 200);
    expect(sent(terminal).slice(2)).toEqual(['a\rb', '\r']);
    // The next program does not get it from the one before.
    startCommand(terminal, 'cat');
    await done(registry.text(id, 'a\nb'), 200);
    expect(sent(terminal).slice(4)).toEqual(['a\rb', '\r']);
  });

  it('always pastes into an agent of AI ToolBelt', async () => {
    const agent = addRecorded('claude');
    const shell = addRecorded('shell', ['zsh']);
    await look(idAt(0), 'x');
    await look(idAt(1), 'x');
    await done(registry.text(idAt(0), 'a\nb'), 200);
    await done(registry.text(idAt(1), 'a\nb'), 200);
    expect(sent(agent)).toEqual(['\x1b[200~a\nb\x1b[201~', '\r']);
    expect(sent(shell)).toEqual(['a\rb', '\r']);
  });

  it('presses the arrow keys as the program wants them', async () => {
    const terminal = addRecorded('claude');
    await look(idAt(0), 'x');
    await done(registry.key(idAt(0), 'up'));
    tell('\x1b[?1h');
    await vi.advanceTimersByTimeAsync(20);
    await done(registry.key(idAt(0), 'up'));
    expect(terminal.sendText.mock.calls).toEqual([
      ['\x1b[A', false],
      ['\x1bOA', false],
    ]);
  });

  it('refuses input', async () => {
    addTerminal('old', {
      creationOptions: { shellPath: 'docker', shellArgs: ['compose', 'exec', 'dev', 'pi'] },
    });
    addTerminal('task');
    addShell();
    const ids = registry.views().map(({ id }) => id);
    const both = async (id: string | undefined) => [
      await done(registry.text(id ?? '', 'x'), 200),
      await done(registry.key(id ?? '', 'enter'), 200),
    ];
    const error = (name: string) => [
      { ok: false, error: name },
      { ok: false, error: name },
    ];
    expect(await both(ids[0])).toEqual(error('not-shown'));
    expect(await both(ids[1])).toEqual(error('not-shown'));
    isAllowed = () => Promise.resolve(false);
    expect(await both(ids[2])).toEqual(error('input-off'));
    isAllowed = () => Promise.reject(new Error('The file is broken.'));
    expect(await both(ids[2])).toEqual(error('input-off'));
    isAllowed = () => Promise.resolve(true);
    host.progress.trusted = false;
    expect(await both(ids[2])).toEqual(error('input-off'));
    expect(remote.terminals.flatMap(sent)).toEqual([]);
  });

  it('refuses a text without anything to type, and one that is too long', async () => {
    const terminal = addShell();
    for (const text of ['', '\n', '\x1b', 'x'.repeat(10_001)]) {
      await expect(done(registry.text(idAt(0), text), 200)).rejects.toThrow(/^This text cannot/);
    }
    expect(terminal.sendText).not.toHaveBeenCalled();
  });

  it('looks at the switch again before each text, but never leaves a text without Enter', async () => {
    const terminal = addShell();
    const id = idAt(0);
    const results = Promise.all([registry.text(id, 'one'), registry.text(id, 'two')]);
    await vi.advanceTimersByTimeAsync(50);
    isAllowed = () => Promise.resolve(false);
    await expect(done(results, 1000)).resolves.toEqual([
      { ok: true, value: undefined },
      { ok: false, error: 'input-off' },
    ]);
    expect(sent(terminal)).toEqual(['one', '\r']);
  });

  it('types nothing when the terminal closes while it waits', async () => {
    const terminal = addShell('zsh');
    const other = addShell('zsh');
    const id = idAt(0);
    const results = Promise.all([registry.text(id, 'one'), registry.text(id, 'two')]);
    await vi.advanceTimersByTimeAsync(50);
    terminal.dispose();
    await expect(done(results, 1000)).resolves.toEqual([
      { ok: false, error: 'gone' },
      { ok: false, error: 'gone' },
    ]);
    expect(sent(terminal)).toEqual(['one']);
    expect(sent(other)).toEqual([]);
  });

  it('presses Enter also when the remote control ends directly after the text', async () => {
    const terminal = addShell();
    const id = idAt(0);
    const results = Promise.all([registry.text(id, 'one'), registry.text(id, 'two')]);
    await vi.advanceTimersByTimeAsync(50);
    registry.dispose();
    await expect(done(results, 1000)).resolves.toEqual([
      { ok: true, value: undefined },
      { ok: false, error: 'gone' },
    ]);
    expect(sent(terminal)).toEqual(['one', '\r']);
  });

  it('types nothing after the end of the remote control', async () => {
    const terminal = addShell();
    let allow: (isAllowed: boolean) => void = () => undefined;
    isAllowed = () =>
      new Promise((resolve) => {
        allow = resolve;
      });
    const result = registry.text(idAt(0), 'x');
    await vi.advanceTimersByTimeAsync(0);
    registry.dispose();
    allow(true);
    await expect(done(result, 1000)).resolves.toEqual({ ok: false, error: 'gone' });
    expect(terminal.sendText).not.toHaveBeenCalled();
  });

  it('does not type into a recording that nobody has seen', async () => {
    // Without `script` in the container, the agent runs without a recording.
    const terminal = addRecorded('claude');
    const refused = { ok: false, error: 'not-shown' };
    await expect(done(registry.text(idAt(0), 'x'), 200)).resolves.toEqual(refused);
    expect(terminal.sendText).not.toHaveBeenCalled();
    await look(idAt(0), 'x');
    await done(registry.key(idAt(0), 'enter'));
    expect(sent(terminal)).toEqual(['\r']);
  });

  it('knows two terminals with one name', async () => {
    const first = addShell('zsh');
    const second = addShell('zsh');
    const [one, two] = registry.views().map(({ id }) => id);
    expect(one).not.toBe(two);
    await done(registry.text(two ?? '', 'x'), 200);
    expect(sent(first)).toEqual([]);
    expect(sent(second)).toEqual(['x', '\r']);

    second.name = 'new title';
    expect(viewAt(1)).toMatchObject({ id: two, name: 'new title' });
    await expect(done(registry.close(two ?? ''))).resolves.toEqual({ ok: true, value: undefined });
    expect(remote.terminals).toEqual([first]);
    expect(idAt(0)).toBe(one);
  });
});

describe('pictures', () => {
  const PNG = Buffer.from('89504e470d0a1a0a00', 'hex');
  const images = [PNG.toString('base64'), PNG.toString('base64')];
  const paste = (text: string): string => `\x1b[200~${text}\x1b[201~`;
  const refused = { ok: false, error: 'no-image' };

  it('pastes each path, then the text, then presses Enter', async () => {
    const terminal = addRecorded('claude');
    await look(idAt(0), 'x');
    const result = registry.text(idAt(0), 'Look', images);
    const expected = [paste('/images/1.png '), paste('/images/2.png '), paste('Look'), '\r'];
    await vi.advanceTimersByTimeAsync(1);
    for (let count = 1; count <= expected.length; count++) {
      expect(sent(terminal)).toEqual(expected.slice(0, count));
      await vi.advanceTimersByTimeAsync(150);
    }
    await expect(result).resolves.toEqual({ ok: true, value: undefined });
    expect(mocks.saveImage.mock.calls).toEqual([
      [FOLDER.fsPath, PNG, 3 * 1024 * 1024],
      [FOLDER.fsPath, PNG, 3 * 1024 * 1024],
    ]);
  });

  it('needs no text', async () => {
    const terminal = addRecorded('claude');
    await look(idAt(0), 'x');
    await done(registry.text(idAt(0), ' \n', images.slice(1)), 1000);
    expect(sent(terminal)).toEqual([paste('/images/1.png '), '\r']);
  });

  it('works after a reload of the window', async () => {
    await context.workspaceState.update(RECORDINGS_KEY, {
      10: { id: randomUUID(), folder: '/work/other', agent: 'pi' },
    });
    const terminal = addTerminal('title', { creationOptions: {}, processId: 10 });
    await vi.advanceTimersByTimeAsync(0);
    await look(idAt(0), 'x');
    await done(registry.text(idAt(0), 'a', images), 1000);
    expect(mocks.saveImage.mock.calls[0]?.[0]).toBe('/work/other');
    expect(sent(terminal)).toHaveLength(4);
  });

  it('refuses a shell, also with an agent of the computer in it', async () => {
    const container = addRecorded('shell', ['zsh']);
    const shell = addShell();
    startCommand(shell, 'claude');
    await look(idAt(0), 'x');
    expect(viewAt(1)).toMatchObject({ agent: 'Claude Code', canAttach: false });
    for (const index of [0, 1]) {
      await expect(done(registry.text(idAt(index), 'a', images), 1000)).resolves.toEqual(refused);
    }
    expect([...sent(container), ...sent(shell)]).toEqual([]);
    expect(mocks.saveImage).not.toHaveBeenCalled();
  });

  it('types nothing when a picture is wrong or cannot be saved', async () => {
    const terminal = addRecorded('claude');
    await look(idAt(0), 'x');
    const text = (all: string[]) => done(registry.text(idAt(0), 'a', all), 1000);
    await expect(text([images[0] ?? '', 'R0lGODlh'])).resolves.toEqual(refused);
    await expect(text(Array<string>(5).fill(images[0] ?? ''))).resolves.toEqual(refused);
    expect(mocks.saveImage).not.toHaveBeenCalled();
    mocks.saveImage.mockRejectedValue(new Error('EACCES: secret'));
    await expect(text(images)).resolves.toEqual(refused);
    expect(sent(terminal)).toEqual([]);
  });

  it('saves nothing while input is off, and looks at the switch again after the save', async () => {
    const terminal = addRecorded('claude');
    await look(idAt(0), 'x');
    isAllowed = () => Promise.resolve(false);
    const off = { ok: false, error: 'input-off' };
    await expect(done(registry.text(idAt(0), 'a', images), 1000)).resolves.toEqual(off);
    expect(mocks.saveImage).not.toHaveBeenCalled();
    isAllowed = () => Promise.resolve(true);
    mocks.saveImage.mockImplementation(() => {
      isAllowed = () => Promise.resolve(false);
      return Promise.resolve('/images/1.png');
    });
    await expect(done(registry.text(idAt(0), 'a', images), 1000)).resolves.toEqual(off);
    expect(sent(terminal)).toEqual([]);
  });

  it('stops when the terminal closes between two pastes', async () => {
    const terminal = addRecorded('claude');
    await look(idAt(0), 'x');
    const result = registry.text(idAt(0), 'a', images);
    await vi.advanceTimersByTimeAsync(50);
    terminal.dispose();
    await expect(done(result, 1000)).resolves.toEqual({ ok: false, error: 'gone' });
    expect(sent(terminal)).toHaveLength(1);
  });
});

describe('shells that the phone has not seen from the start', () => {
  const REFUSED = { ok: false, error: 'not-shown' };
  /** A text and a key for the first terminal. */
  const input = async (): Promise<unknown[]> => [
    await done(registry.text(idAt(0), 'a\nb'), 200),
    await done(registry.key(idAt(0), 'enter')),
  ];

  it('types nothing into a program that started before the remote control', async () => {
    const terminal = addShell();
    registry.dispose();
    const command = startCommand(terminal, 'claude');
    command.write('\x1b[?2004h');
    registry = makeRegistry();
    await vi.advanceTimersByTimeAsync(0);
    expect(viewAt(0)).toMatchObject({ isRunning: true, agent: 'Claude Code', canType: false });
    expect(await input()).toEqual([REFUSED, REFUSED]);
    expect(terminal.sendText).not.toHaveBeenCalled();
    expect(await linesOf(idAt(0))).toEqual(['']);

    await vi.advanceTimersByTimeAsync(1000);
    events.length = 0;
    await command.end();
    expect(events).toContainEqual({ kind: 'tabs' });
    expect(viewAt(0)).toMatchObject({ isRunning: false, canType: true });
    await done(registry.text(idAt(0), 'ls'), 200);
    expect(sent(terminal)).toEqual(['ls', '\r']);
  });

  it('types nothing into a program after the remote control was off for a moment', async () => {
    const terminal = addShell();
    startCommand(terminal, 'claude');
    await vi.advanceTimersByTimeAsync(0);
    expect(viewAt(0).canType).toBe(true);
    registry.dispose();
    registry = makeRegistry();
    expect(viewAt(0).canType).toBe(false);
    expect(await input()).toEqual([REFUSED, REFUSED]);
    // The next command is seen from its start.
    startCommand(terminal, 'cat');
    expect(viewAt(0)).toMatchObject({ command: 'cat', canType: true });
    await done(registry.key(idAt(0), 'interrupt'));
    expect(sent(terminal)).toEqual(['\x03']);
  });

  it('types nothing into a shell from before a reload until it tells about a command', async () => {
    registry.dispose();
    extra.splice(0).forEach((item) => item.dispose());
    const first = addShell('there already');
    extra.push(watchShells());
    registry = makeRegistry();
    remote.openedTerminal.fire(first);
    // VS Code connects to some terminals only after the start of the extension.
    const second = addShell('connected later', { creationOptions: {} });
    await vi.advanceTimersByTimeAsync(1000);
    expect(registry.views().map(({ canType }) => canType)).toEqual([false, false]);
    expect(viewAt(0)).toMatchObject({ show: 'commands', isRunning: false });
    expect(await input()).toEqual([REFUSED, REFUSED]);

    const command = startCommand(first, 'ls');
    expect(viewAt(0).canType).toBe(true);
    await command.end();
    expect(viewAt(0)).toMatchObject({ isRunning: false, canType: true });

    // It can be a task that ends: then the next key closes its terminal.
    remote.endedCommand.fire({ terminal: second, execution: {} });
    expect(viewAt(1).canType).toBe(false);
    await expect(done(registry.key(idAt(1), 'enter'))).resolves.toEqual(REFUSED);
    expect(second.sendText).not.toHaveBeenCalled();

    // A new shell has its path from the start. One that VS Code connects to does not.
    addShell('new');
    await vi.advanceTimersByTimeAsync(0);
    expect(viewAt(2).canType).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    addShell('new, without a path', { creationOptions: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewAt(3).canType).toBe(true);
  });

  it('types nothing into a task', async () => {
    const task = addShell('npm run dev', { processId: 50 });
    remote.startedTask.fire({ processId: 50 });
    startCommand(task, 'npm run dev');
    await vi.advanceTimersByTimeAsync(0);
    expect(viewAt(0)).toMatchObject({ show: 'none', canType: false, isRunning: false });
    expect(await input()).toEqual([REFUSED, REFUSED]);
    expect(task.sendText).not.toHaveBeenCalled();
  });

  it('finds a task also when its terminal has the process ID later, or before', async () => {
    let start: (id: number) => void = () => undefined;
    const processId = new Promise<number>((resolve) => {
      start = resolve;
    });
    addShell('later', { processId });
    await vi.advanceTimersByTimeAsync(0);
    // It could be a task.
    expect(viewAt(0)).toMatchObject({ show: 'commands', canType: false });
    expect(await input()).toEqual([REFUSED, REFUSED]);
    remote.startedTask.fire({ processId: 60 });
    start(60);
    await vi.advanceTimersByTimeAsync(300);
    expect(viewAt(0).show).toBe('none');

    addShell('before', { processId: 61 });
    await vi.advanceTimersByTimeAsync(300);
    expect(viewAt(1).canType).toBe(true);
    events.length = 0;
    remote.startedTask.fire({ processId: 61 });
    await vi.advanceTimersByTimeAsync(300);
    expect(viewAt(1).show).toBe('none');
    expect(events).toContainEqual({ kind: 'tabs' });
  });

  it('does not take a new shell for an old task with the same process ID', async () => {
    const task = addShell('task', { processId: 80 });
    remote.startedTask.fire({ processId: 80 });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewAt(0).show).toBe('none');
    task.dispose();
    await vi.advanceTimersByTimeAsync(10);
    addShell('zsh', { processId: 80 });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewAt(0)).toMatchObject({ name: 'zsh', show: 'commands', canType: true });
  });
});

describe('shells', () => {
  it('shows commands of a shell', async () => {
    const terminal = addShell();
    const id = idAt(0);
    expect(viewAt(0).isRunning).toBe(false);
    expect(await linesOf(id)).toEqual(['']);

    const test = startCommand(terminal, 'npm test');
    test.write('ok\r\nno new line');
    expect(viewAt(0)).toMatchObject({ isRunning: true, command: 'npm test' });
    expect(await linesOf(id)).toEqual(['$ npm test', 'ok', 'no new line']);
    await test.end();
    expect(viewAt(0).isRunning).toBe(false);
    expect(viewAt(0)).not.toHaveProperty('command');

    const next = startCommand(terminal, 'cat <<X\n\x1b[31mred\nX');
    next.write('done\r\n');
    await next.end();
    const last = startCommand(terminal, 'ls');
    expect(await linesOf(id)).toEqual([
      '$ npm test',
      'ok',
      'no new line',
      '$ cat <<X',
      '[31mred',
      'X',
      'done',
      '$ ls',
      '',
    ]);
    await last.end();
  });

  it.each([
    ['claude', 'Claude Code'],
    ['  opencode --continue', 'opencode'],
    ['/usr/local/bin/claude "fix it"', 'Claude Code'],
    ["'/opt/my tools/claude' -c", 'Claude Code'],
    ['"C:\\Program Files\\nodejs\\claude.cmd" -c', 'Claude Code'],
    ['claude.exe', 'Claude Code'],
    ['claude;ls', 'Claude Code'],
    ['claude-tool', undefined],
    ['echo claude', undefined],
    ['npx claude', undefined],
  ])('knows an agent while it runs in a shell: %s', async (line, agent) => {
    const terminal = addShell();
    await vi.advanceTimersByTimeAsync(0);
    expect(viewAt(0)).not.toHaveProperty('agent');
    const command = startCommand(terminal, line);
    expect(viewAt(0).agent).toBe(agent);
    expect(viewAt(0)).toMatchObject({ show: 'commands', isRunning: true });
    expect('command' in viewAt(0)).toBe(agent === undefined);
    // Pasting depends on the program itself.
    await done(registry.text(idAt(0), 'a\nb'), 200);
    expect(sent(terminal)).toEqual(['a\rb', '\r']);
    await command.end();
    expect(viewAt(0)).not.toHaveProperty('agent');
  });

  it('keeps the output of commands apart that start fast', async () => {
    const terminal = addShell();
    const one = startCommand(terminal, 'one');
    one.write('1\r\n\x1b[3');
    const ended = one.end();
    const two = startCommand(terminal, 'two');
    two.write('2\r\n');
    await ended;
    // The late end of the first command is not the end of the second.
    expect(viewAt(0)).toMatchObject({ isRunning: true, command: 'two' });
    expect(await linesOf(idAt(0))).toEqual(['$ one', '1', '$ two', '2', '']);
  });

  it('warns of a wrong picture', async () => {
    const terminal = addShell();
    addRecorded('claude');
    const id = idAt(0);
    const command = startCommand(terminal, 'top');
    command.write('x\r\n');
    expect((await screenOf(id)).canBeWrong).toBe(false);
    command.write('\x1b[1Ay');
    expect((await screenOf(id)).canBeWrong).toBe(true);
    await command.end();
    expect((await screenOf(id)).canBeWrong).toBe(false);

    await look(idAt(1), '\x1b[?2004hx\r\n\x1b[1Ay');
    expect((await screenOf(idAt(1))).canBeWrong).toBe(false);
  });

  it('gives the next command a clean screen after a killed program', async () => {
    const terminal = addShell();
    const vim = startCommand(terminal, 'vim');
    vim.write('\x1b[?1049h\x1b[31mtext\x1b]0;half a title');
    await vim.end();
    const next = startCommand(terminal, 'ls');
    next.write('file\r\n');
    const { lines } = await screenOf(idAt(0));
    const texts = lines.map(({ parts }) => textOf(parts));
    expect(texts[0]).toBe('$ vim');
    expect(texts.slice(-3)).toEqual(['$ ls', 'file', '']);
    expect(texts).not.toContain('text');
    expect(lines.at(-2)?.parts).toEqual([{ text: 'file' }]);
  });

  it('answers also while a program never stops to write', async () => {
    const command = startCommand(addShell(), 'yes');
    const timer = setInterval(() => {
      command.write('y\r\n');
    }, 1);
    expect((await screenOf(idAt(0), 200)).end).toBeGreaterThan(1);
    clearInterval(timer);
  });

  it('does not warn of the next command after a program with the whole screen', async () => {
    const terminal = addShell();
    const id = idAt(0);
    const top = startCommand(terminal, 'top');
    top.write('\x1b[?1049h\x1b[Hx\x1b[5;5Hy');
    expect((await screenOf(id)).canBeWrong).toBe(true);
    top.write('\x1b[?1049l');
    await top.end();
    const echo = startCommand(terminal, 'echo hi');
    echo.write('hi\r\n');
    expect((await screenOf(id)).canBeWrong).toBe(false);
    echo.write('\x1b[1A');
    expect((await screenOf(id)).canBeWrong).toBe(true);
  });

  it('warns while a program wants pasted text', async () => {
    const command = startCommand(addShell(), 'claude');
    command.write('\x1b[?2004h');
    expect((await screenOf(idAt(0))).canBeWrong).toBe(true);
  });

  it('does not read commands of terminals that it cannot show', () => {
    const terminal = addTerminal('pty', { creationOptions: { name: 'pty', pty: {} } });
    startCommand(terminal, 'x');
    expect(viewAt(0)).toMatchObject({ show: 'none', isRunning: false });
  });
});

describe('recordings', () => {
  const START = { kind: 'start', isCut: false } as const;

  it('follows only while somebody looks', async () => {
    const recordId = randomUUID();
    addRecorded('claude', ['claude'], recordId);
    const id = idAt(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(followers).toHaveLength(0);

    const both = Promise.all([registry.screen(id), registry.screen(id)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(followers).toHaveLength(1);
    expect(followers[0]?.options).toMatchObject({
      id: recordId,
      cwd: FOLDER.fsPath,
      script: 'the script',
    });
    tell(START);
    tell('hello');
    await done(both);
    await vi.advanceTimersByTimeAsync(50_000);
    const count = followers[0]?.keep.mock.calls.length ?? 0;
    await screenOf(id);
    await screenOf(id);
    expect(followers[0]?.keep).toHaveBeenCalledTimes(count + 2);
    await vi.advanceTimersByTimeAsync(59_900);
    expect(followers[0]?.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(followers[0]?.stop).toHaveBeenCalledTimes(1);

    // The phone was in the pocket. The script is read only once.
    await look(id, 'again');
    expect(await linesOf(id)).toEqual(['again']);
    expect(followers).toHaveLength(2);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it('waits a short time after a failure', async () => {
    addRecorded('claude');
    const id = idAt(0);
    await look(id, 'x');
    events.length = 0;
    followers[0]?.options.onEnd('failed');
    await vi.advanceTimersByTimeAsync(200);
    // So an open page finds out.
    expect(events).toEqual([{ kind: 'screen', terminalId: id }]);
    await expect(done(registry.screen(id))).rejects.toThrow('The output cannot be read now.');
    await vi.advanceTimersByTimeAsync(4000);
    await expect(done(registry.screen(id))).rejects.toThrow('The output cannot be read now.');
    expect(followers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    await look(id, 'y');
    expect(await linesOf(id)).toEqual(['y']);
    expect(viewAt(0).show).toBe('screen');
  });

  it('tells at once when Docker does not work', async () => {
    addRecorded('claude');
    const result = registry.screen(idAt(0));
    result.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    followers[0]?.options.onEnd('failed');
    await expect(done(result)).rejects.toThrow('The output cannot be read now.');
  });

  it('fails without the program for the container, and reads it again later', async () => {
    addRecorded('claude');
    readFile.mockRejectedValueOnce(new Error('no file'));
    await expect(done(registry.screen(idAt(0)))).rejects.toThrow('The output cannot be read now.');
    await vi.advanceTimersByTimeAsync(5000);
    await look(idAt(0), 'x');
    expect(await linesOf(idAt(0))).toEqual(['x']);
  });

  it('waits only a short time for the first output', async () => {
    addRecorded('claude');
    let isDone = false;
    const result = registry.screen(idAt(0)).finally(() => {
      isDone = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    tell(START);
    await vi.advanceTimersByTimeAsync(1400);
    expect(isDone).toBe(false);
    await done(result, 200);
    expect(isDone).toBe(true);
  });

  it('gives a recording without any sign more time, because the container looks for it', async () => {
    addTerminal('claude', { creationOptions: {}, processId: 10 });
    await context.workspaceState.update(RECORDINGS_KEY, {
      10: { id: randomUUID(), folder: '/work/shop' },
    });
    await vi.advanceTimersByTimeAsync(0);
    const id = idAt(0);
    const missing = registry.screen(id);
    await vi.advanceTimersByTimeAsync(2500);
    tell({ kind: 'end' });
    followers[0]?.options.onEnd('closed');
    await expect(done(missing)).resolves.toEqual({ ok: false, error: 'not-shown' });

    // Silence is no failure. The answer comes before the host gives up after 5 s.
    addRecorded('slow');
    const slow = idAt(1);
    const result = registry.screen(slow);
    await expect(done(result, 4000)).resolves.toMatchObject({ ok: true });
    tell(START);
    tell('there');
    expect(await linesOf(slow)).toEqual(['there']);
    expect(followers).toHaveLength(2);
  });

  it('stays readable when the start is cut again and again', async () => {
    const terminal = addRecorded('claude');
    const id = idAt(0);
    await look(id, 'old');
    for (let count = 0; count < 5; count++) {
      tell({ kind: 'start', isCut: true });
      tell({ kind: 'size', cols: 80, rows: 24 });
      tell(`part ${String(count)}`);
    }
    expect(await linesOf(id)).toEqual(['part 4']);
    expect(await screenOf(id)).toMatchObject({ isCut: true, cols: 80 });
    await done(registry.text(id, 'a\nb'), 200);
    expect(sent(terminal)).toEqual(['\x1b[200~a\nb\x1b[201~', '\r']);
    expect(followers).toHaveLength(1);
  });

  it('keeps sizes and data in their order, and begins again at each start', async () => {
    addRecorded('claude');
    const id = idAt(0);
    await look(id, { kind: 'size', cols: 5, rows: 5 }, '123456', {
      kind: 'size',
      cols: 10,
      rows: 5,
    });
    let screen = await screenOf(id);
    expect(screen).toMatchObject({ cols: 10, isCut: false });
    // With the second size too early, it would be one line.
    expect(screen.lines.map(({ parts }) => textOf(parts))).toEqual(['12345', '6']);

    // Half of "ü" and half of a code must not go into the new screen.
    tell('old\x1b[3');
    tell({ kind: 'start', isCut: true });
    tell({ kind: 'size', cols: 20, rows: 5 });
    tell('new');
    screen = await screenOf(id);
    expect(screen).toMatchObject({ cols: 20, isCut: true, isWhole: true });
    expect(screen.lines.map(({ parts }) => textOf(parts))).toEqual(['new']);
  });

  it('sends only changes', async () => {
    addRecorded('claude');
    const id = idAt(0);
    await look(id, 'one\r\n');
    const { version } = await screenOf(id);
    tell('two');
    const result = await done(registry.screen(id, version));
    expect(result).toMatchObject({ ok: true, value: { isWhole: false } });
    expect(result.ok && result.value.lines.map(({ parts }) => textOf(parts))).toEqual(['two']);
  });

  it('keeps the last screen when the recording ends', async () => {
    const terminal = addRecorded('claude');
    const id = idAt(0);
    await look(id, 'bye');
    events.length = 0;
    tell({ kind: 'end' });
    followers[0]?.options.onEnd('closed');
    expect(viewAt(0)).toMatchObject({ show: 'screen', isRunning: false, canType: false });
    expect(events).toContainEqual({ kind: 'tabs' });
    await vi.advanceTimersByTimeAsync(100_000);
    expect(await linesOf(id)).toEqual(['bye']);
    expect(followers).toHaveLength(1);
    await expect(done(registry.text(id, 'x'), 200)).resolves.toEqual({
      ok: false,
      error: 'not-shown',
    });
    expect(terminal.sendText).not.toHaveBeenCalled();
  });

  it('cannot show a terminal whose recording did not start', async () => {
    addRecorded('claude');
    const id = idAt(0);
    const end = async (result: Promise<unknown>): Promise<unknown> => {
      result.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      followers.at(-1)?.options.onEnd('closed');
      return done(result);
    };
    // Docker needs a moment to start it, so a new terminal gets one more try.
    await expect(end(registry.screen(id))).rejects.toThrow('The output cannot be read now.');
    expect(viewAt(0).show).toBe('screen');
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(end(registry.screen(id))).resolves.toEqual({ ok: false, error: 'not-shown' });
    expect(viewAt(0)).toMatchObject({ show: 'none', canType: false, isRunning: false });
  });

  it('finds recordings after a reload', async () => {
    const saved = { id: randomUUID(), folder: '/work/shop' };
    await context.workspaceState.update(RECORDINGS_KEY, {
      10: saved,
      11: { id: '../x', folder: '/work/shop' },
      12: { ...saved, id: randomUUID() },
      13: { ...saved, id: randomUUID() },
    });
    addTerminal('claude', { creationOptions: {}, processId: 10 });
    addTerminal('bad id', { creationOptions: {}, processId: 11 });
    // Its own words count more than an old process ID.
    addTerminal('zsh', { creationOptions: {}, processId: 12, hasShellIntegration: true });
    // VS Code can write the path of the default shell into the options after a reload.
    addTerminal('pi', { creationOptions: { shellPath: '/bin/bash' }, processId: 13 });
    addTerminal('no process', { creationOptions: {} });
    const bash = addTerminal('bash', {
      creationOptions: { shellPath: '/bin/bash' },
      processId: 14,
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(events).toContainEqual({ kind: 'tabs' });
    expect(registry.views().map(({ show }) => show)).toEqual([
      'screen',
      'none',
      'commands',
      'screen',
      'none',
      'none',
    ]);
    // Nothing is saved for it, so it is a shell like all others.
    startIntegration(bash);
    expect(viewAt(5)).toMatchObject({ show: 'commands', canType: true });
    const id = idAt(0);
    const result = registry.screen(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(followers[0]?.options).toMatchObject({ id: saved.id, cwd: '/work/shop' });
    tell({ kind: 'end' });
    followers[0]?.options.onEnd('closed');
    await expect(done(result)).resolves.toEqual({ ok: false, error: 'not-shown' });
    expect(viewAt(0).show).toBe('none');
  });

  it('knows the agent after a reload', async () => {
    await context.workspaceState.update(RECORDINGS_KEY, {
      10: { id: randomUUID(), folder: '/work/shop', agent: 'claude' },
      11: { id: randomUUID(), folder: '/work/shop', agent: 'other' },
    });
    const terminal = addTerminal('title', { creationOptions: {}, processId: 10 });
    addTerminal('title', { creationOptions: {}, processId: 11 });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewAt(0)).toMatchObject({ agent: 'Claude Code', show: 'screen', canAttach: true });
    expect(viewAt(1)).not.toHaveProperty('agent');
    expect(viewAt(1).canAttach).toBe(false);
    await look(idAt(0), 'x');
    await done(registry.text(idAt(0), 'a\nb'), 200);
    expect(sent(terminal)).toEqual(['\x1b[200~a\nb\x1b[201~', '\r']);
  });

  it('keeps a message together after a reload and a cut', async () => {
    await context.workspaceState.update(RECORDINGS_KEY, {
      10: { id: randomUUID(), folder: '/work/shop' },
    });
    const terminal = addTerminal('claude', { creationOptions: {}, processId: 10 });
    await vi.advanceTimersByTimeAsync(0);
    await look(idAt(0), { kind: 'start', isCut: true }, 'x');
    await done(registry.text(idAt(0), 'a\nb'), 200);
    expect(sent(terminal)).toEqual(['\x1b[200~a\nb\x1b[201~', '\r']);
  });
});

describe('events', () => {
  it('sends at most 5 events per second', async () => {
    addRecorded('claude');
    const id = idAt(0);
    await look(id, 'x');
    await vi.advanceTimersByTimeAsync(1000);
    events.length = 0;
    for (let count = 1; count <= 100; count++) {
      tell(`\r${String(count)}`);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(events.length).toBeGreaterThan(3);
    expect(events.length).toBeLessThanOrEqual(6);
    // Two changes in one pause: the first is told at once, the last after the pause.
    await vi.advanceTimersByTimeAsync(1000);
    const before = events.length;
    tell('\ralmost');
    await vi.advanceTimersByTimeAsync(20);
    tell('\rlast');
    await vi.advanceTimersByTimeAsync(20);
    expect(events).toHaveLength(before + 1);
    await vi.advanceTimersByTimeAsync(200);
    expect(events).toHaveLength(before + 2);
    // Nothing of the output is in an event.
    expect(new Set(events.map((event) => JSON.stringify(event)))).toEqual(
      new Set([JSON.stringify({ kind: 'screen', terminalId: id })]),
    );
    const count = events.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events).toHaveLength(count);
  });

  it('tells about the screen of a shell only while somebody looks', async () => {
    const terminal = addShell();
    const id = idAt(0);
    const command = startCommand(terminal, 'npm test');
    command.write('1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.filter(({ kind }) => kind === 'screen')).toEqual([]);
    await screenOf(id);
    command.write('2');
    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toContainEqual({ kind: 'screen', terminalId: id });
    await vi.advanceTimersByTimeAsync(60_000);
    events.length = 0;
    command.write('3');
    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toEqual([]);
  });
});

describe('end', () => {
  it('forgets closed terminals', async () => {
    extra.push(rememberRecordings(context));
    const recordId = randomUUID();
    const spec = buildContainerTerminalSpec({ name: 'c', command: ['claude'], recordId });
    const terminal = addTerminal('c', { creationOptions: { ...spec, cwd: FOLDER }, processId: 7 });
    const id = idAt(0);
    await look(id, 'x');
    expect(context.workspaceState.get(RECORDINGS_KEY)).toEqual({
      7: { id: recordId, folder: FOLDER.fsPath, agent: 'claude' },
    });
    terminal.dispose();
    await vi.advanceTimersByTimeAsync(10);
    expect(registry.views()).toEqual([]);
    expect(followers[0]?.stop).toHaveBeenCalled();
    expect(context.workspaceState.get(RECORDINGS_KEY)).toEqual({});
    const gone = { ok: false, error: 'gone' };
    await expect(done(registry.screen(id))).resolves.toEqual(gone);
    await expect(done(registry.text(id, 'x'), 200)).resolves.toEqual(gone);
    await expect(done(registry.key(id, 'enter'), 200)).resolves.toEqual(gone);
    await expect(done(registry.close(id))).resolves.toEqual(gone);
    expect(terminal.sendText).not.toHaveBeenCalled();
  });

  it('does not wait for ever for a terminal that does not close', async () => {
    const terminal = addShell();
    terminal.dispose = () => undefined;
    await expect(done(registry.close(idAt(0)), 2100)).resolves.toEqual({
      ok: false,
      error: 'changed',
    });
  });

  it('stops all when the remote control stops, and keeps the ids', async () => {
    addRecorded('claude');
    const terminal = addShell();
    const ids = registry.views().map(({ id }) => id);
    await look(ids[0] ?? '', 'x');
    const waiting = registry.screen(ids[0] ?? '');
    const command = startCommand(terminal, 'x');
    registry.dispose();
    await expect(done(waiting)).resolves.toEqual({ ok: false, error: 'gone' });
    expect(followers[0]?.stop).toHaveBeenCalledTimes(1);
    expect(registry.views()).toEqual([]);
    events.length = 0;
    command.write('y');
    await command.end();
    tell('late');
    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    for (const event of [remote.openedTerminal, remote.closedTerminal, remote.startedCommand]) {
      // Only "watchShells" goes on.
      expect(event.count).toBe(1);
    }
    registry = makeRegistry();
    expect(registry.views().map(({ id }) => id)).toEqual(ids);
  });
});

describe('rememberRecordings', () => {
  it('saves only the id, the folder and the agent, and removes old entries after 60 s', async () => {
    const old = { id: randomUUID(), folder: '/work/shop' };
    await context.workspaceState.update(RECORDINGS_KEY, { 1: old, 2: old });
    addTerminal('reconnected', { creationOptions: {}, processId: 1 });
    addTerminal('zsh', { processId: 3 });
    const id = randomUUID();
    const spec = buildContainerTerminalSpec({ name: 'c', command: ['claude'], recordId: id });
    addTerminal('c', { creationOptions: { ...spec, cwd: '/work/shop' }, processId: 4 });
    addTerminal('no process', { creationOptions: { ...spec, cwd: '/work/shop' } });
    extra.push(rememberRecordings(context));
    await vi.advanceTimersByTimeAsync(59_000);
    const entry = { id, folder: '/work/shop', agent: 'claude' };
    expect(context.workspaceState.get(RECORDINGS_KEY)).toEqual({ 1: old, 2: old, 4: entry });
    await vi.advanceTimersByTimeAsync(1000);
    expect(context.workspaceState.get(RECORDINGS_KEY)).toEqual({ 1: old, 4: entry });
  });

  it('does not save a terminal that closed before it had a process', async () => {
    extra.push(rememberRecordings(context));
    let start: (id: number) => void = () => undefined;
    const processId = new Promise<number>((resolve) => {
      start = resolve;
    });
    const spec = buildContainerTerminalSpec({ name: 'c', command: ['pi'], recordId: randomUUID() });
    const terminal = addTerminal('c', { creationOptions: { ...spec, cwd: FOLDER }, processId });
    terminal.dispose();
    await vi.advanceTimersByTimeAsync(10);
    start(5);
    await vi.advanceTimersByTimeAsync(10);
    expect(context.workspaceState.get(RECORDINGS_KEY) ?? {}).toEqual({});
  });

  describe('when a terminal closes', () => {
    const { endRecording } = mocks;

    async function close(
      terminal: FakeTerminal,
      reason = TerminalExitReason.User,
    ): Promise<unknown[]> {
      await vi.advanceTimersByTimeAsync(10);
      terminal.end(reason);
      await vi.advanceTimersByTimeAsync(10);
      return endRecording.mock.calls.map(([recording]) => recording);
    }

    it.each([
      ['User', true],
      ['Extension', true],
      ['Shutdown', false],
      ['Process', false],
      ['Unknown', false],
    ] as const)('reason %s: ends the program: %s', async (reason, isEnded) => {
      extra.push(rememberRecordings(context));
      const id = randomUUID();
      const calls = await close(addRecorded('c', ['claude'], id), TerminalExitReason[reason]);
      expect(calls).toEqual(isEnded ? [{ id, folder: FOLDER.fsPath, agent: 'claude' }] : []);
    });

    it('does nothing without a reason', async () => {
      extra.push(rememberRecordings(context));
      remote.closedTerminal.fire(addRecorded('c'));
      await vi.advanceTimersByTimeAsync(10);
      expect(endRecording).not.toHaveBeenCalled();
    });

    it('uses the saved entry after a reload, and then removes it', async () => {
      const saved = { id: randomUUID(), folder: '/work/shop' };
      await context.workspaceState.update(RECORDINGS_KEY, { 1: saved });
      const terminal = addTerminal('c', { creationOptions: {}, processId: 1 });
      extra.push(rememberRecordings(context));
      expect(await close(terminal)).toEqual([saved]);
      expect(context.workspaceState.get(RECORDINGS_KEY)).toEqual({});
    });

    it('ignores terminals without a recording, and wrong ids', async () => {
      const wrong = { id: '../x', folder: '/work/shop' };
      const old = { id: randomUUID(), folder: '/work/shop' };
      await context.workspaceState.update(RECORDINGS_KEY, { 1: wrong, 2: old });
      extra.push(rememberRecordings(context));
      await close(addTerminal('wrong', { creationOptions: {}, processId: 1 }));
      await close(addRecorded('wrong', ['claude'], 'x; reboot'));
      // A shell of this computer that has an old process ID now.
      await close(addShell('zsh', { processId: 2 }));
      await close(addShell());
      await close(addTerminal('pty', { creationOptions: { name: 'pty', pty: {} } }));
      expect(endRecording).not.toHaveBeenCalled();
    });

    it('does not run Docker in a folder without trust', async () => {
      extra.push(rememberRecordings(context));
      vi.spyOn(vscode.workspace, 'isTrusted', 'get').mockReturnValue(false);
      expect(await close(addRecorded('c'))).toEqual([]);
    });
  });
});
