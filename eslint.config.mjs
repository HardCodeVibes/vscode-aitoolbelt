// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// ExcelJS 4.4.0 brings unzipper 0.10.14. Its extract functions can write files outside of the target
// folder: https://github.com/advisories/GHSA-2756-j7rr-9464 (fixed in unzipper 0.12.5).
// Remove this when ExcelJS uses a fixed version. See the wiki page Development, "Table editor".
const UNSAFE_UNZIPPER =
  'unzipper (part of ExcelJS) has a security hole: GHSA-2756-j7rr-9464. Read files with ' +
  '"workbook.xlsx.load" and unpack ZIP files with fflate. See the wiki page Development.';

export default tseslint.config(
  // .aitools/bridge/ holds files that the VS Code bridge writes at run time (mcp.js, window-*.json).
  {
    ignores: [
      // Sample files of the demo GIFs.
      'scripts/demos/fixtures/',
      'dist/',
      'node_modules/',
      '.wiki/',
      '*.vsix',
      '.aitools/bridge/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['*.mjs'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      curly: 'error',
      eqeqeq: 'error',
      'no-console': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'unzipper', message: UNSAFE_UNZIPPER },
            // "default" and "import *" would give access to "stream" too.
            { name: 'exceljs', importNames: ['stream', 'default'], message: UNSAFE_UNZIPPER },
          ],
          patterns: [{ group: ['unzipper/*', 'exceljs/*'], message: UNSAFE_UNZIPPER }],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^(unzipper|exceljs)\\b/]',
          message: UNSAFE_UNZIPPER,
        },
        {
          selector:
            'CallExpression[callee.name="require"][arguments.0.value=/^(unzipper|exceljs)\\b/]',
          message: UNSAFE_UNZIPPER,
        },
      ],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['src/webview/**/*.{ts,tsx}', 'test/webview/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    files: ['**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
