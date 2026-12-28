// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Finds and reads the OpenAPI files for the tool vscode_get_api_endpoints. Outside of
// <environment>/workspace, only files of open tabs and what their "$ref" name are read (readableRoot).
// Errors never have a path of the host: agents read them.

import * as vscode from 'vscode';

import type { Parsed } from '../bridge/checks';
import type { CallResponse } from '../bridge/protocol';
import { parseTabAddress } from '../openTabs/address';
import {
  closedTabText,
  isSharingOn,
  possibleEnvironments,
  sharedFiles,
  uriOfAgentPath,
} from '../openTabs/sharedFiles';
import { exists, isOnDisk } from '../utils/folders';
import { UNTIL_CHANGED } from '../workflows/agent/limitedRead';
import type { EndpointsArgs } from '../workflows/agent/toolArgs';
import {
  knownApiFiles,
  uriOfContainerPath,
  workflowsPathFinder,
  workflowsPathOf,
  workspaceOf,
} from './agentApiFiles';
import { looksLikeOpenApi } from './detect';
import { apiHead, detailsText, endpointsPage } from './endpointText';
import { type ApiDocument, readOpenApi } from './openapi';
import { environmentOfFile, readableRoot } from './places';
import { readInside } from './realFiles';
import { refUri } from './refSources';
import { oneLine } from './schemaText';
import { MAX_OPENAPI_BYTES } from './types';

/** Each of them is read in full. */
const MAX_LISTED_FILES = 50;
/** When the files of tabs are not shared, a tab would not help. */
const noFilesText = (isSharing: boolean): string =>
  `No OpenAPI file is known.${isSharing ? ' The user can open one as a tab in VS Code.' : ''} If the project has one, call this tool once with its "path" (.yaml, .yml or .json below /workspace). Else stop.`;
const MORE_FILES =
  'There are more files. Files of open tabs can be missing here. If you need another one, the user can name it. Call this tool once with its "path", then stop.';
const FAILED = 'The OpenAPI file could not be read. Do not call this tool again. Tell the user.';

const answerOf = (result: Parsed<string>): CallResponse =>
  result.ok ? { isError: false, text: result.value } : { isError: true, text: result.error };

interface ApiFile {
  uri: vscode.Uri;
  /** Nothing outside of this folder is read. */
  root: vscode.Uri;
}

/** A tab address needs its open tab. A file below /workspace needs none, and is not checked here. */
async function findFile(environment: vscode.Uri, containerPath: string): Promise<Parsed<ApiFile>> {
  if (!parseTabAddress(containerPath)) {
    const uri = uriOfContainerPath(environment, containerPath);
    return { ok: true, value: { uri, root: workspaceOf(environment) } };
  }
  const file = await sharedFiles()?.resolve(environment, containerPath, 'api', true);
  if (file?.ok) {
    const uri = file.value;
    const root = readableRoot(environmentOfFile(await possibleEnvironments(), uri), uri);
    if (root) {
      return { ok: true, value: { uri, root } };
    }
  }
  const closed = closedTabText(containerPath);
  return file?.ok === false && file.error === closed
    ? file
    : { ok: false, error: containerPath + ' does not exist.' + UNTIL_CHANGED };
}

async function readText({ root, uri }: ApiFile, containerPath: string): Promise<Parsed<string>> {
  if (!isOnDisk(uri)) {
    return { ok: false, error: 'is not on a disk that this window can check.' };
  }
  const read = await readInside(root, uri, MAX_OPENAPI_BYTES);
  switch (read.status) {
    case 'read':
      return { ok: true, value: read.text };
    case 'outside':
      return {
        ok: false,
        error: parseTabAddress(containerPath)
          ? 'leads to another place, for example through a link.'
          : 'points to a file outside /workspace.',
      };
    case 'tooBig':
      return { ok: false, error: 'is bigger than 20 MB.' };
    case 'missing':
      return { ok: false, error: 'does not exist.' };
  }
}

