// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Runs the board tools for the bridge. Errors are plain English for agents. Nothing here opens an
 * editor, writes into a terminal or logs: titles and texts of boards are data of the user.
 */

import * as vscode from 'vscode';

import type { ToolCallLimits } from '../bridge/callLimits';
import type { CallResponse } from '../bridge/protocol';
import { agentNameOfClient } from '../environment/agents';
import { closedTabText } from '../openTabs/sharedFiles';
import { findAgentBoards, resolveBoard } from './boardFiles';
import { type BoardService, type BoardState, NOTHING_WRITTEN, untrusted } from './boardService';
import { emptyBoard } from './format';
import { boardRevision } from './revision';
import {
  BOARD_ROOT,
  parseGetBoardArgs,
  parseGetCardsArgs,
  parseListBoardsArgs,
  parseUpdateBoardArgs,
} from './toolArgs';
import { UNCERTAIN } from './saveOutcome';
import {
  LIMIT_TEXT,
  SAME_ANSWER_TEXT,
  boardListText,
  boardText,
  cardsText,
  refusedText,
  updatedText,
} from './toolTexts';
import type { Actor, Board, BoardOperation, OperationResult } from './types';

export type BoardToolName = 'list' | 'get' | 'cards' | 'update';

const FAILED = 'The board tool failed. Do not call it again. Tell the user.';

/** After the text of a closed tab, which takes the place of the error of the save. */
const MAY_BE_THERE = ' The file may have a part of this change.';

const succeed = (text: string): CallResponse => ({ isError: false, text });
const fail = (text: string): CallResponse => ({ isError: true, text });
/** The same text for a missing and for a hidden board. */
const missingText = (containerPath: string): string => `${containerPath} does not exist.`;

interface Call {
  service: BoardService;
  environment: vscode.Uri;
  args: Record<string, unknown>;
}

/**
 * Why the agent cannot use the board any more. While a call runs, the tab can close, and an agent can
 * put a link in the place of the file, so each call asks this again before it answers.
 */
async function lostAccess(
  environment: vscode.Uri,
  containerPath: string,
): Promise<string | undefined> {
  const file = await resolveBoard(environment, containerPath, false);
  if (file.ok) {
    return undefined;
  }
  // Only the boards of open tabs have more to say.
  return containerPath.startsWith(BOARD_ROOT) ? missingText(containerPath) : file.error;
}

/** The board of a read tool, or the answer that says why there is none. */
async function readFor(
  { service, environment }: Call,
  containerPath: string,
): Promise<{ ok: true; board: Board } | { ok: false; answer: CallResponse }> {
  const file = await resolveBoard(environment, containerPath, false);
  if (!file.ok) {
    return { ok: false, answer: fail(file.error) };
  }
  const state: BoardState = await service.read(file.value, 'agent');
  const lost = await lostAccess(environment, containerPath);
  if (lost !== undefined) {
    return { ok: false, answer: fail(lost) };
  }
  if (state.ok) {
    return state;
  }
  const text = state.reason === 'missing' ? missingText(containerPath) : state.detail;
  return { ok: false, answer: fail(text) };
}

async function list({ service, environment }: Call): Promise<CallResponse> {
  const boards: { path: string; board: Board | undefined; isTab: boolean }[] = [];
  // One after the other: 200 boards of 5 MB must not be in memory at once.
  for (const { uri, containerPath, isTab } of await findAgentBoards(environment)) {
    const state = await service.read(uri, 'agent');
    const isUsable = state.ok || state.reason !== 'missing';
    if (isUsable && (await lostAccess(environment, containerPath)) === undefined) {
      boards.push({ path: containerPath, board: state.ok ? state.board : undefined, isTab });
    }
  }
  return succeed(boardListText(boards));
}

/** The arguments for the limits. One value for all that have no JSON text, for example too deep. */
function keyOfArguments(args: unknown): string | null {
  try {
    return JSON.stringify(args);
  } catch {
    return null;
  }
}

/** Parses the arguments and gives the call for the limits: the same value for the same arguments. */
async function read(
  call: Call,
  tool: Exclude<BoardToolName, 'update'>,
): Promise<{ key: unknown; answer: CallResponse }> {
  const { args } = call;
  const wrong = (error: string) => ({ key: keyOfArguments(args), answer: fail(error) });
  if (tool === 'list') {
    const parsed = parseListBoardsArgs(args);
    return parsed.ok ? { key: parsed.value, answer: await list(call) } : wrong(parsed.error);
  }
  if (tool === 'get') {
    const parsed = parseGetBoardArgs(args);
    if (!parsed.ok) {
      return wrong(parsed.error);
    }
    const found = await readFor(call, parsed.value.path);
    if (!found.ok) {
      return { key: parsed.value, answer: found.answer };
    }
    const text = boardText(found.board, parsed.value);
    return { key: parsed.value, answer: text.ok ? succeed(text.value) : fail(text.error) };
  }
  const parsed = parseGetCardsArgs(args);
  if (!parsed.ok) {
    return wrong(parsed.error);
  }
  const found = await readFor(call, parsed.value.path);
  const answer = found.ok ? succeed(cardsText(found.board, parsed.value)) : found.answer;
  return { key: parsed.value, answer };
}

