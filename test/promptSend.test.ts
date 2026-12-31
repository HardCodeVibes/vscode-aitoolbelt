// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import {
  SEND_BLOCK_REASONS,
  agentOfTerminal,
  chooseTarget,
  cleanForPaste,
  isTerminalVisible,
  sendBlockReason,
  toPasteSequence,
  type SendBlockInput,
} from '../src/prompts/send';
import { recordCommand } from '../src/terminals/record';

describe('cleanForPaste', () => {
  it('normalizes line endings and removes control characters', () => {
    expect(cleanForPaste('a\r\nb\rc\t\x1b[201~d\x07')).toBe('a\nb\nc\t[201~d');
  });
  it('removes C1 controls and DEL', () => {
    expect(cleanForPaste('a\x7fb\x85c\x9fd')).toBe('abcd');
  });
  it('wraps in paste markers', () => {
    expect(toPasteSequence('x')).toBe('\x1b[200~x\x1b[201~');
    expect(toPasteSequence('a\x1b[201~b')).toBe('\x1b[200~a[201~b\x1b[201~');
  });
});

describe('agentOfTerminal', () => {
  const docker = (shellArgs: string[] | string) => ({ shellPath: 'docker', shellArgs });
  it('finds the agent', () => {
    expect(agentOfTerminal(docker(['compose', 'exec', 'dev', 'claude']))).toBe('claude');
    expect(
      agentOfTerminal(
        docker([
          'compose',
          'exec',
          '--workdir',
          '/workspace/a',
          'dev',
          'opencode',
          '--session',
          's1',
        ]),
      ),
    ).toBe('opencode');
  });
  it('finds the agent in both forms', () => {
    const resume = ['claude', '--resume', '1'];
    const inFolder = ['compose', 'exec', '--workdir', '/x', 'dev'];
    expect(agentOfTerminal(docker(['compose', 'exec', 'dev', 'claude']))).toBe('claude');
    expect(agentOfTerminal(docker([...inFolder, ...resume]))).toBe('claude');
    expect(
      agentOfTerminal(docker(['compose', 'exec', 'dev', ...recordCommand('id-1', ['claude'])])),
    ).toBe('claude');
    expect(agentOfTerminal(docker([...inFolder, ...recordCommand('id-1', resume)]))).toBe('claude');
    expect(
      agentOfTerminal(docker(['compose', 'exec', 'dev', ...recordCommand('id-1', ['zsh'])])),
    ).toBeUndefined();
  });
  it('skips the options of docker', () => {
    const env = ['--env', 'A=1'];
    expect(agentOfTerminal(docker(['compose', 'exec', ...env, 'dev', 'claude']))).toBe('claude');
    expect(
      agentOfTerminal(docker(['compose', 'exec', ...env, '--workdir', '/x', 'dev', 'pi'])),
    ).toBe('pi');
    expect(agentOfTerminal(docker(['compose', 'exec', ...env]))).toBeUndefined();
    expect(agentOfTerminal(docker(['compose', 'exec', '--env', 'dev', 'claude']))).toBeUndefined();
  });
  it('ignores other terminals', () => {
    expect(agentOfTerminal(docker(['compose', 'exec', 'dev', 'zsh']))).toBeUndefined();
    expect(
      agentOfTerminal({ shellPath: 'bash', shellArgs: ['compose', 'exec', 'dev', 'claude'] }),
    ).toBeUndefined();
    expect(agentOfTerminal(docker('compose exec dev claude'))).toBeUndefined();
    expect(agentOfTerminal({ shellPath: 'docker' })).toBeUndefined();
    expect(agentOfTerminal(docker(['compose', 'exec', 'dev']))).toBeUndefined();
    expect(agentOfTerminal(docker(['compose', 'exec', 'other', 'claude']))).toBeUndefined();
  });
});

describe('chooseTarget', () => {
  it('handles the cases', () => {
    expect(chooseTarget([])).toEqual({ kind: 'none' });
    expect(chooseTarget([{ item: 'a', visible: false }])).toEqual({ kind: 'one', item: 'a' });
    expect(
      chooseTarget([
        { item: 'a', visible: false },
        { item: 'b', visible: true },
      ]),
    ).toEqual({ kind: 'one', item: 'b' });
    expect(
      chooseTarget([
        { item: 'a', visible: true },
        { item: 'b', visible: true },
      ]),
    ).toEqual({ kind: 'ask', items: ['a', 'b'] });
    expect(
      chooseTarget([
        { item: 'a', visible: false },
        { item: 'b', visible: false },
        { item: 'c', visible: false },
      ]),
    ).toEqual({ kind: 'ask', items: ['a', 'b', 'c'] });
  });
  it('puts visible items first and keeps the order', () => {
    expect(
      chooseTarget([
        { item: 'a', visible: false },
        { item: 'b', visible: true },
        { item: 'c', visible: false },
        { item: 'd', visible: true },
      ]),
    ).toEqual({ kind: 'ask', items: ['b', 'd', 'a', 'c'] });
  });
});