async function readDocument({ root, uri }: ApiFile, text: string): Promise<Parsed<ApiDocument>> {
  const api = await readOpenApi(text, uri.path, async (relativePath) => {
    const file = refUri(uri, root, relativePath);
    const read = file && (await readInside(root, file, MAX_OPENAPI_BYTES));
    return read?.status === 'read' ? read.text : undefined;
  });
  if (api.ok) {
    return { ok: true, value: api.document };
  }
  const place = api.line === undefined ? '' : ' (line ' + String(api.line) + ')';
  return { ok: false, error: 'cannot be read: ' + oneLine(api.message) + place + '.' };
}

/** For the first line of a file: where its workflows are, or where they can go. */
async function workflowsText(environment: vscode.Uri, place: string): Promise<string> {
  const uri = uriOfAgentPath(environment, place);
  const isThere = uri !== undefined && (await exists(uri));
  return ', workflows: ' + oneLine(place) + (isThere ? '' : ' (missing)');
}

async function listText(state: vscode.Memento, environment: vscode.Uri): Promise<string> {
  const lines: string[] = [];
  const workflowsPath = await workflowsPathFinder(state, environment);
  // One after the other: big files must not be in memory at once.
  for await (const { containerPath, isTab } of knownApiFiles(state, environment)) {
    // The file can be deleted or replaced in the meantime, and its tab can close.
    const file = await findFile(environment, containerPath);
    if (!file.ok) {
      continue;
    }
    const text = await readText(file.value, containerPath).catch(() => undefined);
    if (!text?.ok || !looksLikeOpenApi(text.value)) {
      continue;
    }
    if (lines.length === MAX_LISTED_FILES) {
      lines.push(MORE_FILES);
      break;
    }
    const api = await readDocument(file.value, text.value);
    const line =
      oneLine(containerPath) +
      ' ' +
      (api.ok
        ? apiHead(api.value.info) +
          (await workflowsText(environment, await workflowsPath(containerPath)))
        : api.error + UNTIL_CHANGED) +
      (isTab ? ' (open tab)' : '');
    if ((await findFile(environment, containerPath)).ok) {
      lines.push(line);
    }
  }
  return lines.length > 0 ? lines.join('\n') : noFilesText(isSharingOn());
}

async function fileText(
  state: vscode.Memento,
  environment: vscode.Uri,
  containerPath: string,
  file: ApiFile,
  args: EndpointsArgs,
): Promise<Parsed<string>> {
  const text = await readText(file, containerPath);
  const api = text.ok ? await readDocument(file, text.value) : text;
  if (!api.ok) {
    return { ok: false, error: containerPath + ' ' + api.error + UNTIL_CHANGED };
  }
  if (args.endpoints) {
    return detailsText(api.value, args.endpoints);
  }
  const place = await workflowsPathOf(state, environment, containerPath);
  return endpointsPage(api.value, args, await workflowsText(environment, place));
}

async function checkedFileText(
  state: vscode.Memento,
  environment: vscode.Uri,
  containerPath: string,
  args: EndpointsArgs,
): Promise<Parsed<string>> {
  const file = await findFile(environment, containerPath);
  if (!file.ok) {
    return file;
  }
  const answer = await fileText(state, environment, containerPath, file.value, args);
  // During the read, the tab can close, and another file can take the place of this one.
  const now = await findFile(environment, containerPath);
  return now.ok ? answer : now;
}

/** The tool vscode_get_api_endpoints. The caller counts the calls. */
export async function endpointsTool(
  state: vscode.Memento,
  environment: vscode.Uri,
  args: EndpointsArgs,
): Promise<CallResponse> {
  try {
    return answerOf(
      args.path === undefined
        ? { ok: true, value: await listText(state, environment) }
        : await checkedFileText(state, environment, args.path, args),
    );
  } catch {
    // The text of an unknown error can have a path of the host.
    return { isError: true, text: FAILED };
  }
}
