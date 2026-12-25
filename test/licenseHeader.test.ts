// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/** Every own source file must start with this header (see CLAUDE.md). */
export const LICENSE_HEADER = `// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT
`;

/** The same header for shell scripts. It comes after the shebang line. */
export const SHELL_LICENSE_HEADER = LICENSE_HEADER.replaceAll('// ', '# ');

const ROOT = join(__dirname, '..');
const SOURCE_FOLDERS = ['src', 'test', 'scripts'];
const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.sh'];

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

function sourceFiles(): string[] {
  const rootFiles = readdirSync(ROOT)
    .map((name) => join(ROOT, name))
    .filter((path) => statSync(path).isFile());
  return [...rootFiles, ...SOURCE_FOLDERS.flatMap((folder) => listFiles(join(ROOT, folder)))]
    .filter((path) => EXTENSIONS.some((ext) => path.endsWith(ext)))
    .map((path) => relative(ROOT, path));
}

describe('license header', () => {
  it.each(sourceFiles())('%s starts with the license header', (file) => {
    const content = readFileSync(join(ROOT, file), 'utf8');
    if (file.endsWith('.sh')) {
      const afterShebang = content.startsWith('#!')
        ? content.slice(content.indexOf('\n') + 1)
        : content;
      expect(afterShebang.startsWith(SHELL_LICENSE_HEADER)).toBe(true);
    } else {
      expect(content.startsWith(LICENSE_HEADER)).toBe(true);
    }
  });
});
