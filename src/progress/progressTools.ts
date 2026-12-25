// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The MCP tools for the progress of a task list.
//
// No endless loops (CLAUDE.md): nothing here goes into the terminal of an agent, no answer asks for
// another call, and open progresses, updates and "get" calls have fixed limits.
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { besideTerminal } from '../bridge/openFile';
import type { CallResponse } from '../bridge/protocol';
import { agentLabel, agentOfClient } from '../environment/agents';
import { HANDOVER_VIEW_TYPE, createHandover } from '../handovers/format';
import { writeHandover } from '../handovers/handoverFiles';
import { parseCloseArgs, parseGetArgs, parseOpenArgs, parseUpdateArgs } from './args';
import { MAX_GET_CALLS, MAX_OPEN, applyUpdate, closeRecord, openRecord } from './model';
import type { ProgressStore } from './store';
import {
  GET_LIMIT_TEXT,
  NOT_FOUND_TEXT,
  OPEN_LIMIT_TEXT,
  UNTRUSTED_TEXT,
  closedText,
  openedText,
  progressListText,
  updatedText,
} from './texts';
import type { ProgressEnvironment, ProgressRecord } from './types';

export type ProgressToolName = 'open' | 'update' | 'close' | 'get';

interface Call {
  store: ProgressStore;
  environment: vscode.Uri;
  args: Record<string, unknown>;
  client: string | undefined;
}

let queue: Promise<unknown> = Promise.resolve();
/** "get" calls in a row per environment. */
const getCalls = new Map<string, number>();

/** Only for tests. */
export function resetProgressCalls(): void {
  getCalls.clear();
}

const fail = (text: string): CallResponse => ({ isError: true, text });
const succeed = (text: string): CallResponse => ({ isError: false, text });

const HANDLERS: Record<ProgressToolName, (call: Call) => Promise<CallResponse>> = {
  open,
  update,
  close,
  get,
};

/** Calls run one after the other, so two updates never overwrite each other. */
export function progressTool(
  store: ProgressStore,
  environment: vscode.Uri,
  tool: ProgressToolName,
  args: Record<string, unknown>,
  client: string | undefined,
): Promise<CallResponse> {
  const next = queue.then(async () => {
    if (!vscode.workspace.isTrusted) {
      return fail(UNTRUSTED_TEXT);
    }
    if (tool !== 'get') {
      getCalls.delete(environment.toString());
    }
    return HANDLERS[tool]({ store, environment, args, client });
  });
  queue = next.catch(() => undefined);
  return next;
}

function describeEnvironment(environment: vscode.Uri): ProgressEnvironment {
  const uri = environment.toString();
  const folder = vscode.workspace.workspaceFolders?.find((f) => f.uri.toString() === uri);
  const workspaceFile = vscode.workspace.workspaceFile?.toString();
  return {
    uri,
    name: folder?.name ?? path.posix.basename(environment.path),
    ...(workspaceFile === undefined ? {} : { workspaceFile }),
  };
}

async function openOf(store: ProgressStore, environment: vscode.Uri): Promise<ProgressRecord[]> {
  await store.refresh();
  return store
    .all()
    .filter((r) => r.environment.uri === environment.toString() && r.closedAt === undefined);
}

/** The progress with this id, only when it belongs to this environment. */
async function find({ store, environment }: Call, id: string): Promise<ProgressRecord | undefined> {
  const record = await store.read(id);
  return record?.environment.uri === environment.toString() ? record : undefined;
}

async function open({ store, environment, args, client }: Call): Promise<CallResponse> {
  const parsed = parseOpenArgs(args);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  if ((await openOf(store, environment)).length >= MAX_OPEN) {
    return fail(OPEN_LIMIT_TEXT);
  }
  const agent = agentOfClient(client);
  const record = openRecord(
    parsed.value,
    {
      id: randomUUID(),
      environment: describeEnvironment(environment),
      ...(agent === undefined ? {} : { agent }),
    },
    Date.now(),
  );
  await store.save(record);
  return succeed(openedText(record.id));
}

async function update(call: Call): Promise<CallResponse> {
  const parsed = parseUpdateArgs(call.args);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  const record = await find(call, parsed.value.id);
  if (!record) {
    return fail(NOT_FOUND_TEXT);
  }
  const next = applyUpdate(record, parsed.value, Date.now());
  if (!next.ok) {
    return fail(next.error);
  }
  // The window of the environment can have changed, for example after "Save Workspace As".
  const environment = describeEnvironment(call.environment);
  await call.store.save({ ...next.value, environment });
  return succeed(updatedText(next.value));
}

async function close(call: Call): Promise<CallResponse> {
  const parsed = parseCloseArgs(call.args);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  const { id, result, handover } = parsed.value;
  const record = await find(call, id);
  if (!record) {
    return fail(NOT_FOUND_TEXT);
  }
  if (record.closedAt !== undefined) {
    return fail('This progress is already closed. Continue with your work.');
  }
  const closed = closeRecord(record, result, undefined, Date.now());
  if (handover === undefined) {
    await call.store.save(closed.record);
    return succeed(closedText(closed.skipped, undefined));
  }
  const file = createHandover(
    closed.record,
    handover,
    record.agent === undefined ? undefined : agentLabel(record.agent),
  );
  const { uri, containerPath } = await writeHandover(call.environment, file);
  await call.store.save({ ...closed.record, handover: uri.toString() });
  await showHandover(uri);
  return succeed(closedText(closed.skipped, containerPath));
}

/** The file is there, so an editor that does not open is no error for the agent. */
async function showHandover(uri: vscode.Uri): Promise<void> {
  try {
    await vscode.commands.executeCommand('vscode.openWith', uri, HANDOVER_VIEW_TYPE, {
      viewColumn: besideTerminal(),
      preserveFocus: true,
      preview: false,
    });
  } catch {
    // The user can open it from the card.
  }
}

async function get({ store, environment, args }: Call): Promise<CallResponse> {
  const parsed = parseGetArgs(args);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  const key = environment.toString();
  const count = getCalls.get(key) ?? 0;
  if (count >= MAX_GET_CALLS) {
    return fail(GET_LIMIT_TEXT);
  }
  getCalls.set(key, count + 1);
  return succeed(progressListText(await openOf(store, environment)));
}
