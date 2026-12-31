// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { answerDocker, type FakeState } from '../scripts/demos/lib/dockerAnswers.ts';
import { encodeGif, planFrames, POSTER_MS, withPoster } from '../scripts/demos/lib/encode.ts';
import { fillIn, runDialog, type AgentStep } from '../scripts/demos/lib/agentDialog.ts';
import { withCleanup } from '../scripts/demos/lib/cleanup.ts';
import { failureText } from '../scripts/demos/lib/problems.ts';
import { canInstall, missingTools } from '../scripts/demos/lib/tools.ts';

import { bridgeAddArgs, bridgeShowArgs, isAddOk, isOurServer } from '../src/bridge/agentConfig';
import {
  buildContainerTerminalSpec,
  parseComposePs,
  parseConfigHash,
  parseWhichOutput,
} from '../src/environment/compose';
import { parseDockerInfo } from '../src/environment/resources';

describe('tools of the demos', () => {
  it.each([
    ['linux', true, true],
    ['linux', false, false],
    ['darwin', false, false],
    ['darwin', true, false],
    ['win32', false, false],
  ])('on %s, container %s: may install is %s', (platform, inContainer, expected) => {
    expect(canInstall({ platform, inContainer })).toBe(expected);
  });

  it('names every missing tool', () => {
    expect(missingTools({})).toEqual([
      'VS Code server',
      'Chromium',
      'system libraries',
      'ffmpeg',
      'gifsicle',
    ]);
    expect(missingTools({ ffmpeg: '/usr/bin/ffmpeg' })).not.toContain('ffmpeg');
  });
});

describe('planFrames', () => {
  const frame = (file: string, at: number): { file: string; at: number } => ({ file, at });

  it('shows each picture until the next one, in steps of 80 ms', () => {
    expect(planFrames([frame('a', 0), frame('b', 400), frame('c', 1000)], [], 2000)).toEqual([
      { file: 'a', ms: 400 },
      { file: 'b', ms: 560 },
      { file: 'c', ms: 1040 },
    ]);
  });

  it('keeps only the last picture of a step', () => {
    expect(planFrames([frame('a', 0), frame('b', 20), frame('c', 40)], [], 160)).toEqual([
      { file: 'c', ms: 160 },
    ]);
  });

  it('leaves out the time of a cut, and shows the picture after it', () => {
    const cuts = [{ from: 400, to: 5000 }];
    expect(planFrames([frame('a', 0), frame('b', 3000), frame('c', 5080)], cuts, 5400)).toEqual([
      { file: 'a', ms: 400 },
      { file: 'b', ms: 80 },
      { file: 'c', ms: 320 },
    ]);
  });

  it('refuses a recording without pictures', () => {
    expect(() => planFrames([], [], 1000)).toThrow('no pictures');
  });
});

describe('withPoster', () => {
  const frames = [
    { file: 'a', ms: 400 },
    { file: 'b', ms: 560 },
  ];

  it.each([
    [0, 'a'],
    [0.39, 'a'],
    [0.4, 'b'],
    [0.95, 'b'],
  ])('starts with the picture at %d s, and keeps the story', (seconds, file) => {
    expect(withPoster(frames, seconds)).toEqual([{ file, ms: POSTER_MS }, ...frames]);
  });

  it('refuses a time after the end', () => {
    expect(() => withPoster(frames, 0.96)).toThrow('The recording has only 0.96 s');
  });
});

describe.skipIf(process.platform === 'win32')('encodeGif', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'demo-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const program = (name: string, script: string): string => {
    const file = path.join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o755);
    return file;
  };

  it.each([
    ['ffmpeg fails', 'exit 1'],
    ['the result is damaged', 'for last; do :; done; echo broken > "$last"'],
  ])('keeps the old GIF when %s', async (_name, script) => {
    const target = path.join(dir, 'old.gif');
    writeFileSync(target, 'old');
    const tools = {
      ffmpeg: program('ffmpeg', script),
      gifsicle: program('gifsicle', script),
      libraryPath: '',
    };
    const frames = [{ file: path.join(dir, 'a.png'), ms: 80 }];
    await expect(encodeGif(frames, target, { scale: 1 }, tools)).rejects.toThrow();
    expect(readFileSync(target, 'utf8')).toBe('old');
    expect(existsSync(`${target}.new`)).toBe(false);
  });
});

