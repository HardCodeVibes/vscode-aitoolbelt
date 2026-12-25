// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Checks that a mockup file is really inside the mockups folder. No vscode import.
import { realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';

import { MOCKUPS_CONTAINER_FOLDER, isInsideFolder, toWorkspaceParts } from '../bridge/tools';

/** Parts of the mockups folder below the environment folder. */
export const MOCKUPS_FOLDER = ['workspace', '.aitools', 'mockups'] as const;

/**
 * Checks the real file (symbolic links resolved) of a container path. Returns undefined when it is
 * fine, else the error text for the agent. The text never has a path of the host.
 */
export async function checkMockupPath(
  environmentRoot: string,
  containerPath: string,
): Promise<string | undefined> {
  const mapped = toWorkspaceParts(containerPath);
  if (!mapped.ok) {
    return mapped.error;
  }
  const outside = `${containerPath} points to a file outside ${MOCKUPS_CONTAINER_FOLDER}.`;
  try {
    const [workspace, folder, target] = await Promise.all([
      realpath(path.join(environmentRoot, 'workspace')),
      realpath(path.join(environmentRoot, ...MOCKUPS_FOLDER)),
      realpath(path.join(environmentRoot, 'workspace', ...mapped.parts)),
    ]);
    if (!isInsideFolder(workspace, folder) || !isInsideFolder(folder, target)) {
      return outside;
    }
    if (!(await stat(target)).isFile()) {
      return `${containerPath} is not a file.`;
    }
  } catch {
    return `The file ${containerPath} does not exist.`;
  }
  return undefined;
}
