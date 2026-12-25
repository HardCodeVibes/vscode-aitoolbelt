// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  buildSessionViews,
  filterSessions,
  resumeCommand,
  sessionKey,
  type AgentSession,
} from '../src/sessions/model';
import { isFromWebviewMessage } from '../src/sessions/protocol';
import {
  parseSettingsFile,
  readSessionSettings,
  stringifySettingsFile,
  updateSessionSettings,
} from '../src/sessions/settings';

function session(
  agent: AgentSession['agent'],
  id: string,
  updatedAt: number,
  title = id,
): AgentSession {
  return {
    agent,
    id,
    title,
    cwd: '/workspace/app',
    cwdExists: true,
    createdAt: 0,
    updatedAt,
    resumeArg: id,
  };
}

describe('buildSessionViews', () => {
  it('sorts favorites first, then by last change', () => {
    const views = buildSessionViews(
      [
        session('claude', 'old', 1),
        session('pi', 'new', 3),
        session('opencode', 'fav', 0),
        session('claude', 'mid', 2),
      ],
      { 'opencode:fav': { favorite: true } },
    );
    expect(views.map((v) => v.id)).toEqual(['fav', 'new', 'mid', 'old']);
    expect(views[0]?.favorite).toBe(true);
  });

  it('uses the own title when there is one', () => {
    const [view] = buildSessionViews([session('claude', 'a', 1, 'Agent title')], {
      'claude:a': { title: '  My title ' },
    });
    expect(view).toMatchObject({
      displayTitle: 'My title',
      hasCustomTitle: true,
      title: 'Agent title',
    });
    const [plain] = buildSessionViews([session('claude', 'a', 1, 'Agent title')], {
      'claude:a': { title: ' ' },
    });
    expect(plain).toMatchObject({ displayTitle: 'Agent title', hasCustomTitle: false });
  });
});

describe('filterSessions', () => {
  const views = buildSessionViews(
    [session('claude', 'a', 1, 'Fix login'), session('pi', 'b', 2, 'Dark mode')],
    {},
  );
  it('filters by words and agent', () => {
    expect(filterSessions(views, 'login FIX', 'all').map((v) => v.id)).toEqual(['a']);
    expect(filterSessions(views, '', 'pi').map((v) => v.id)).toEqual(['b']);
    expect(filterSessions(views, 'claude', 'all').map((v) => v.id)).toEqual(['a']);
    expect(filterSessions(views, 'nothing', 'all')).toEqual([]);
  });
});

describe('resumeCommand', () => {
  it('builds the command for each agent', () => {
    expect(resumeCommand(session('claude', 'id1', 0))).toEqual({
      cwd: '/workspace/app',
      command: ['claude', '--resume', 'id1'],
    });
    expect(resumeCommand(session('opencode', 'ses', 0)).command).toEqual([
      'opencode',
      '--session',
      'ses',
    ]);
    expect(
      resumeCommand({ ...session('pi', 'p', 0), resumeArg: '/home/node/.pi/x.jsonl' }).command,
    ).toEqual(['pi', '--session', '/home/node/.pi/x.jsonl']);
  });
  it('uses /workspace when the folder is gone or unknown', () => {
    expect(resumeCommand({ ...session('claude', 'x', 0), cwdExists: false }).cwd).toBe(
      '/workspace',
    );
    expect(resumeCommand({ ...session('claude', 'x', 0), cwd: '' }).cwd).toBe('/workspace');
  });
});

describe('settings.user.json', () => {
  it('keeps other keys and removes empty entries', () => {
    let settings = parseSettingsFile('{"other": 1}');
    settings = updateSessionSettings(settings, 'claude:a', {
      title: '  New   title ',
      favorite: true,
    });
    expect(settings).toEqual({
      other: 1,
      sessions: { 'claude:a': { title: 'New title', favorite: true } },
    });

    settings = updateSessionSettings(settings, 'claude:a', { favorite: false });
    expect(readSessionSettings(settings)).toEqual({ 'claude:a': { title: 'New title' } });

    settings = updateSessionSettings(settings, 'claude:a', { title: undefined });
    expect(settings).toEqual({ other: 1, sessions: {} });
  });

  it('cuts long titles', () => {
    const settings = updateSessionSettings({}, 'k', { title: 'x'.repeat(500) });
    expect(readSessionSettings(settings)['k']?.title).toHaveLength(200);
  });

  it('reads empty and broken files safely', () => {
    expect(parseSettingsFile('')).toEqual({});
    expect(() => parseSettingsFile('[]')).toThrow();
    expect(() => parseSettingsFile('{oops')).toThrow();
    expect(readSessionSettings({ sessions: [1] })).toEqual({});
    const proto = readSessionSettings(
      JSON.parse('{"sessions":{"__proto__":{"favorite":true}}}') as Record<string, unknown>,
    );
    expect(Object.getPrototypeOf(proto)).toBe(Object.prototype);
    expect(readSessionSettings({ sessions: { a: { title: 3, favorite: 'yes' } } })).toEqual({
      a: {},
    });
  });

  it('writes formatted JSON with a new line at the end', () => {
    expect(stringifySettingsFile({ a: 1 })).toBe('{\n  "a": 1\n}\n');
  });
});

describe('protocol', () => {
  it('accepts only known messages', () => {
    expect(isFromWebviewMessage({ type: 'ready' })).toBe(true);
    expect(isFromWebviewMessage({ type: 'rename', key: 'k', title: 't' })).toBe(true);
    expect(isFromWebviewMessage({ type: 'rename', key: 'k' })).toBe(false);
    expect(isFromWebviewMessage({ type: 'setFavorite', key: 'k', favorite: 'yes' })).toBe(false);
    expect(isFromWebviewMessage({ type: 'runShell', command: 'rm -rf /' })).toBe(false);
    expect(isFromWebviewMessage(null)).toBe(false);
    expect(sessionKey({ agent: 'pi', id: 'x' })).toBe('pi:x');
  });
});