describe('sendBlockReason', () => {
  const ok: SendBlockInput = {
    templateErrors: 0,
    fieldErrors: 0,
    missingChoices: 0,
    running: 0,
    needsApproval: 0,
    hasEnvironment: true,
    untrusted: false,
    targetCount: 1,
  };
  it('allows sending', () => {
    expect(sendBlockReason(ok)).toBeUndefined();
  });
  it('gives each reason', () => {
    expect(sendBlockReason({ ...ok, hasEnvironment: false })).toBe(
      SEND_BLOCK_REASONS.noEnvironment,
    );
    expect(sendBlockReason({ ...ok, untrusted: true })).toBe(SEND_BLOCK_REASONS.untrusted);
    expect(sendBlockReason({ ...ok, templateErrors: 1 })).toBe(SEND_BLOCK_REASONS.templateErrors);
    expect(sendBlockReason({ ...ok, fieldErrors: 1 })).toBe(SEND_BLOCK_REASONS.fieldErrors);
    expect(sendBlockReason({ ...ok, needsApproval: 1 })).toBe(SEND_BLOCK_REASONS.needsApproval);
    expect(sendBlockReason({ ...ok, running: 1 })).toBe(SEND_BLOCK_REASONS.running);
    expect(sendBlockReason({ ...ok, missingChoices: 1 })).toBe(SEND_BLOCK_REASONS.missingChoices);
    expect(sendBlockReason({ ...ok, targetCount: 0 })).toBe(SEND_BLOCK_REASONS.noTarget);
  });
  it('keeps the order', () => {
    const all: SendBlockInput = {
      templateErrors: 1,
      fieldErrors: 1,
      missingChoices: 1,
      running: 1,
      needsApproval: 1,
      hasEnvironment: false,
      untrusted: true,
      targetCount: 0,
    };
    expect(sendBlockReason(all)).toBe(SEND_BLOCK_REASONS.noEnvironment);
    const untrusted = { ...all, hasEnvironment: true };
    expect(sendBlockReason(untrusted)).toBe(SEND_BLOCK_REASONS.untrusted);
    const a = { ...untrusted, untrusted: false };
    expect(sendBlockReason(a)).toBe(SEND_BLOCK_REASONS.templateErrors);
    const b = { ...a, templateErrors: 0 };
    expect(sendBlockReason(b)).toBe(SEND_BLOCK_REASONS.fieldErrors);
    const c = { ...b, fieldErrors: 0 };
    expect(sendBlockReason(c)).toBe(SEND_BLOCK_REASONS.needsApproval);
    const d = { ...c, needsApproval: 0 };
    expect(sendBlockReason(d)).toBe(SEND_BLOCK_REASONS.running);
    expect(sendBlockReason({ ...d, running: 0 })).toBe(SEND_BLOCK_REASONS.missingChoices);
  });
});

describe('isTerminalVisible', () => {
  const tab = (label: string, isActive: boolean, isTerminal = true) => ({
    label,
    isActive,
    isTerminal,
  });

  it('two editor terminals behind other tabs: neither is visible, also the last focused one', () => {
    const tabs = [
      tab('AI ToolBelt: Claude Code', false),
      tab('AI ToolBelt: pi', false),
      tab('a.ts', true, false),
    ];
    expect(isTerminalVisible('AI ToolBelt: Claude Code', true, tabs)).toBe(false);
    expect(isTerminalVisible('AI ToolBelt: pi', false, tabs)).toBe(false);
  });

  it('a panel terminal that is the active terminal is visible', () => {
    expect(isTerminalVisible('AI ToolBelt: Claude Code', true, [tab('a.ts', true, false)])).toBe(
      true,
    );
    expect(isTerminalVisible('AI ToolBelt: Claude Code', false, [])).toBe(false);
  });

  it('an editor terminal that is the active tab of a group is visible', () => {
    const tabs = [tab('a.ts', false, false), tab('AI ToolBelt: Claude Code', true)];
    expect(isTerminalVisible('AI ToolBelt: Claude Code', false, tabs)).toBe(true);
  });

  it('a file tab with the same label does not count', () => {
    expect(isTerminalVisible('notes', false, [tab('notes', true, false)])).toBe(false);
  });
});
