// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Finds the files below .aitools that agents can use, and checks where they really are. The containers of
// the agents can write below "workspace", so each path there can become a symbolic link at any time.
//
// node:fs only for realpath (CLAUDE.md, section 9). Errors never have a path of the host: agents
// read them.

import { realpath } from 'node:fs/promises';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { entryNameProblem } from '../archives/safePaths';
import { type Parsed, hasHiddenCharacters } from '../bridge/checks';
import { BRIDGE_FOLDER } from '../bridge/protocol';
import { isInsideFolder, toWorkspaceParts } from '../bridge/tools';
import { isOnDisk, statType } from '../utils/folders';
import { AITOOLS_CONTAINER_FOLDER, MAX_PATH_LENGTH } from './agentPaths';

/** One kind of files that agents use, for example boards. */
export interface AgentFileKind {
  /** With the dot, in small letters. */
  extension: string;
  /** The folder directly below .aitools that the search reads first. */
  firstFolder: string;
  /** The search reads no other folder below .aitools. */
  onlyFirstFolder?: boolean;
  /** The search ends after so many files. */
  maxFiles: number;
  /** For the errors: the name of the files in plural, with a capital letter. */
  noun: string;
}

const WORKSPACE = 'workspace';
const AITOOLS = '.aitools';

/** Limits of the search: a huge folder must not block. .aitools has the depth 0. */
export const MAX_DEPTH = 8;
export const MAX_FOLDERS = 1000;

/** Directly below .aitools. It holds the token of the bridge. */
const BRIDGE = BRIDGE_FOLDER[2];
/** On every level. */
const SKIPPED_FOLDERS: readonly string[] = ['node_modules', '.git'];

function hasEnding(name: string, extension: string): boolean {
  return name.toLowerCase().endsWith(extension);
}

/** Is a path below .aitools in a folder that is not for agents? Some systems ignore the case. */
function isInSkippedFolder(parts: readonly string[]): boolean {
  const names = parts.map((part) => part.toLowerCase());
  return names[0] === BRIDGE || names.some((name) => SKIPPED_FOLDERS.includes(name));
}

/** The real path of the file, or of the nearest folder above it that exists. */
async function nearestRealPath(file: string): Promise<string> {
  for (let current = file; ; current = path.dirname(current)) {
    try {
      return await realpath(current);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || current === path.dirname(current)) {
        throw error;
      }
    }
  }
}

/** Is the file really inside the folder? If it is missing, the nearest folder above it counts. */
export async function isReallyInside(folder: vscode.Uri, uri: vscode.Uri): Promise<boolean> {
  try {
    const [root, target] = await Promise.all([
      realpath(folder.fsPath),
      nearestRealPath(uri.fsPath),
    ]);
    return isInsideFolder(root, target);
  } catch {
    return false;
  }
}

/** The parts of the container path below /workspace, or why an agent cannot use such a file. */
function partsOf(containerPath: string, { extension, noun }: AgentFileKind): Parsed<string[]> {
  // First, because the other errors repeat the path.
  if (containerPath.length > MAX_PATH_LENGTH || hasHiddenCharacters(containerPath)) {
    return {
      ok: false,
      error: `The path has more than ${MAX_PATH_LENGTH} characters or an invisible character.`,
    };
  }
  const mapped = toWorkspaceParts(containerPath);
  if (!mapped.ok) {
    return mapped;
  }
  const { parts } = mapped;
  const [first, ...below] = parts;
  if (
    first !== AITOOLS ||
    below.length === 0 ||
    !hasEnding(containerPath, extension) ||
    entryNameProblem(parts.join('/'), process.platform) !== undefined
  ) {
    return {
      ok: false,
      error: `"${containerPath}" is not a ${extension} file below ${AITOOLS_CONTAINER_FOLDER}.`,
    };
  }
  return isInSkippedFolder(below)
    ? {
        ok: false,
        error: `"${containerPath}" is in a folder that never holds ${noun.toLowerCase()}.`,
      }
    : { ok: true, value: parts };
}