/** Counts the call before the work, and checks the answer for repeats after it. */
async function limitedRead(
  call: Call,
  limits: ToolCallLimits,
  tool: Exclude<BoardToolName, 'update'>,
): Promise<CallResponse> {
  const environment = call.environment.toString();
  if (!limits.countRead(environment, Date.now())) {
    return fail(LIMIT_TEXT);
  }
  const noTrust = untrusted();
  const { key, answer } = noTrust
    ? { key: keyOfArguments(call.args), answer: fail(noTrust.detail) }
    : await read(call, tool);
  const state = limits.sameAnswer(
    environment,
    JSON.stringify([tool, key]),
    answer.text,
    Date.now(),
  );
  return state === 'same' ? succeed(SAME_ANSWER_TEXT) : answer;
}

/** A new board has a revision too, but the agent cannot know it. */
function withRevisionOfNewBoard(operations: readonly BoardOperation[]): BoardOperation[] {
  const rev = boardRevision(emptyBoard());
  return operations.map((operation) =>
    operation.op === 'board' ? { ...operation, rev } : operation,
  );
}

async function refused(
  { service }: Call,
  uri: vscode.Uri,
  containerPath: string,
  result: Extract<OperationResult, { ok: false }>,
): Promise<CallResponse> {
  const { code, error, stale } = result;
  if (code === 'missing') {
    return fail(missingText(containerPath));
  }
  // Errors of the file and of the save say this themselves.
  if (UNCERTAIN.includes(code) || error.includes(NOTHING_WRITTEN)) {
    return fail(error);
  }
  // Only the current line of an old rev needs the board.
  const state = stale === undefined ? undefined : await service.read(uri, 'agent');
  if (state?.ok === false) {
    return fail(state.reason === 'missing' ? missingText(containerPath) : state.detail);
  }
  return fail(refusedText(state?.board ?? emptyBoard(), result));
}

/** "changed": the board has another text now. */
async function update(
  call: Call,
  client: string | undefined,
): Promise<{ answer: CallResponse; changed?: boolean }> {
  // Before the path: the answer must not tell if a file is there.
  const noTrust = untrusted();
  if (noTrust) {
    return { answer: fail(noTrust.detail) };
  }
  const parsed = parseUpdateBoardArgs(call.args);
  if (!parsed.ok) {
    return { answer: fail(parsed.error) };
  }
  const { path, create = false, operations } = parsed.value;
  const file = await resolveBoard(call.environment, path, create);
  if (!file.ok) {
    return { answer: fail(file.error) };
  }
  const actor: Actor = { kind: 'agent', name: agentNameOfClient(client) };
  const result = create
    ? await call.service.create(file.value, undefined, withRevisionOfNewBoard(operations), actor)
    : await call.service.apply(file.value, operations, actor);
  if (result.ok) {
    return {
      answer: succeed(updatedText(result.board, result)),
      changed: !('unchanged' in result),
    };
  }
  const answer = await refused(call, file.value, path, result);
  // A new board is not there after a refusal.
  const lost = create ? undefined : await lostAccess(call.environment, path);
  if (lost === undefined) {
    return { answer };
  }
  const isClosed = lost === closedTabText(path);
  return { answer: fail(isClosed && UNCERTAIN.includes(result.code) ? lost + MAY_BE_THERE : lost) };
}

export async function boardTool(
  service: BoardService,
  limits: ToolCallLimits,
  environment: vscode.Uri,
  tool: BoardToolName,
  args: Record<string, unknown>,
  client: string | undefined,
): Promise<CallResponse> {
  const key = environment.toString();
  // First, so that refused calls count too.
  if (tool === 'update' && !limits.update(key, Date.now())) {
    return fail(LIMIT_TEXT);
  }
  const call = { service, environment, args };
  try {
    if (tool !== 'update') {
      return await limitedRead(call, limits, tool);
    }
    const { answer, changed } = await update(call, client);
    if (changed) {
      limits.changed(key);
    }
    return answer;
  } catch {
    // The text of an unknown error can have a path of the host.
    return fail(FAILED);
  }
}
