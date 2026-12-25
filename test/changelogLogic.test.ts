// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  compareVersions,
  decideChangelogOnStart,
  parseChangelog,
  selectSections,
} from '../src/changelog/changelog';

const SAMPLE = `# Changelog

Intro text.

## [0.5.0] - 2026-12-20

### Added

- New thing.

## [0.4.2] - 2026-12-19

### Fixed

- A fix.

## [0.4.1] - 2026-12-19

- Small fix.

## [0.1.0] - 2026-12-18

- First.
`;

describe('parseChangelog', () => {
  it('reads version, date and body, newest first', () => {
    const sections = parseChangelog(SAMPLE);
    expect(sections.map((s) => s.version)).toEqual(['0.5.0', '0.4.2', '0.4.1', '0.1.0']);
    expect(sections[0]).toEqual({
      version: '0.5.0',
      date: '2026-12-20',
      body: '### Added\n\n- New thing.',
    });
    expect(sections[3]?.body).toBe('- First.');
  });

  it('reads Windows line ends and ignores text before the first version', () => {
    const sections = parseChangelog(SAMPLE.replace(/\n/g, '\r\n'));
    expect(sections[1]?.body).toBe('### Fixed\n\n- A fix.');
  });

  it('returns nothing for an empty text', () => {
    expect(parseChangelog('')).toEqual([]);
  });

  it('reads the CHANGELOG.md of this project', () => {
    const text = readFileSync(join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
    const sections = parseChangelog(text);
    expect(sections.length).toBeGreaterThan(0);
    expect(sections.every((s) => s.body.length > 0)).toBe(true);
  });
});

describe('compareVersions', () => {
  it.each([
    ['1.0.0', '1.0.0', 0],
    ['0.10.0', '0.9.9', 1],
    ['0.4.2', '0.5.0', -1],
    ['1.0.0-beta.1', '1.0.0', -1],
    ['1.0.0', '1.0.0-beta.1', 1],
  ])('%s vs %s', (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b) ?? Number.NaN)).toBe(sign);
  });

  it('returns undefined for a broken version', () => {
    expect(compareVersions('abc', '1.0.0')).toBeUndefined();
  });
});

describe('selectSections', () => {
  const sections = parseChangelog(SAMPLE);
  it('selects the versions after "since" up to "until"', () => {
    expect(selectSections(sections, '0.4.1', '0.5.0').map((s) => s.version)).toEqual([
      '0.5.0',
      '0.4.2',
    ]);
  });
  it('selects all up to "until" without "since"', () => {
    expect(selectSections(sections, undefined, '0.4.2').map((s) => s.version)).toEqual([
      '0.4.2',
      '0.4.1',
      '0.1.0',
    ]);
  });
});

describe('decideChangelogOnStart', () => {
  it('shows after an update', () => {
    expect(decideChangelogOnStart('0.4.2', '0.5.0', true)).toEqual({ show: true, since: '0.4.2' });
  });
  it.each([
    ['new install', undefined, '0.5.0', true],
    ['same version (reload)', '0.5.0', '0.5.0', true],
    ['downgrade', '0.6.0', '0.5.0', true],
    ['setting off', '0.4.2', '0.5.0', false],
    ['broken stored value', 'xyz', '0.5.0', true],
  ])('does not show: %s', (_name, last, current, enabled) => {
    expect(decideChangelogOnStart(last, current, enabled).show).toBe(false);
  });
});
