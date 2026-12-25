// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { realpath } from 'node:fs/promises';

import * as vscode from 'vscode';

import type { CallResponse } from './protocol';
import { isInsideFolder, isMarkdownPath, parseOpenFileArgs, toWorkspaceParts } from './tools';

/** View type of the built-in Markdown preview (an editor that can open in any group). */
const MARKDOWN_PREVIEW = 'vscode.markdown.preview.editor';

function fail(text: string): CallResponse {
  return { isError: true, text };
}

/** Keeps the agent visible: if a terminal (the agent) is the active tab, open beside it. */
export function besideTerminal(): vscode.ViewColumn {
  const activeInput = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return activeInput instanceof vscode.TabInputTerminal
    ? vscode.ViewColumn.Beside
    : vscode.ViewColumn.Active;
}

/**
 * Tool "vscode_open_file": opens a file of the environment's workspace folder as a tab in the
 * main editor area. Markdown opens as the rendered preview.
 */
export async function openFileTool(
  environment: vscode.Uri,
  rawArgs: Record<string, unknown>,
): Promise<CallResponse> {
  const parsed = parseOpenFileArgs(rawArgs);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  const args = parsed.value;
  const mapped = toWorkspaceParts(args.path);
  if (!mapped.ok) {
    return fail(mapped.error);
  }
  const workspaceRoot = vscode.Uri.joinPath(environment, 'workspace');
  const uri = vscode.Uri.joinPath(workspaceRoot, ...mapped.parts);

  // The extension runs on the machine of the files (extension kind "workspace"), so node:fs
  // sees the same files as `fsPath` (also in remote windows). Other schemes are not supported.
  if (!['file', 'vscode-remote'].includes(uri.scheme)) {
    return fail('This window does not support opening files from the container.');
  }
  // Resolve symbolic links first: a link must not lead out of the workspace folder, and the
  // answer must not tell whether a file outside exists.
  try {
    const [root, target] = await Promise.all([
      realpath(workspaceRoot.fsPath),
      realpath(uri.fsPath),
    ]);
    if (!isInsideFolder(root, target)) {
      return fail(`${args.path} points to a file outside /workspace.`);
    }
  } catch {
    return fail(`The file ${args.path} does not exist.`);
  }
  let stat: vscode.FileStat;
  try {
    stat = await vscode.workspace.fs.stat(uri);
  } catch {
    return fail(`The file ${args.path} does not exist.`);
  }
  if ((stat.type & vscode.FileType.File) === 0) {
    return fail(`${args.path} is not a file.`);
  }

  const viewColumn = besideTerminal();

  if (isMarkdownPath(args.path)) {
    await vscode.commands.executeCommand('vscode.openWith', uri, MARKDOWN_PREVIEW, {
      viewColumn,
      preserveFocus: true,
      preview: false,
    });
    return { isError: false, text: `Opened ${args.path} as Markdown preview in VS Code.` };
  }

  const options: vscode.TextDocumentShowOptions = {
    viewColumn,
    preserveFocus: true,
    preview: false,
  };
  if (args.line !== undefined) {
    const position = new vscode.Position(args.line - 1, (args.column ?? 1) - 1);
    options.selection = new vscode.Range(position, position);
  }
  await vscode.commands.executeCommand('vscode.open', uri, options);
  const where =
    args.line === undefined
      ? ''
      : args.column === undefined
        ? ` at line ${String(args.line)}`
        : ` at line ${String(args.line)}, column ${String(args.column)}`;
  return { isError: false, text: `Opened ${args.path}${where} in VS Code.` };
}
