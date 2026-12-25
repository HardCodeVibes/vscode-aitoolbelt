// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Reads an app that an agent submits (vscode_submit_app) and writes a snapshot of it.
// No vscode import, so it can be tested. node:fs is allowed here: the extension runs where the
// files are (CLAUDE.md section 9), and the checks need the real paths.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isInsideFolder, toWorkspaceParts } from '../bridge/tools';
import { writeFolder } from './appCache';
import { readAppFiles, type AppFile } from './appFiles';

/** A problem of the submitted folder. The message is for the agent. */
export class SubmissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SubmissionError';
  }
}

/**
 * The real folder of a container path below /workspace of the environment. Like
 * vscode_open_file: symbolic links are resolved, the result must stay inside `workspace`.
 */
export async function resolveSubmittedFolder(
  environmentRoot: string,
  containerPath: string,
): Promise<string> {
  const mapped = toWorkspaceParts(containerPath);
  if (!mapped.ok) {
    throw new SubmissionError(mapped.error.replace('is not a file below', 'is not a folder below'));
  }
  const workspaceRoot = path.join(environmentRoot, 'workspace');
  let root: string;
  let target: string;
  try {
    [root, target] = await Promise.all([
      fs.realpath(workspaceRoot),
      fs.realpath(path.join(workspaceRoot, ...mapped.parts)),
    ]);
  } catch {
    throw new SubmissionError(`The folder ${containerPath} does not exist.`);
  }
  if (!isInsideFolder(root, target) || root === target) {
    throw new SubmissionError(`${containerPath} points to a folder outside /workspace.`);
  }
  if (!(await fs.stat(target)).isDirectory()) {
    throw new SubmissionError(`${containerPath} is not a folder. Give the folder of the app.`);
  }
  return target;
}

/**
 * Reads the submitted app (without node_modules, no symbolic links, the limits of apps) and
 * writes the files to `dest`. Later changes of the agent do not change the snapshot.
 */
export async function snapshotSubmissionAt(
  environmentRoot: string,
  containerPath: string,
  dest: string,
): Promise<AppFile[]> {
  return snapshotFolder(await resolveSubmittedFolder(environmentRoot, containerPath), dest);
}

/** Reads the real app folder (see resolveSubmittedFolder) and writes its files to `dest`. */
export async function snapshotFolder(folder: string, dest: string): Promise<AppFile[]> {
  const files = await readAppFiles(folder, { allowLinks: false });
  await writeFolder(path.resolve(dest), files);
  return files;
}
