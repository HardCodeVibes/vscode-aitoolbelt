// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The one check for "can an agent in a container change this app?". It uses node:fs, because
// the extension runs where the files are (extension kind "workspace"), also in remote windows.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isBelowEnvironmentWorkspace } from './discovery';

async function isRegularFile(file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

async function realOrResolved(file: string): Promise<string> {
  try {
    return await fs.realpath(file);
  } catch {
    return path.resolve(file);
  }
}

/**
 * True when an agent can write the app folder or .ai-app file: its real path is below
 * `<P>/workspace` and `<P>/docker-compose.yaml` is a file. P can be any parent folder, also
 * one that is not open in this window. Nothing below `workspace/` (like `workspace/.aitools`)
 * is part of the check, because the agent controls it.
 */
export async function isAgentWritablePath(file: string): Promise<boolean> {
  return isBelowEnvironmentWorkspace(await realOrResolved(file), isRegularFile);
}

export interface InstallSteps {
  /** Asks the user. False: no install. */
  ask(): Promise<boolean>;
  /** Installs the packages. False: the user canceled. */
  install(): Promise<boolean>;
  /** Approves the folder as it is now (the install can write a lock file). */
  approve(): Promise<void>;
}

export type InstallResult = 'agentWritable' | 'declined' | 'canceled' | 'approved';

/**
 * The install of a saved app folder. Never in a folder that an agent can write: the run flow
 * installs those apps into its own cache, and an approval of the folder as it is on the disk
 * could approve changes of the agent. The check runs again after the install, right before the
 * approval.
 */
export async function installSavedApp(folder: string, steps: InstallSteps): Promise<InstallResult> {
  if (await isAgentWritablePath(folder)) {
    return 'agentWritable';
  }
  if (!(await steps.ask())) {
    return 'declined';
  }
  if (!(await steps.install())) {
    return 'canceled';
  }
  if (await isAgentWritablePath(folder)) {
    return 'agentWritable';
  }
  await steps.approve();
  return 'approved';
}
