// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  canShareName,
  kindOfName,
  parseTabAddress,
  stemOf,
  toTabAddress,
} from '../src/openTabs/address';
import {
  MAX_TAB_IDS,
  type TabIds,
  giveTabId,
  readTabIds,
  renameStems,
} from '../src/openTabs/tabIds';

describe('addresses of open tabs', () => {
  it('makes and reads an address', () => {
    expect(toTabAddress('a1b2c3d4', 'shop.ai-board')).toBe('/vscode-tabs/a1b2c3d4/shop.ai-board');
    expect(parseTabAddress('/vscode-tabs/a1b2c3d4/shop.ai-board')).toEqual({
      id: 'a1b2c3d4',
      name: 'shop.ai-board',
    });
  });

  it('writes names in NFC', () => {
    const name = 'Übersicht.ai-board';

    expect(toTabAddress('a1b2c3d4', name.normalize('NFD'))).toBe(
      '/vscode-tabs/a1b2c3d4/' + name.normalize('NFC'),
    );
  });

  it.each([
    '/vscode-tabs/a1b2c3d4',
    '/vscode-tabs/a1b2c3d4/',
    '/vscode-tabs/a1b2c3d4/x/shop.ai-board',
    '/vscode-tabs/a1b2c3d4/..',
    '/vscode-tabs/a1b2c3d4/../shop.ai-board',
    '/vscode-tabs/A1B2C3D4/shop.ai-board',
    '/workspace/shop.ai-board',
  ])('refuses %s', (path) => {
    expect(parseTabAddress(path)).toBeUndefined();
  });

  it.each([
    ['a.AI-BOARD', 'board'],
    ['a.yaml', 'api'],
    ['a.yml', 'api'],
    ['a.json', 'api'],
    ['a.http-workflows', 'workflows'],
    ['a.txt', undefined],
  ])('knows the kind of %s', (name, kind) => {
    expect(kindOfName(name)).toBe(kind);
  });

  it('gives an API file and its workflows one stem', () => {
    expect(stemOf('file:///x/openapi.prod.yaml')).toBe(
      stemOf('file:///x/openapi.prod.http-workflows'),
    );
  });

  it('shares only names that work in an address', () => {
    expect(canShareName('My Shop (v2).yaml')).toBe(true);
    expect(canShareName('a\\b.yaml')).toBe(false);
    expect(canShareName('a:b.yaml')).toBe(false);
    expect(canShareName('.ai-board')).toBe(false);
    expect(canShareName('.shop.ai-board')).toBe(true);
    expect(canShareName('a\u{202e}b.yaml')).toBe(false);
  });
});

describe('ids of open tabs', () => {
  const none = new Set<string>();

  /** Ids 00000000, 00000001, ... for the stems /x/0, /x/1, ... given at the times 0, 1, ... */
  function fill(count: number, used: ReadonlySet<string> = none): TabIds {
    let ids: TabIds = {};
    for (let i = 0; i < count; i++) {
      const id = i.toString(16).padStart(8, '0');
      ids = giveTabId(ids, `/x/${String(i)}`, used, i, () => id).ids;
    }
    return ids;
  }

  it('keeps the id of a known stem', () => {
    const first = giveTabId({}, '/x/shop', none, 1, () => 'a1b2c3d4');
    const second = giveTabId(first.ids, '/x/shop', none, 2, () => 'ffffffff');

    expect(second.id).toBe('a1b2c3d4');
    expect(second.ids).toEqual({ a1b2c3d4: { stem: '/x/shop', at: 2 } });
  });

  it('makes new ids of 8 hex characters', () => {
    const { id } = giveTabId({}, '/x/shop', none, 1);

    expect(id).toMatch(/^[0-9a-f]{8}$/);
  });

  it('drops the oldest over the limit', () => {
    const ids = fill(MAX_TAB_IDS + 1);

    expect(Object.keys(ids)).toHaveLength(MAX_TAB_IDS);
    expect(ids['00000000']).toBeUndefined();
    expect(ids['00000001']).toBeDefined();
  });

  it('never drops an id that is in use', () => {
    const ids = fill(MAX_TAB_IDS + 1, new Set(['00000000']));

    expect(Object.keys(ids)).toHaveLength(MAX_TAB_IDS);
    expect(ids['00000000']).toBeDefined();
    expect(ids['00000001']).toBeUndefined();
  });

  it('moves a renamed file, or all files of a renamed folder', () => {
    // shop.yaml beside a folder shop/ is normal.
    const ids: TabIds = {
      '00000001': { stem: '/x/shop', at: 1 },
      '00000002': { stem: '/x/shop/api', at: 2 },
      '00000003': { stem: '/x/shop2', at: 3 },
    };

    expect(renameStems(ids, '/x/shop', '/y/store', false)).toEqual({
      ...ids,
      '00000001': { stem: '/y/store', at: 1 },
    });
    expect(renameStems(ids, '/x/shop', '/y/store', true)).toEqual({
      ...ids,
      '00000002': { stem: '/y/store/api', at: 2 },
    });
  });

  it.each([null, undefined, 'text', []])('reads no ids from %j', (value) => {
    expect(readTabIds(value)).toEqual({});
  });

  it('leaves out wrong entries', () => {
    const good = { stem: '/x/shop', at: 1 };

    expect(
      readTabIds({
        a1b2c3d4: good,
        '00000001': null,
        '00000002': { stem: 2, at: 1 },
        '00000003': { stem: '/x/a' },
        'not-an-id': good,
      }),
    ).toEqual({ a1b2c3d4: good });
  });
});
