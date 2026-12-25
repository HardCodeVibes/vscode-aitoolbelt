// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Names and links in an archive come from strangers. When in doubt, these checks refuse a name.

export type NameProblem = 'outside' | 'invalidName' | 'sameName';

const WINDOWS_DRIVE_ROOT = /^[a-z]:(\/|$)/i;
const WINDOWS_BAD_CHARS = /[<>:"|?*\\\p{Cc}]/u;
// Device names are reserved with every ending, for example "NUL.txt".
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(\.|$)/i;
const ONLY_DOTS_AND_SPACES = /^[. ]+$/;

/**
 * './a/' -> 'a', '.' -> ''. A "/" at the start and ".." parts stay, so that entryNameProblem
 * can still refuse them.
 */
export function normalizeEntryPath(raw: string): string {
  const root = raw.startsWith('/') ? '/' : '';
  const parts = raw.split('/').filter((part) => part !== '' && part !== '.');
  return root + parts.join('/');
}

function isBadWindowsPart(part: string): boolean {
  // Windows removes a dot or a space at the end of a name.
  return (
    WINDOWS_BAD_CHARS.test(part) ||
    WINDOWS_DEVICE.test(part) ||
    part.endsWith('.') ||
    part.endsWith(' ')
  );
}

/** Why a normalized entry path must not become a file. Returns undefined for a safe path. */
export function entryNameProblem(path: string, platform: NodeJS.Platform): NameProblem | undefined {
  const parts = path.split('/');
  const windows = platform === 'win32';
  if (path.startsWith('/') || parts.includes('..') || (windows && WINDOWS_DRIVE_ROOT.test(path))) {
    return 'outside';
  }
  const invalid = parts.some(
    (part) =>
      part === '' || part === '.' || part.includes('\0') || (windows && isBadWindowsPart(part)),
  );
  return invalid ? 'invalidName' : undefined;
}

/**
 * True when the target of a link stays inside the archive root. It reads only the two texts, so
 * ".." is only allowed at the start of the target: after a name it could step out of another
 * link. The caller must make sure that no parent folder of the link is a link.
 */
export function linkIsInside(linkPath: string, target: string): boolean {
  const link = normalizeEntryPath(linkPath);
  // Backslashes and drive letters are refused on every platform.
  if (
    entryNameProblem(link, 'linux') !== undefined ||
    target === '' ||
    target.startsWith('/') ||
    /^[a-z]:/i.test(target) ||
    target.includes('\\') ||
    target.includes('\0')
  ) {
    return false;
  }
  let depth = link.split('/').length - 1;
  let named = false;
  for (const part of target.split('/')) {
    if (part === '' || part === '.') {
      continue;
    }
    if (part === '..') {
      depth -= 1;
      if (named || depth < 0) {
        return false;
      }
    } else if (ONLY_DOTS_AND_SPACES.test(part)) {
      return false;
    } else {
      named = true;
    }
  }
  return true;
}

/** Two names with the same result can be the same file on win32 or darwin. */
export function foldName(path: string, platform: NodeJS.Platform): string {
  // macOS also ignores how Unicode letters are built.
  const text = platform === 'darwin' ? path.normalize('NFC') : path;
  return text.toUpperCase().toLowerCase();
}
