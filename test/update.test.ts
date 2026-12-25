// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { AGENTS } from '../src/environment/agents';
import { decideOutcome, formatUpdateResult, parseVersion } from '../src/environment/update';

describe('update commands', () => {
  it('has an update command for every agent', () => {
    const byId = Object.fromEntries(AGENTS.map((a) => [a.id, a]));
    expect(byId['claude']?.updateArgs).toEqual(['claude', 'update']);
    expect(byId['opencode']?.updateArgs).toEqual(['opencode', 'upgrade']);
    expect(byId['pi']?.updateArgs).toEqual(['pi', 'update']);
    expect(byId['pi']?.updateFallbackArgs).toEqual([
      'npm',
      'install',
      '-g',
      '--ignore-scripts',
      '@earendil-works/pi-coding-agent@latest',
    ]);
    expect(byId['claude']?.updateFallbackArgs).toBeUndefined();
    for (const agent of AGENTS) {
      expect(agent.updateArgs[0]).toBe(agent.command);
    }
  });
});

describe('parseVersion', () => {
  it.each([
    ['2.1.353 (Claude Code)', '2.1.353'],
    ['opencode v2.6.4\n', '2.6.4'],
    ['1.10.0', '1.10.0'],
    ['1.2.3-beta.1', '1.2.3-beta.1'],
    ['', undefined],
    ['no version here', undefined],
  ])('%j -> %s', (output, version) => {
    expect(parseVersion(output)).toBe(version);
  });
});

describe('decideOutcome', () => {
  it('decides from success and versions', () => {
    expect(decideOutcome(false, '1.0.0', '1.0.0')).toBe('failed');
    expect(decideOutcome(true, '1.0.0', '1.0.1')).toBe('updated');
    expect(decideOutcome(true, '1.0.0', '1.0.0')).toBe('current');
    expect(decideOutcome(true, undefined, '1.0.0')).toBe('updated');
    expect(decideOutcome(true, undefined, undefined)).toBe('updated');
  });
});

describe('formatUpdateResult', () => {
  it('formats every outcome', () => {
    expect(
      formatUpdateResult({
        label: 'Claude Code',
        outcome: 'updated',
        before: '2.1.3',
        after: '2.1.5',
      }),
    ).toBe('Claude Code: 2.1.3 → 2.1.5');
    expect(formatUpdateResult({ label: 'opencode', outcome: 'current', after: '2.6.4' })).toBe(
      'opencode: up to date (2.6.4)',
    );
    expect(formatUpdateResult({ label: 'pi', outcome: 'updated', after: '1.10.0' })).toBe(
      'pi: updated to 1.10.0',
    );
    expect(formatUpdateResult({ label: 'pi', outcome: 'updated' })).toBe('pi: updated');
    expect(formatUpdateResult({ label: 'pi', outcome: 'failed' })).toBe('pi: failed');
    expect(formatUpdateResult({ label: 'pi', outcome: 'skipped' })).toBe('pi: skipped');
  });
});
