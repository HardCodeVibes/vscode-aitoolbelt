// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  CONFIG_HASH_LABEL,
  buildContainerTerminalSpec,
  decideStartAction,
  hasConfigChanged,
  parseComposePs,
  parseConfigHash,
  parseLabels,
  parseWhichOutput,
  type ContainerInfo,
} from '../src/environment/compose';
import { agentOfTerminal } from '../src/prompts/send';
import { recordCommand } from '../src/terminals/record';

function container(state: string, labels: Record<string, string> = {}): ContainerInfo {
  return { service: 'dev', state, labels };
}

describe('parseComposePs', () => {
  it('reads JSON lines (newer Docker Compose)', () => {
    const output = [
      JSON.stringify({ Service: 'dev', State: 'running', Labels: 'a=1,b=2' }),
      JSON.stringify({ Service: 'db', State: 'exited', Labels: '' }),
    ].join('\n');
    expect(parseComposePs(output)).toEqual([
      { service: 'dev', state: 'running', labels: { a: '1', b: '2' } },
      { service: 'db', state: 'exited', labels: {} },
    ]);
  });

  it('reads a JSON array (older Docker Compose)', () => {
    const output = JSON.stringify([{ Service: 'dev', State: 'Paused' }]);
    expect(parseComposePs(output)).toEqual([{ service: 'dev', state: 'paused', labels: {} }]);
  });

  it('returns nothing for empty or broken output', () => {
    expect(parseComposePs('')).toEqual([]);
    expect(parseComposePs('  \n')).toEqual([]);
    expect(parseComposePs('not json\n{"Service":1}')).toEqual([]);
  });
});

describe('parseLabels', () => {
  it('keeps "=" in values', () => {
    expect(parseLabels('x=a=b,y=')).toEqual({ x: 'a=b', y: '' });
  });
});

describe('parseConfigHash', () => {
  it('finds the hash of the service', () => {
    expect(parseConfigHash('db 111\ndev 222\n')).toBe('222');
    expect(parseConfigHash('')).toBeUndefined();
  });
});

describe('decideStartAction', () => {
  it.each([
    ['running', 'none'],
    ['paused', 'unpause'],
    ['exited', 'start'],
    ['created', 'start'],
    ['restarting', 'wait'],
    ['dead', 'error'],
    ['removing', 'error'],
    ['something-new', 'error'],
  ])('%s -> %s', (state, kind) => {
    expect(decideStartAction(container(state)).kind).toBe(kind);
  });

  it('creates a container only when there is none', () => {
    expect(decideStartAction(undefined).kind).toBe('create');
  });
});

describe('hasConfigChanged', () => {
  it('compares the label with the current hash', () => {
    const c = container('running', { [CONFIG_HASH_LABEL]: 'aaa' });
    expect(hasConfigChanged(c, 'aaa')).toBe(false);
    expect(hasConfigChanged(c, 'bbb')).toBe(true);
  });
  it('is false when a hash is unknown', () => {
    expect(hasConfigChanged(container('running'), 'bbb')).toBe(false);
    expect(hasConfigChanged(container('running', { [CONFIG_HASH_LABEL]: 'aaa' }), undefined)).toBe(
      false,
    );
  });
});

describe('parseWhichOutput', () => {
  it('returns the found commands', () => {
    expect(
      parseWhichOutput('/home/node/.local/bin/claude\n/home/node/.npm-global/bin/pi\n'),
    ).toEqual(['claude', 'pi']);
  });
  it('ignores other lines', () => {
    expect(parseWhichOutput('which: no opencode\n\n')).toEqual([]);
  });
});

describe('buildContainerTerminalSpec', () => {
  it('gives docker the wrapped command', () => {
    const command = ['claude', '--resume', 'abc'];
    const cwd = '/workspace/app';
    expect(
      buildContainerTerminalSpec({ name: 'Claude Code', command, cwd, recordId: 'id-1' }),
    ).toEqual({
      name: 'Claude Code',
      shellPath: 'docker',
      shellArgs: ['compose', 'exec', '--workdir', cwd, 'dev', ...recordCommand('id-1', command)],
      hideFromUser: true,
    });
  });

  it('gives no working folder when there is none', () => {
    const spec = buildContainerTerminalSpec({ name: 'x', command: ['claude'], recordId: 'id-1' });
    expect(spec.shellArgs).toEqual([
      'compose',
      'exec',
      'dev',
      ...recordCommand('id-1', ['claude']),
    ]);
  });

  it('starts Claude Code in its classic view when the user wants it', () => {
    const cwd = '/workspace/app';
    const spec = buildContainerTerminalSpec({
      name: 'x',
      command: ['claude'],
      cwd,
      recordId: 'id-1',
      isClassicView: true,
    });
    expect(spec.shellArgs).toEqual([
      ...['compose', 'exec', '--env', 'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1'],
      ...['--workdir', cwd, 'dev', ...recordCommand('id-1', ['claude'])],
    ]);
    // The rest of the extension still knows the terminal.
    expect(agentOfTerminal(spec)).toBe('claude');
  });

  it('hides the terminal from other extensions (no Python venv activation in the agent)', () => {
    const spec = buildContainerTerminalSpec({ name: 'x', command: ['zsh'], recordId: 'id-1' });
    expect(spec.hideFromUser).toBe(true);
  });
});
