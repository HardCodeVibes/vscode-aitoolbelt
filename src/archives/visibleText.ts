// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: shows names from an archive without tricks. The extension and the WebView use it.

/** Control characters, line separators, direction marks, and characters that nobody can see. */
const HIDDEN_CHARS =
  /[\p{Cc}\u{AD}\u{61C}\u{200B}\u{200E}\u{200F}\u{2028}-\u{202E}\u{2060}-\u{2069}\u{3164}\u{FEFF}\u{E0000}-\u{E007F}]/gu;

/**
 * Names come from strangers. A direction mark can make "exe.gpj" look like "jpg.exe", so these
 * characters show as a picture or as their number.
 */
export function visibleText(text: string): string {
  return text.replace(HIDDEN_CHARS, (char) => {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20) {
      return String.fromCharCode(0x2400 + code);
    }
    return code === 0x7f ? '␡' : `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`;
  });
}

/** Like `visibleText`, for a message of the extension. Its lines stay. */
export function visibleLines(text: string): string {
  return text.split(/\r?\n/).map(visibleText).join('\n');
}

/**
 * For a message of VS Code. It would show "[text](command:...)" as a link, and a click on it
 * could run a command.
 */
export function messageText(text: string): string {
  return visibleLines(text).replaceAll('](', '] (');
}

/** For an item of a list of VS Code, for example a Quick Pick. It would show "$(verified)" as an icon. */
export function itemText(text: string): string {
  return visibleText(text).replaceAll('$(', '$ (');
}
