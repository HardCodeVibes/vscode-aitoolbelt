// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The files of this window for the phone. The number of the folder, the path and the query come from the
// network, so each call checks again where a file really is.

import { realpath } from 'node:fs/promises';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { entryNameProblem } from '../archives/safePaths';
import { besideTerminal } from '../bridge/openFile';
import { isInsideFolder } from '../bridge/tools';
import { isOnDisk } from '../utils/folders';
import { globToRegExp, isBridgePath } from './paths';
import { openFiles, waitForFile } from './tabs';
import { type FolderView, type FoundFile, MAX_FOUND, type Result } from './types';

const MAX_QUERY_LENGTH = 200;
/** The check of a path takes much longer for long ones. */
const MAX_PATH_LENGTH = 4096;
/** VS Code cannot search all characters exactly, so it can find more than we show. */
const MAX_CANDIDATES = 10_000;

const NOT_FOUND = { ok: false, error: 'not-found' } as const;

interface Place {
  uri: vscode.Uri;
  /** Without links. */
  realPath: string;
}

/** The patterns that are on. Entries with "when" are not followed. */
function patternsOf(section: 'files' | 'search', scope?: vscode.Uri): string[] {
  const patterns = vscode.workspace
    .getConfiguration(section, scope)
    .get<Record<string, unknown>>('exclude', {});
  return Object.keys(patterns).filter((pattern) => patterns[pattern] === true);
}

/** Checks paths of one folder. It reads the settings only once. */
class FolderCheck {
  private readonly excluded: RegExp[];

  constructor(private readonly folder: vscode.Uri) {
    // There, two spellings of a name are the same file.
    const ignoreCase = ['win32', 'darwin'].includes(process.platform);
    this.excluded = patternsOf('files', folder).flatMap(
      (pattern) => globToRegExp(pattern, ignoreCase) ?? [],
    );
  }

  /** Also true for files in a folder that is left out. */
  isExcluded(parts: readonly string[]): boolean {
    return parts.some((_part, index) => {
      const above = parts.slice(0, index + 1).join('/');
      return this.excluded.some((pattern) => pattern.test(above));
    });
  }

  /** undefined: missing, left out, or not really in this folder. */
  async find(parts: readonly string[]): Promise<Place | undefined> {
    if (!isOnDisk(this.folder) || this.isExcluded(parts)) {
      return undefined;
    }
    const uri = vscode.Uri.joinPath(this.folder, ...parts);
    try {
      const [root, target] = await Promise.all([
        realpath(this.folder.fsPath),
        realpath(uri.fsPath),
      ]);
      return isInsideFolder(root, target) && !isBridgePath(target)
        ? { uri, realPath: target }
        : undefined;
    } catch {
      return undefined;
    }
  }
}

function checkOf(folder: number): FolderCheck | undefined {
  const found = vscode.workspace.workspaceFolders?.[folder];
  return found && new FolderCheck(found.uri);
}

/** [] is the folder itself. undefined: not a safe path. */
function partsOf(relativePath: string): string[] | undefined {
  if (relativePath === '') {
    return [];
  }
  return relativePath.length <= MAX_PATH_LENGTH &&
    entryNameProblem(relativePath, process.platform) === undefined
    ? relativePath.split('/')
    : undefined;
}

function compareNames(name: string, other: string): number {
  return name.localeCompare(other, undefined, { numeric: true, sensitivity: 'base' });
}

export async function listFolder(
  folder: number,
  relativePath: string,
): Promise<Result<FolderView>> {
  const parts = partsOf(relativePath);
  const check = checkOf(folder);
  const place = parts && (await check?.find(parts));
  if (!parts || !check || !place) {
    return NOT_FOUND;
  }
  let found: [string, vscode.FileType][];
  try {
    found = await vscode.workspace.fs.readDirectory(place.uri);
  } catch {
    return NOT_FOUND; // A file, or no rights.
  }
  const visible = await Promise.all(
    found.map(async ([name, type]) => {
      if ((type & (vscode.FileType.File | vscode.FileType.Directory)) === 0) {
        return false;
      }
      return (type & vscode.FileType.SymbolicLink) === 0
        ? !check.isExcluded([...parts, name]) && !isBridgePath(path.join(place.realPath, name))
        : (await check.find([...parts, name])) !== undefined;
    }),
  );
  const open = openFiles();
  const entries = found
    .filter((_entry, index) => visible[index])
    .map(([name, type]) => ({
      name,
      isFolder: (type & vscode.FileType.Directory) !== 0,
      isOpen: open.has(vscode.Uri.joinPath(place.uri, name).toString()),
    }))
    .sort(
      (entry, other) =>
        Number(other.isFolder) - Number(entry.isFolder) || compareNames(entry.name, other.name),
    );
  return { ok: true, value: { entries } };
}