/** All files of this kind that agents can have, at most "maxFiles". Follows no links. */
export async function findAgentFiles(
  environment: vscode.Uri,
  kind: AgentFileKind,
): Promise<{ uri: vscode.Uri; containerPath: string }[]> {
  const root = vscode.Uri.joinPath(environment, WORKSPACE, AITOOLS);
  const files: { uri: vscode.Uri; containerPath: string }[] = [];
  // Links have one more bit, so they are never equal to these types.
  if ((await statType(root)) !== vscode.FileType.Directory) {
    return files;
  }
  const folders: string[][] = [[]];
  for (const parts of folders) {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(root, ...parts));
    } catch {
      continue; // No rights, or deleted in the meantime.
    }
    // New files are in "firstFolder". It comes first, so the limits do not hide them.
    const rank = (name: string): string =>
      parts.length === 0 && name === kind.firstFolder ? '' : name;
    for (const [name, type] of entries.sort(([a], [b]) => (rank(a) < rank(b) ? -1 : 1))) {
      if (kind.onlyFirstFolder === true && parts.length === 0 && name !== kind.firstFolder) {
        continue;
      }
      const below = [...parts, name];
      if (type === vscode.FileType.Directory) {
        const isUseful = below.length <= MAX_DEPTH && !isInSkippedFolder(below);
        if (isUseful && folders.length < MAX_FOLDERS) {
          folders.push(below);
        }
      } else if (type === vscode.FileType.File && hasEnding(name, kind.extension)) {
        const containerPath = [AITOOLS_CONTAINER_FOLDER, ...below].join('/');
        if (partsOf(containerPath, kind).ok) {
          files.push({ uri: vscode.Uri.joinPath(root, ...below), containerPath });
        }
        if (files.length >= kind.maxFiles) {
          return files;
        }
      }
    }
  }
  return files;
}

/**
 * The file that an agent names. No part of the path may be a symbolic link, and the real
 * path must be below .aitools. With "mayBeNew" the file and its folders can be missing.
 */
export async function resolveAgentFile(
  environment: vscode.Uri,
  containerPath: string,
  kind: AgentFileKind,
  mayBeNew: boolean,
): Promise<Parsed<vscode.Uri>> {
  const checked = partsOf(containerPath, kind);
  if (!checked.ok) {
    return checked;
  }
  const fail = (text: string): Parsed<vscode.Uri> => ({
    ok: false,
    error: `${containerPath} ${text}`,
  });
  const parts = checked.value;
  const outside = `points to a place outside ${AITOOLS_CONTAINER_FOLDER}.`;
  if (!isOnDisk(environment)) {
    return fail('is not on a disk that this window can check.');
  }
  let current = vscode.Uri.joinPath(environment, WORKSPACE);
  for (const [index, part] of parts.entries()) {
    current = vscode.Uri.joinPath(current, part);
    const type = await statType(current);
    if (type === undefined) {
      if (!mayBeNew || index === 0) {
        return fail('does not exist.');
      }
      break;
    }
    if ((type & vscode.FileType.SymbolicLink) !== 0) {
      return fail(`is a symbolic link or is behind one. ${kind.noun} cannot use links.`);
    }
    const isLast = index === parts.length - 1;
    if (type !== (isLast ? vscode.FileType.File : vscode.FileType.Directory)) {
      return fail(isLast ? 'is not a file.' : 'does not exist.');
    }
  }
  const uri = vscode.Uri.joinPath(environment, WORKSPACE, ...parts);
  try {
    const [root, target] = await Promise.all([
      realpath(vscode.Uri.joinPath(environment, WORKSPACE, AITOOLS).fsPath),
      nearestRealPath(uri.fsPath),
    ]);
    // The real name of a folder can be another one, for example with short names of Windows.
    const real = path.relative(root, target).split(path.sep);
    return isInsideFolder(root, target) && !isInSkippedFolder(real)
      ? { ok: true, value: uri }
      : fail(outside);
  } catch {
    return fail(outside);
  }
}
