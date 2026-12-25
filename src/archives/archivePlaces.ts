// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Which archive and entry does an address of our scheme mean, and may we read this archive?

import { posix } from 'node:path';

import * as vscode from 'vscode';

import { ARCHIVE_SCHEME, archiveId, archiveUriOf, entryAddress, entryOf } from './archiveUri';

/** An archive in an archive in an archive, and so on. */
const MAX_DEPTH = 4;

export interface Place {
  archive: vscode.Uri;
  entry: string;
}

/** The address of a file in an archive, or undefined when VS Code cannot use its name. */
export function entryUri(archive: vscode.Uri, entry: string): vscode.Uri | undefined {
  const address = entryAddress(entry);
  return address === undefined
    ? undefined
    : vscode.Uri.from({
        ...{ scheme: ARCHIVE_SCHEME, authority: archiveId(archive.toString()) },
        ...address,
      });
}

/** Undefined when the address is not one of ours. */
export function placeOf(uri: vscode.Uri): Place | undefined {
  const archive = uri.scheme === ARCHIVE_SCHEME ? archiveUriOf(uri.authority) : undefined;
  const entry = entryOf(uri);
  if (archive === undefined || entry === undefined) {
    return undefined;
  }
  try {
    return { archive: vscode.Uri.parse(archive, true), entry };
  } catch {
    return undefined;
  }
}

/** Windows sends login data to a server when it opens a file there, so look at each address first. */
function isReadableFile(uri: vscode.Uri, platform: NodeJS.Platform): boolean {
  if (uri.authority === '') {
    // Only drives: "/\\server/share" and "/??/UNC/server/share" are also names of servers.
    return platform !== 'win32' || /^\/[a-z]:\//i.test(uri.path);
  }
  const isClean = posix.normalize(uri.path) === uri.path && !uri.path.includes('\\');
  return isClean && vscode.workspace.getWorkspaceFolder(uri) !== undefined;
}

/**
 * Any extension can make up an address, so nothing may touch the archive before this check. isOpen:
 * the user has opened this archive.
 */
export function canReadArchive(
  archive: vscode.Uri,
  isOpen: (archive: vscode.Uri) => boolean,
  platform = process.platform,
  depth = 0,
): boolean {
  if (isOpen(archive)) {
    return true;
  }
  if (archive.scheme !== ARCHIVE_SCHEME) {
    return archive.scheme === 'file' && isReadableFile(archive, platform);
  }
  const outer = depth < MAX_DEPTH ? placeOf(archive) : undefined;
  return (
    outer !== undefined &&
    outer.entry !== '' &&
    canReadArchive(outer.archive, isOpen, platform, depth + 1)
  );
}
