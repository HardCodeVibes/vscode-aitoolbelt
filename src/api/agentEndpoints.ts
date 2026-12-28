// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Finds and reads the OpenAPI files for the tool vscode_get_api_endpoints. Nothing outside of
// <environment>/workspace is read, and errors never have a path of the host: agents read them.

import * as vscode from 'vscode';

import type { Parsed } from '../bridge/checks';
import type { CallResponse } from '../bridge/protocol';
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
import { readInside } from './realFiles';
import { refUri } from './refSources';
import { oneLine } from './schemaText';
import { MAX_OPENAPI_BYTES } from './types';

/** Each of them is read in full. */
const MAX_LISTED_FILES = 50;
const NO_FILES =
  'No OpenAPI file is known. If the project has one, call this tool once with its "path" (.yaml, .yml or .json below /workspace). Else stop.';
const MORE_FILES =
  'There are more files. If you need another one, call this tool once with its "path", then stop.';
const FAILED = 'The OpenAPI file could not be read. Do not call this tool again. Tell the user.';

const answerOf = (result: Parsed<string>): CallResponse =>
  result.ok ? { isError: false, text: result.value } : { isError: true, text: result.error };

async function readText(root: vscode.Uri, uri: vscode.Uri): Promise<Parsed<string>> {
  if (!isOnDisk(uri)) {
    return { ok: false, error: 'is not on a disk that this window can check.' };
  }
  const read = await readInside(root, uri, MAX_OPENAPI_BYTES);
  switch (read.status) {
    case 'read':
      return { ok: true, value: read.text };
    case 'outside':
      return { ok: false, error: 'points to a file outside /workspace.' };
    case 'tooBig':
      return { ok: false, error: 'is bigger than 20 MB.' };
    case 'missing':
      return { ok: false, error: 'does not exist.' };
  }
}

async function readDocument(
  root: vscode.Uri,
  uri: vscode.Uri,
  text: string,
): Promise<Parsed<ApiDocument>> {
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
  const isThere = await exists(uriOfContainerPath(environment, place));
  return ', workflows: ' + oneLine(place) + (isThere ? '' : ' (missing)');
}

async function listText(state: vscode.Memento, environment: vscode.Uri): Promise<string> {
  const root = workspaceOf(environment);
  const lines: string[] = [];
  const workflowsPath = await workflowsPathFinder(state, environment);
  // One after the other: big files must not be in memory at once.
  for await (const { uri, containerPath } of knownApiFiles(state, environment)) {
    // The file can be deleted or replaced in the meantime.
    const text = await readText(root, uri).catch(() => undefined);
    if (!text?.ok || !looksLikeOpenApi(text.value)) {
      continue;
    }
    if (lines.length === MAX_LISTED_FILES) {
      lines.push(MORE_FILES);
      break;
    }
    const api = await readDocument(root, uri, text.value);
    lines.push(
      oneLine(containerPath) +
        ' ' +
        (api.ok
          ? apiHead(api.value.info) +
            (await workflowsText(environment, await workflowsPath(containerPath)))
          : api.error + UNTIL_CHANGED),
    );
  }
  return lines.length > 0 ? lines.join('\n') : NO_FILES;
}

async function fileText(
  state: vscode.Memento,
  environment: vscode.Uri,
  containerPath: string,
  args: EndpointsArgs,
): Promise<Parsed<string>> {
  const root = workspaceOf(environment);
  const uri = uriOfContainerPath(environment, containerPath);
  const text = await readText(root, uri);
  const api = text.ok ? await readDocument(root, uri, text.value) : text;
  if (!api.ok) {
    return { ok: false, error: containerPath + ' ' + api.error + UNTIL_CHANGED };
  }
  if (args.endpoints) {
    return detailsText(api.value, args.endpoints);
  }
  const place = await workflowsPathOf(state, environment, containerPath);
  return endpointsPage(api.value, args, await workflowsText(environment, place));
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
        : await fileText(state, environment, args.path, args),
    );
  } catch {
    // The text of an unknown error can have a path of the host.
    return { isError: true, text: FAILED };
  }
}
