// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Path rules of the remote control. Pure. */

const BRIDGE_PATH = /[\\/]\.aitools[\\/]bridge([\\/]|$)/i;

/** The files in .aitools/bridge have the token of the bridge. Some systems ignore the case of names. */
export function isBridgePath(absolutePath: string): boolean {
  return BRIDGE_PATH.test(absolutePath);
}

const escaped = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** The place of the "}" for the "{" at the start, and the parts between them. */
function readBraces(glob: string): { end: number; parts: string[] } | undefined {
  const parts: string[] = [];
  let depth = 0;
  let start = 1;
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
    }
    if (depth === 0 || (depth === 1 && char === ',')) {
      parts.push(glob.slice(start, index));
      start = index + 1;
    }
    if (depth === 0) {
      return { end: index, parts };
    }
  }
  return undefined;
}

function sourceOf(glob: string): string {
  let source = '';
  let index = 0;
  while (index < glob.length) {
    const rest = glob.slice(index);
    const isPartStart = index === 0 || glob[index - 1] === '/';
    const braces = rest.startsWith('{') ? readBraces(rest) : undefined;
    const brackets = /^\[([!^]?)(\]?[^\]]*)\]/.exec(rest);
    if (rest === '/**') {
      // Like VS Code: "dist/**" is also the folder itself.
      source += '(?:/.*)?';
      index += 3;
    } else if (isPartStart && rest.startsWith('**/')) {
      source += '(?:.*/)?';
      index += 3;
    } else if (rest.startsWith('**')) {
      source += '.*';
      index += 2;
    } else if (rest.startsWith('*')) {
      source += '[^/]*';
      index += 1;
    } else if (rest.startsWith('?')) {
      source += '[^/]';
      index += 1;
    } else if (braces) {
      source += `(?:${braces.parts.map(sourceOf).join('|')})`;
      index += braces.end + 1;
    } else if (brackets) {
      const [all, not, chars = ''] = brackets;
      source += `(?!/)[${not ? '^' : ''}${chars.replace(/[\\\][^]/g, '\\$&')}]`;
      index += all.length;
    } else {
      const char = String.fromCodePoint(rest.codePointAt(0) ?? 0);
      source += escaped(char);
      index += char.length;
    }
  }
  return source;
}

/**
 * For the whole path below a folder, with "/" between the parts. Knows **, *, ?, {a,b} and [...], as the
 * settings of VS Code do. undefined: the pattern is not valid.
 */
export function globToRegExp(glob: string, ignoreCase = false): RegExp | undefined {
  try {
    return new RegExp(`^${sourceOf(glob)}$`, ignoreCase ? 'isu' : 'su');
  } catch {
    return undefined;
  }
}
