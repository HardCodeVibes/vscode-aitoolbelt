// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Text for the terminal of an agent. Pure and without imports: the page for phones uses it too.

/**
 * Makes the text safe for a bracketed paste. Control characters are removed, so the text can
 * never end the paste early (ESC) or run a command on its own. Tab and new line stay.
 */
export function cleanForPaste(text: string): string {
  return (
    text
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex -- removing control characters is the goal
      .replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, '')
  );
}

/**
 * Agents can run a prompt that starts with "!" as a shell command. Claude Code does this for
 * pasted text too, for example for a Markdown file that starts with an image.
 */
export function startsShellMode(text: string): boolean {
  return cleanForPaste(text).trimStart().startsWith('!');
}