describe('withCleanup', () => {
  it('stops everything in reverse order, also after an error', async () => {
    const stopped: string[] = [];
    const run = withCleanup((later) => {
      later(() => void stopped.push('server'));
      later(() => {
        stopped.push('browser');
        throw new Error('already closed');
      });
      return Promise.reject(new Error('The scene failed.'));
    });
    await expect(run).rejects.toThrow('The scene failed.');
    expect(stopped).toEqual(['browser', 'server']);
  });

  it('stops everything when the user presses Ctrl+C', async () => {
    const stop = vi.fn();
    const run = withCleanup(async (later) => {
      later(stop);
      process.emit('SIGINT');
      await new Promise(() => undefined);
    });
    await expect(run).rejects.toThrow('Stopped');
    expect(stop).toHaveBeenCalledOnce();
  });

  it('stops also what starts after Ctrl+C, and ends the work', async () => {
    const stop = vi.fn();
    const goesOn = vi.fn();
    const run = withCleanup(async (later) => {
      process.emit('SIGINT');
      await new Promise((resolve) => setTimeout(resolve, 20));
      later(stop);
      goesOn();
    });
    await expect(run).rejects.toThrow('Stopped');
    await vi.waitFor(() => {
      expect(stop).toHaveBeenCalledOnce();
    });
    expect(goesOn).not.toHaveBeenCalled();
  });
});

