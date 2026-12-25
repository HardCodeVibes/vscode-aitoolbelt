// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
const packageVersion = (
  JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
).version;

/** The version sections, newest first, with their "### ..." headings. */
function sections(): { version: string; headings: string[] }[] {
  const result: { version: string; headings: string[] }[] = [];
  for (const line of changelog.split(/\r?\n/)) {
    const version = /^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/.exec(line)?.[1];
    if (version) {
      result.push({ version, headings: [] });
    } else if (line.startsWith('### ')) {
      result.at(-1)?.headings.push(line);
    }
  }
  return result;
}

function compare(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

describe('CHANGELOG.md', () => {
  it('starts with the version of package.json', () => {
    expect(sections()[0]?.version).toBe(packageVersion);
  });

  it('has every "## " heading in the format "## [x.y.z] - YYYY-MM-DD"', () => {
    const bad = changelog
      .split(/\r?\n/)
      .filter((line) => line.startsWith('## '))
      .filter((line) => !/^## \[\d+\.\d+\.\d+\] - \d{4}-\d{2}-\d{2}$/.test(line));
    expect(bad).toEqual([]);
  });

  it('has the versions newest first, each only once', () => {
    const versions = sections().map((s) => s.version);
    for (let i = 1; i < versions.length; i++) {
      expect(compare(versions[i - 1] ?? '', versions[i] ?? '')).toBeGreaterThan(0);
    }
  });

  // A lost "## [x.y.z]" heading puts two "### Added" into one version.
  it('has each "### " heading only once per version', () => {
    for (const { version, headings } of sections()) {
      expect({ version, headings: [...new Set(headings)] }).toEqual({ version, headings });
    }
  });
});
