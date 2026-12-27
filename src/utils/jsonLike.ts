// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * "value" as the JSON of a file that had the text "before": indent, line ends and the blank space at
 * the start and the end stay. An empty "before" gives a new file. Pure: no vscode import.
 */
export function jsonLike(value: unknown, before: string): string {
  const isNew = before.trim() === '';
  const start = isNew ? '' : before.slice(0, before.length - before.trimStart().length);
  const indent = isNew ? '  ' : (/^[ \t]+/m.exec(before.trimStart())?.[0] ?? '');
  const end = isNew ? '\n' : before.slice(before.trimEnd().length);
  // JSON.stringify cuts an indent above 10 characters.
  const json = start + JSON.stringify(value, null, indent) + end;
  // JSON.stringify escapes line breaks inside of texts: all others are line ends of the file.
  return before.includes('\r\n') ? json.replace(/\r?\n/g, '\r\n') : json;
}
