// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  APPROVALS_KEY,
  isApproved,
  readApprovals,
  withApproval,
  type Approvals,
} from '../src/apps/approval';

const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);

describe('approval', () => {
  it('uses the documented key', () => {
    expect(APPROVALS_KEY).toBe('aitoolbelt.apps.approved');
  });

  it('approval is for one hash only', () => {
    const approvals = withApproval({}, 'file:///a', H1, 1);
    expect(isApproved(approvals, 'file:///a', H1)).toBe(true);
    expect(isApproved(approvals, 'file:///a', H2)).toBe(false);
    expect(isApproved(approvals, 'file:///other', H1)).toBe(false);
  });

  it('does not change its input', () => {
    const input: Approvals = { 'file:///a': { hash: H1, at: 1 } };
    const copy = JSON.stringify(input);
    withApproval(input, 'file:///b', H2, 2);
    expect(JSON.stringify(input)).toBe(copy);
  });

  it('replaces the approval of the same app and does not count it twice', () => {
    let approvals: Approvals = {};
    approvals = withApproval(approvals, 'file:///a', H1, 1);
    approvals = withApproval(approvals, 'file:///a', H2, 2);
    expect(Object.keys(approvals)).toEqual(['file:///a']);
    expect(approvals['file:///a']).toEqual({ hash: H2, at: 2 });
  });

  it('keeps 500, drops the oldest', () => {
    let approvals: Approvals = {};
    for (let i = 0; i < 500; i++) {
      approvals = withApproval(approvals, 'file:///app' + String(i), H1, i + 10);
    }
    expect(Object.keys(approvals)).toHaveLength(500);
    approvals = withApproval(approvals, 'file:///new', H1, 1000);
    expect(Object.keys(approvals)).toHaveLength(500);
    expect(approvals['file:///app0']).toBeUndefined();
    expect(approvals['file:///app1']).toBeDefined();
    expect(approvals['file:///new']).toBeDefined();
  });

  it('replacing at the limit drops nobody', () => {
    let approvals: Approvals = {};
    for (let i = 0; i < 500; i++) {
      approvals = withApproval(approvals, 'file:///app' + String(i), H1, i + 10);
    }
    approvals = withApproval(approvals, 'file:///app0', H2, 2000);
    expect(Object.keys(approvals)).toHaveLength(500);
    expect(approvals['file:///app0']).toEqual({ hash: H2, at: 2000 });
  });
});

describe('readApprovals', () => {
  it('returns an empty object for anything that is not a plain object', () => {
    for (const value of [undefined, null, 5, 'x', true, [], [{ hash: H1, at: 1 }]]) {
      expect(readApprovals(value)).toEqual({});
    }
  });

  it('keeps valid entries and drops broken ones', () => {
    const value = {
      ok: { hash: H1, at: 1 },
      shortHash: { hash: 'abc', at: 1 },
      upper: { hash: 'A'.repeat(64), at: 1 },
      nonHex: { hash: 'g'.repeat(64), at: 1 },
      noTime: { hash: H1 },
      nan: { hash: H1, at: Number.NaN },
      inf: { hash: H1, at: Number.POSITIVE_INFINITY },
      str: { hash: H1, at: '1' },
      nul: null,
      num: 3,
    };
    expect(readApprovals(value)).toEqual({ ok: { hash: H1, at: 1 } });
  });

  it('ignores a __proto__ key', () => {
    const value: unknown = JSON.parse('{"__proto__":{"hash":"' + H1 + '","at":1}}');
    const result = readApprovals(value);
    expect(Object.keys(result)).toEqual([]);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });

  it('drops extra keys of an entry', () => {
    expect(readApprovals({ a: { hash: H1, at: 1, extra: true } })).toEqual({
      a: { hash: H1, at: 1 },
    });
  });
});