describe('failureText', () => {
  it('names the problems of the fake docker and of the agent', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'aitoolbelt-demo-'));
    try {
      expect(failureText('apps', root)).toContain(path.join(root, 'error.png'));
      writeFileSync(path.join(root, 'problems.log'), 'Unknown call: docker compose down\n');
      expect(failureText('apps', root)).toContain('Unknown call: docker compose down');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('answerDocker', () => {
  const state: FakeState = { container: 'running', image: true, agents: ['claude', 'pi'] };
  const textOf = (args: string[], from = state): string => {
    const answer = answerDocker(args, from);
    if (answer.kind !== 'text' || answer.exitCode !== 0) {
      throw new Error(`${args.join(' ')}: ${JSON.stringify(answer)}`);
    }
    return answer.stdout;
  };

  it('gives answers that the extension can read', () => {
    expect(textOf(['info', '--format', '{{.OperatingSystem}}'])).toBe('Docker Desktop');
    expect(textOf(['info', '--format', '{{.ServerVersion}}'])).not.toBe('');
    expect(parseDockerInfo(textOf(['info', '--format', '{{json .}}']))).toMatchObject({ cpus: 8 });
    const ps = ['compose', 'ps', '--all', '--format', 'json', 'dev'];
    expect(parseComposePs(textOf(ps))[0]).toMatchObject({ service: 'dev', state: 'running' });
    expect(parseComposePs(textOf(ps, { ...state, container: 'none' }))).toEqual([]);
    const which = ['compose', 'exec', '-T', 'dev', 'which', 'claude', 'opencode', 'pi'];
    expect(parseWhichOutput(textOf(which))).toEqual(['claude', 'pi']);
    expect(parseConfigHash(textOf(['compose', 'config', '--hash', 'dev']))).toBeDefined();
  });

  it.each(['claude', 'opencode', 'pi'] as const)('sets up the bridge for %s', (agent) => {
    const exec = ['compose', 'exec', '-T', 'dev'];
    expect(isAddOk(agent, 0, textOf([...exec, ...bridgeAddArgs(agent)]))).toBe(true);
    const show = bridgeShowArgs(agent, 'vscode');
    if (show) {
      const answer = answerDocker([...exec, ...show], state);
      if (answer.kind !== 'text') {
        throw new Error(JSON.stringify(answer));
      }
      // Not set up yet: the extension must add it.
      expect(isOurServer(agent, 'vscode', answer.stdout)).toBe(false);
    }
  });

  it('starts agents, the collector and the long commands', () => {
    expect(answerDocker(['compose', 'exec', 'dev', 'claude'], state)).toEqual({
      kind: 'agent',
      agent: 'claude',
    });
    expect(
      answerDocker(
        ['compose', 'exec', '--workdir', '/workspace', 'dev', 'pi', '--session', 'x'],
        state,
      ),
    ).toEqual({ kind: 'agent', agent: 'pi' });
    const kindOf = (...args: string[]): string => answerDocker(['compose', ...args], state).kind;
    expect(kindOf('exec', '-T', 'dev', 'node', '-')).toBe('collector');
    expect(kindOf('build', '--no-cache')).toBe('build');
    expect(kindOf('up', '-d')).toBe('up');
  });

  it('knows the terminals of the extension: they are recorded', () => {
    const recorded = (command: string[], cwd?: string) =>
      answerDocker(
        buildContainerTerminalSpec({
          name: 'x',
          command,
          recordId: '5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31',
          ...(cwd !== undefined && { cwd }),
        }).shellArgs,
        state,
      );
    expect(recorded(['claude'])).toEqual({ kind: 'agent', agent: 'claude' });
    expect(recorded(['pi', '--session', "it's"], '/workspace')).toEqual({
      kind: 'agent',
      agent: 'pi',
    });
    expect(recorded(['rm', '-rf', '/'])).toEqual({ kind: 'unknown' });
  });

  it('knows the program that follows a recording', () => {
    const follow = (...args: string[]) =>
      answerDocker(['compose', 'exec', '-T', 'dev', 'node', '-e', ...args], state);
    expect(follow('script', '5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31')).toEqual({ kind: 'follower' });
    expect(follow('script', '../other')).toEqual({ kind: 'unknown' });
    expect(follow('script')).toEqual({ kind: 'unknown' });
  });

  it.each([
    [['compose', 'down']],
    [['compose', 'exec', 'dev', 'rm', '-rf', '/']],
    [['run', 'x']],
    [[]],
  ])('does not know %j', (args) => {
    expect(answerDocker(args, state)).toEqual({ kind: 'unknown' });
  });
});

describe('dialog of the replayed agent', () => {
  const ID = '5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31';

  function play(steps: AgentStep[], inputs: string[], results: string[] = []) {
    const calls: { name: string; args: unknown }[] = [];
    const shown: string[] = [];
    const io = {
      input: () => Promise.resolve(inputs.shift() ?? ''),
      say: (text: string) => Promise.resolve(void shown.push(text)),
      pause: () => Promise.resolve(),
      callTool: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        const text = results.shift() ?? 'ok';
        return Promise.resolve({ text, isError: text.startsWith('Error') });
      },
      showCall: () => Promise.resolve(),
    };
    return { done: runDialog(steps, io), calls, shown };
  }

  it('fills in the id of the last answer', () => {
    expect(fillIn({ id: '$id', tasks: [{ title: 'a' }] }, ID)).toEqual({
      id: ID,
      tasks: [{ title: 'a' }],
    });
  });

  it('waits for the text of the user, and calls the tools with the real id', async () => {
    const { done, calls, shown } = play(
      [
        { waitFor: 'progress' },
        { call: 'vscode_open_progress', arguments: { title: 'x' } },
        { call: 'vscode_close_progress', arguments: { id: '$id' } },
        { say: 'Done.' },
      ],
      ['Show your progress'],
      [`Progress opened. Id: ${ID}. Use this id`],
    );
    await done;
    expect(calls[1]).toEqual({ name: 'vscode_close_progress', args: { id: ID } });
    expect(shown).toEqual(['Done.']);
  });

  it('calls the tools with the path of the last open tab', async () => {
    const tab = '/vscode-tabs/3f9a1c2e/shop.ai-board';
    const { done, calls } = play(
      [
        { call: 'vscode_list_boards', arguments: {} },
        { call: 'vscode_get_board', arguments: { path: '$tab' } },
      ],
      [],
      [`${tab} "Shop" 0 cards (open tab)`],
    );
    await done;
    expect(calls[1]).toEqual({ name: 'vscode_get_board', args: { path: tab } });
  });

  it('fails when the user text is another one, or a tool fails', async () => {
    await expect(play([{ waitFor: 'login' }], ['checkout']).done).rejects.toThrow('login');
    const call = { call: 'vscode_open_file', arguments: {} };
    await expect(play([call], [], ['Error: no file']).done).rejects.toThrow('no file');
  });
});
