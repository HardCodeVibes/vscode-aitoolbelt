// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the names of the formats. The view uses this file, so it does not load the code of all languages.

export const COPY_FORMATS = [
  'curl',
  'curlPowerShell',
  'powershell',
  'wget',
  'fetch',
  'xhr',
  'nodeHttp',
  'csharp',
  'dart',
  'go',
  'java',
  'kotlin',
  'php',
  'python',
  'ruby',
  'swift',
] as const;
export type CopyFormat = (typeof COPY_FORMATS)[number];

/** The groups of the menu, in their order. */
export const COPY_GROUPS: readonly {
  id: 'shell' | 'javascript' | 'other';
  formats: readonly CopyFormat[];
}[] = [
  { id: 'shell', formats: ['curl', 'curlPowerShell', 'powershell', 'wget'] },
  { id: 'javascript', formats: ['fetch', 'xhr', 'nodeHttp'] },
  {
    id: 'other',
    formats: ['csharp', 'dart', 'go', 'java', 'kotlin', 'php', 'python', 'ruby', 'swift'],
  },
];
