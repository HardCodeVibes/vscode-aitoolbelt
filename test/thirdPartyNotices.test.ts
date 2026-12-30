// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { bundledPackages, packageFolder, thirdPartyNotices } from '../scripts/build/notices';

const NO_EXTRA = { missing: {}, additional: {} };

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'notices-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function addPackage(name: string, version: string, files: Record<string, string>): string {
  const folder = `node_modules/${name}`;
  mkdirSync(path.join(root, folder), { recursive: true });
  const all = { 'package.json': JSON.stringify({ name, version, license: 'MIT' }), ...files };
  for (const [file, text] of Object.entries(all)) {
    writeFileSync(path.join(root, folder, file), text);
  }
  return folder;
}

describe('packageFolder', () => {
  it.each([
    ['node_modules/react/index.js', 'node_modules/react'],
    ['node_modules/@lit/react/a/b.js', 'node_modules/@lit/react'],
    ['node_modules/glob/node_modules/minimatch/m.js', 'node_modules/glob/node_modules/minimatch'],
    ['node_modules\\react\\index.js', 'node_modules/react'],
    ['src/extension.ts', undefined],
  ])('%s', (input, folder) => {
    expect(packageFolder(input)).toBe(folder);
  });
});

describe('bundledPackages', () => {
  it('names each package of all bundles once', () => {
    const bundle = (...inputs: string[]) => ({
      outputs: { 'dist/a.js': { inputs: Object.fromEntries(inputs.map((name) => [name, {}])) } },
    });
    expect(
      bundledPackages([
        bundle('src/a.ts', 'node_modules/react/index.js', 'node_modules/react/b.js'),
        bundle('node_modules/react/index.js', 'node_modules/zod/index.js'),
      ]),
    ).toEqual(['node_modules/react', 'node_modules/zod']);
  });
});

describe('thirdPartyNotices', () => {
  it('has all license and notice files of a package, but no other files', () => {
    const folder = addPackage('a', '1.0.0', {
      'license.md': 'The license',
      THIRD_PARTY_NOTICES: 'The parts of others',
      'NOTICE.txt': 'The notice',
      'README.md': 'The readme',
    });
    const text = thirdPartyNotices(root, [folder], NO_EXTRA);
    expect(text).toContain('a 1.0.0 (MIT)');
    expect(text).toContain('The license');
    expect(text).toContain('The parts of others');
    expect(text).toContain('The notice');
    expect(text).not.toContain('The readme');
  });

  it('writes the same text once, also with other line ends, and sorts by name', () => {
    const folders = [
      addPackage('c', '1.0.0', { LICENSE: 'Other' }),
      addPackage('b', '2.0.0', { LICENSE: 'Same\r\ntext\r\n' }),
      addPackage('a', '1.0.0', { LICENSE: 'Same\ntext' }),
    ];
    const text = thirdPartyNotices(root, folders, NO_EXTRA);
    expect(text).toContain('a 1.0.0 (MIT)\nb 2.0.0 (MIT)\n');
    expect(text.split('Same\ntext')).toHaveLength(2);
    expect(text.indexOf('a 1.0.0')).toBeLessThan(text.indexOf('c 1.0.0'));
  });

  it('stops when a package has no license text', () => {
    const folder = addPackage('a', '1.0.1', {});
    writeFileSync(path.join(root, 'a.txt'), 'From the author');
    const run = (key: string) => () =>
      thirdPartyNotices(root, [folder], { missing: { [key]: 'a.txt' }, additional: {} });
    // The text of another version does not count.
    expect(run('a@1.0.0')).toThrow('a@1.0.1 has no license file');
    expect(run('a@1.0.1')()).toContain('From the author');
  });

  it('adds a text to the files of a package', () => {
    const folder = addPackage('a', '1.0.0', { LICENSE: 'Short' });
    writeFileSync(path.join(root, 'full.txt'), 'Full');
    const extra = { missing: {}, additional: { a: 'full.txt' } };
    expect(thirdPartyNotices(root, [folder], extra)).toContain('Short\n\nFull');
  });
});

describe('third-party notices in the package', () => {
  const read = (name: string): string => readFileSync(path.join(__dirname, '..', name), 'utf8');

  it('are built and allowed in the .vsix file', () => {
    expect(read('esbuild.mjs')).toContain("'dist/THIRD-PARTY-NOTICES.txt'");
    expect(read('.vscodeignore').split('\n')).toContain('!dist/THIRD-PARTY-NOTICES.txt');
  });

  it('have the full Apache license, because Pragmatic drag and drop has only a short notice', () => {
    expect(read('esbuild.mjs')).toContain("'licenses/Apache-2.0.txt'");
    const full = read('licenses/Apache-2.0.txt');
    expect(full).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
    expect(full).toContain('9. Accepting Warranty or Additional Liability.');
  });
});