/**
 * A pattern for all names with this text. The search of VS Code looks at the letter case on some
 * systems, and it reads other characters than ASCII as several ones. So those become "*".
 */
function toPattern(query: string): { pattern: string; isExact: boolean } {
  const pieces = ['*'];
  let isExact = true;
  for (const char of query) {
    if (/[a-z]/i.test(char)) {
      pieces.push(`[${char.toLowerCase()}${char.toUpperCase()}]`);
    } else if (/[*?[\]{}]/.test(char)) {
      pieces.push(`[${char}]`);
    } else if (/[ -~]/.test(char) && char !== '\\') {
      pieces.push(char);
    } else {
      isExact = false;
      pieces.push('*');
    }
  }
  pieces.push('*');
  const pattern = pieces.filter((piece, index) => piece !== '*' || pieces[index - 1] !== '*');
  return { pattern: `**/${pattern.join('')}`, isExact };
}

/** macOS can store "ü" as two characters. */
const comparable = (text: string): string => text.normalize('NFC').toLowerCase();

/** Searches the names of files, or their paths when the query has a "/". */
export async function findFiles(query: string): Promise<FoundFile[]> {
  if (query.length > MAX_QUERY_LENGTH) {
    return [];
  }
  const trimmed = query.trim();
  const wanted = process.platform === 'win32' ? trimmed.replaceAll('\\', '/') : trimmed;
  if (wanted === '') {
    return [];
  }
  const { pattern, isExact } = toPattern(wanted);
  // VS Code adds files.exclude itself. Its own search for files follows search.exclude too: without it,
  // node_modules would fill the list.
  const excluded = patternsOf('search');
  const uris = await vscode.workspace.findFiles(
    pattern,
    excluded.length > 0 ? `{${excluded.join(',')}}` : undefined,
    isExact ? MAX_FOUND : MAX_CANDIDATES,
  );

  const folders = vscode.workspace.workspaceFolders ?? [];
  const candidates = uris
    .flatMap((uri): FoundFile[] => {
      const owner = vscode.workspace.getWorkspaceFolder(uri);
      const folder = folders.findIndex((item) => item.uri.toString() === owner?.uri.toString());
      return owner && folder >= 0
        ? [{ folder, path: path.posix.relative(owner.uri.path, uri.path) }]
        : [];
    })
    .filter((found) => {
      const text = wanted.includes('/') ? found.path : path.posix.basename(found.path);
      return comparable(text).includes(comparable(wanted));
    })
    .slice(0, MAX_FOUND);
  const checks = folders.map(({ uri }) => new FolderCheck(uri));
  const places = await Promise.all(
    candidates.map(async (found) => await checks[found.folder]?.find(found.path.split('/'))),
  );
  return candidates
    .filter((_found, index) => places[index] !== undefined)
    .sort((found, other) => found.folder - other.folder || compareNames(found.path, other.path));
}

/** Opens the file, or shows only the id when it is open already. */
export async function openRemoteFile(
  folder: number,
  relativePath: string,
): Promise<Result<{ tabId: string }>> {
  const parts = partsOf(relativePath);
  const place = parts && (await checkOf(folder)?.find(parts));
  if (!place) {
    return NOT_FOUND;
  }
  const { uri } = place;
  const openId = openFiles().get(uri.toString());
  if (openId !== undefined) {
    return { ok: true, value: { tabId: openId } };
  }
  try {
    const { type } = await vscode.workspace.fs.stat(uri);
    if ((type & vscode.FileType.File) === 0) {
      return NOT_FOUND;
    }
    await vscode.commands.executeCommand('vscode.open', uri, {
      viewColumn: besideTerminal(),
      preserveFocus: true,
      preview: false,
    } satisfies vscode.TextDocumentShowOptions);
  } catch {
    return NOT_FOUND;
  }
  const tabId = await waitForFile(uri);
  return tabId === undefined ? { ok: false, error: 'changed' } : { ok: true, value: { tabId } };
}
