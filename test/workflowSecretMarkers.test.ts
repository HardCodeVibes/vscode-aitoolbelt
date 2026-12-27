// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { secretMarkers } from '../src/workflows/secretMarkers';
import type { WorkflowField } from '../src/workflows/types';

const FIELDS: WorkflowField[] = [
  { name: 'password', type: 'secret' },
  { name: 'HOME', type: 'env' },
  { name: '__proto__', type: 'secret' },
  { name: 'user', type: 'text' },
  { name: 'note', type: 'multiline' },
  { name: 'data', type: 'file' },
];

describe('the markers of secrets', () => {
  it('has one for each field of the types secret and env', () => {
    const markers = secretMarkers(FIELDS);
    expect(Object.keys(markers)).toEqual(['password', 'HOME', '__proto__']);
    for (const marker of Object.values(markers)) {
      expect(marker).toMatch(/^[a-z0-9]{32,}$/i);
    }
    expect(new Set(Object.values(markers)).size).toBe(3);
  });

  it('knows no other names', () => {
    expect(secretMarkers([])['constructor']).toBeUndefined();
    expect(Object.keys(JSON.parse(JSON.stringify(secretMarkers(FIELDS))) as object)).toContain(
      '__proto__',
    );
  });

  it('is new each time', () => {
    expect(secretMarkers(FIELDS)['password']).not.toBe(secretMarkers(FIELDS)['password']);
  });
});
