// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MAX_RELOADS,
  RELOAD_DEBOUNCE_MS,
  RELOAD_WINDOW_MS,
  ReloadLimiter,
  reloadAction,
} from '../src/apps/hotReload';
import { isFromAppMessage, isToAppMessage } from '../src/apps/protocol';
import { purgeRequireCache } from '../src/apps/requireCache';

describe('hot reload limits', () => {
  it('has the values of the spec', () => {
    expect(RELOAD_DEBOUNCE_MS).toBe(300);
    expect(MAX_RELOADS).toBe(5);
    expect(RELOAD_WINDOW_MS).toBe(10_000);
  });
});

describe('reloadAction', () => {
  const base = {
    agentWritable: false,
    review: false,
    hotReload: true,
    changedPaths: ['view.tsx'],
  };

  it.each([
    ['review panel', { review: true }, 'ignore'],
    ['review panel of an agent app', { review: true, agentWritable: true }, 'ignore'],
    ['setting off', { hotReload: false }, 'ignore'],
    ['setting off for an agent app', { hotReload: false, agentWritable: true }, 'ignore'],
    ['nothing changed', { changedPaths: [] }, 'ignore'],
    ['only node_modules changed', { changedPaths: ['node_modules/a/index.js'] }, 'ignore'],
    [
      'only node_modules changed (Windows and nested)',
      { changedPaths: ['node_modules\\a\\index.js', 'lib/node_modules/b.js'] },
      'ignore',
    ],
    [
      'only node_modules changed in an agent app',
      { changedPaths: ['node_modules/a.js'], agentWritable: true },
      'ignore',
    ],
    ['agent app changed', { agentWritable: true }, 'askReview'],
    ['own app changed', {}, 'reload'],
    [
      'own app, node_modules and view.tsx',
      { changedPaths: ['node_modules/a.js', 'view.tsx'] },
      'reload',
    ],
    ['own .ai-app file', { changedPaths: ['my app.ai-app'] }, 'reload'],
  ] as const)('%s -> %s', (_name, change, expected) => {
    expect(reloadAction({ ...base, ...change })).toBe(expected);
  });

  it('does not treat a file named like node_modules as a folder', () => {
    expect(reloadAction({ ...base, changedPaths: ['node_modules.ts'] })).toBe('reload');
  });
});

describe('ReloadLimiter', () => {
  it('allows 5 in 10 s, pauses on the 6th, resume clears', () => {
    const limiter = new ReloadLimiter(MAX_RELOADS, RELOAD_WINDOW_MS);
    for (let i = 0; i < 5; i++) {
      expect(limiter.tryReload(1_000 + i * 100)).toBe(true);
    }
    expect(limiter.paused).toBe(false);
    expect(limiter.tryReload(2_000)).toBe(false);
    expect(limiter.paused).toBe(true);
    // Paused stays paused, also after the window.
    expect(limiter.tryReload(60_000)).toBe(false);
    limiter.resume();
    expect(limiter.paused).toBe(false);
    for (let i = 0; i < 5; i++) {
      expect(limiter.tryReload(60_000 + i)).toBe(true);
    }
    expect(limiter.tryReload(60_010)).toBe(false);
  });

  it('forgets reloads that are older than the window', () => {
    const limiter = new ReloadLimiter(5, 10_000);
    for (let i = 0; i < 5; i++) {
      expect(limiter.tryReload(i * 1_000)).toBe(true);
    }
    // 10.5 s after the first reload: the first one is out of the window.
    expect(limiter.tryReload(10_500)).toBe(true);
    expect(limiter.paused).toBe(false);
  });
});

describe('purgeRequireCache', () => {
  it('removes only entries below the roots', () => {
    const cache: Record<string, unknown> = {
      '/apps/a/node_modules/x/index.js': {},
      '/apps/a/node_modules/y/lib/y.js': {},
      '/apps/a/node_modules_old/z.js': {},
      '/apps/a/view.js': {},
      '/ext/dist/extension.js': {},
      '/apps/b/node_modules/x/index.js': {},
    };
    const removed = purgeRequireCache(cache, ['/apps/a/node_modules'], path.posix);
    expect(removed).toBe(2);
    expect(Object.keys(cache).sort()).toEqual([
      '/apps/a/node_modules_old/z.js',
      '/apps/a/view.js',
      '/apps/b/node_modules/x/index.js',
      '/ext/dist/extension.js',
    ]);
  });

  it('removes only entries below the roots (win32 too)', () => {
    const cache: Record<string, unknown> = {
      'C:\\Users\\Ana Maria\\.aitools\\apps\\my app\\node_modules\\x\\index.js': {},
      'c:\\users\\ana maria\\.aitools\\apps\\my app\\node_modules\\y.js': {},
      'C:\\Users\\Ana Maria\\.aitools\\apps\\other\\node_modules\\x.js': {},
      'C:\\Program Files\\VS Code\\ext.js': {},
    };
    const removed = purgeRequireCache(
      cache,
      ['C:\\Users\\Ana Maria\\.aitools\\apps\\my app\\node_modules'],
      path.win32,
    );
    expect(removed).toBe(2);
    expect(Object.keys(cache).sort()).toEqual([
      'C:\\Program Files\\VS Code\\ext.js',
      'C:\\Users\\Ana Maria\\.aitools\\apps\\other\\node_modules\\x.js',
    ]);
  });

  it('removes nothing without roots', () => {
    const cache: Record<string, unknown> = { '/a/node_modules/x.js': {} };
    expect(purgeRequireCache(cache, [], path.posix)).toBe(0);
    expect(Object.keys(cache)).toEqual(['/a/node_modules/x.js']);
  });
});

describe('app protocol: hot reload messages', () => {
  it('isToAppMessage accepts reload, changed and paused', () => {
    expect(isToAppMessage({ type: 'reload', js: 'a.js' })).toBe(true);
    expect(isToAppMessage({ type: 'reload', js: 'a.js', css: 'a.css' })).toBe(true);
    expect(isToAppMessage({ type: 'changed' })).toBe(true);
    expect(isToAppMessage({ type: 'paused' })).toBe(true);
  });

  it('isToAppMessage refuses broken reload messages', () => {
    expect(isToAppMessage({ type: 'reload' })).toBe(false);
    expect(isToAppMessage({ type: 'reload', js: 5 })).toBe(false);
    expect(isToAppMessage({ type: 'reload', js: 'a.js', css: 5 })).toBe(false);
    expect(isToAppMessage({ type: 'reviewAndReload' })).toBe(false);
  });

  it('isFromAppMessage accepts reviewAndReload and resumeReload', () => {
    expect(isFromAppMessage({ type: 'reviewAndReload' })).toBe(true);
    expect(isFromAppMessage({ type: 'resumeReload' })).toBe(true);
    expect(isFromAppMessage({ type: 'reload', js: 'a.js' })).toBe(false);
    expect(isFromAppMessage({ type: 'changed' })).toBe(false);
    expect(isFromAppMessage({ type: 'paused' })).toBe(false);
  });
});
