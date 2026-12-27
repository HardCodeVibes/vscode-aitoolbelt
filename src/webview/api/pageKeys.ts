// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The keys that the page handles itself, with Ctrl or Cmd. VS Code listens on the window of the page: it
 * would also undo a change of the OpenAPI file with Ctrl+Z, or start a key chord with Ctrl+K. All other
 * keys go to VS Code, for example Ctrl+S and Ctrl+Shift+P.
 */
export function pageKey(event: KeyboardEvent): string | undefined {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) {
    return undefined;
  }
  // Other alphabets have no "z" on this key.
  const isLatin = /^[\x20-\x7e]+$/.test(event.key);
  const key = (isLatin ? event.key : event.code.replace('Key', '')).toLowerCase();
  const keys = event.shiftKey ? ['z'] : ['enter', 'z', 'y', 'f', 'k'];
  // Only the search of the code editor needs Ctrl+G.
  const isSearch = key === 'g' && !event.shiftKey && isInCodeEditor(event);
  return isSearch || keys.includes(key) ? key : undefined;
}

export function isInCodeEditor({ target }: Event): boolean {
  return target instanceof Element && target.closest('.code-editor') !== null;
}
