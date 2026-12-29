// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The steps of a send and their order. No vscode: the editor gives the dialogs, stores and fields.

import type { FieldView } from '../prompts/protocol';
import type { UploadFile } from '../prompts/resolver';
import { type ApiRequest, buildRequest, type BuildProblem, hostOf } from './build';
import { isBodyReplaced, startOfBody } from './entryView';
import { maskResponse, maskText } from './mask';
import {
  emptyNames,
  fieldsOf,
  hiddenValuesOf,
  type RequestFields,
  shownProblems,
} from './requestFields';
import type { ResponseText } from './responseView';
import { SendError } from './send';
import type { ApiResponse, HiddenValue, HistoryEntry, SecretName } from './types';
import { readUploads, uploadNames } from './uploads';

export interface Resolved {
  /** Without hidden values. */
  views: FieldView[];
  /** The full values, also of secrets. Never show or store them. */
  values: Record<string, string>;
  /** What the user typed or chose. */
  stored: Record<string, string>;
  /** The files of the "upload" fields. They have host paths: never show, store or log them. */
  uploads: ReadonlyMap<string, UploadFile>;
}

export interface SendHost {
  isTrusted(): boolean;
  /** Reads the .env file and all other files again. It starts no scripts. */
  resolve(): Promise<Resolved>;
  /** Runs the approved scripts again and waits for all scripts. */
  runScripts(): Promise<void>;
  isAllowed(secret: SecretName, value: string, host: string): Promise<boolean>;
  /** Asks if these placeholders may go to a new host. */
  ask(placeholders: string[], host: string): Promise<boolean>;
  allow(secret: SecretName, value: string, host: string): Promise<void>;
  send(request: ApiRequest, signal: AbortSignal): Promise<ApiResponse>;
  /** Returns the id. */
  store(entry: Omit<HistoryEntry, 'id'>): Promise<string>;
  now(): number;
}

/** What the question for secrets needs. */
export type AgreeHost = Pick<SendHost, 'isAllowed' | 'ask' | 'allow'>;

export interface SendInput {
  text: string;
  /** Text like the address, see serverText in fill.ts. */
  server: string | undefined;
  /** The chosen server, for the history. */
  serverUrl: string | undefined;
  allowEmpty: boolean;
  signal: AbortSignal;
}

export type SendOutcome =
  /** Nothing was sent and nothing was stored. */
  | { kind: 'untrusted' | 'cancelled' | 'refused' | 'needsApproval' }
  | { kind: 'fieldError'; name: string; message: string }
  | { kind: 'problems'; problems: BuildProblem[] }
  | { kind: 'empty'; names: string[] }
  | {
      kind: 'done';
      /** Without hidden values. The id is '' when it could not be stored. */
      entry: HistoryEntry;
      /** The start of a body that could not be stored. */
      shownBody?: ResponseText;
      storeError?: unknown;
    };

type Wait = <T>(work: Promise<T>) => Promise<T>;
type Ready = { request: ApiRequest; resolved: Resolved } | SendOutcome;

class CancelledError extends Error {}

export async function runSend(host: SendHost, input: SendInput): Promise<SendOutcome> {
  const { signal } = input;
  if (!host.isTrusted()) {
    return { kind: 'untrusted' };
  }
  let ready: Ready;
  try {
    ready = await prepare(host, input, (work) => untilCancelled(signal, work));
    signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted) {
      return { kind: 'cancelled' };
    }
    throw error;
  }
  return 'kind' in ready ? ready : finish(host, input, ready.request, ready.resolved);
}

/** All steps before the send. */
async function prepare(host: SendHost, input: SendInput, wait: Wait): Promise<Ready> {
  const { text, server, allowEmpty } = input;
  const request = fieldsOf(text, server);
  let resolved = await wait(host.resolve());
  if (request.fields.some(({ type }) => type === 'script')) {
    // The states of the scripts are old here.
    const early = stopOf(resolved.views.filter(({ type }) => type !== 'script'));
    if (early) {
      return early;
    }
    await wait(host.runScripts());
    resolved = await wait(host.resolve());
  }
  const stop = stopOf(resolved.views);
  if (stop) {
    return stop;
  }

  const { values } = resolved;
  const names = allowEmpty ? [] : emptyNames(request, values);
  const read = await wait(readUploads(uploadNames(text), resolved.uploads));
  if (!read.ok) {
    return { kind: 'fieldError', name: read.name, message: read.error.message };
  }
  const built = buildRequest(text, values, server, read.files);
  if (!built.ok) {
    const problems = shownProblems(built.problems, names.length > 0);
    return problems.length > 0 ? { kind: 'problems', problems } : { kind: 'empty', names };
  }
  if (names.length > 0) {
    return { kind: 'empty', names };
  }
  return (await agree(host, built.request, values, wait))
    ? { request: built.request, resolved }
    : { kind: 'refused' };
}

/** From the send on, there is always an entry: the user needs to see what the server did. */
async function finish(
  host: SendHost,
  { text, server, serverUrl, signal }: SendInput,
  request: ApiRequest,
  resolved: Resolved,
): Promise<SendOutcome> {
  const at = host.now();
  let response: ApiResponse | undefined;
  let error: SendError | undefined;
  try {
    response = await host.send(request, signal);
  } catch (reason) {
    if (!(reason instanceof SendError)) {
      throw reason;
    }
    error = reason;
  }

  const fields = fieldsOf(text, server);
  const hidden = [...hiddenValuesOf(fields, resolved.values), ...request.hiddenValues];
  const masked = response && maskResponse(response, hidden);
  const entry: Omit<HistoryEntry, 'id'> = {
    at,
    method: request.method,
    url: maskText(request.url, hidden),
    text: maskText(text, hidden),
    values: safeValues(fields, resolved.stored, hidden),
    ...(serverUrl === undefined ? {} : { server: maskText(serverUrl, hidden) }),
    ...(masked ? { response: masked } : {}),
    ...(error ? { error: { id: error.id, message: maskText(error.message, hidden) } } : {}),
  };
  const shownBody =
    response && masked && isBodyReplaced(masked) ? startOfBody(response, hidden) : undefined;
  const result = { kind: 'done' as const, ...(shownBody ? { shownBody } : {}) };
  try {
    return { ...result, entry: { ...entry, id: await host.store(entry) } };
  } catch (storeError) {
    return { ...result, entry: { ...entry, id: '' }, storeError };
  }
}

function stopOf(views: readonly FieldView[]): SendOutcome | undefined {
  const failed = views.find(({ status }) => status === 'error');
  if (failed) {
    return { kind: 'fieldError', name: failed.name, message: failed.message ?? '' };
  }
  return views.some(({ status }) => status === 'needsApproval' || status === 'running')
    ? { kind: 'needsApproval' }
    : undefined;
}

/** One question for all values that did not go to this host before. */
export async function agree(
  host: AgreeHost,
  { url, secretNames }: ApiRequest,
  values: Readonly<Record<string, string>>,
  wait: Wait,
): Promise<boolean> {
  const target = hostOf(url);
  const fresh: { secret: SecretName; value: string }[] = [];
  for (const secret of secretNames) {
    const value = values[secret.name] ?? '';
    if (value !== '' && !(await wait(host.isAllowed(secret, value, target)))) {
      fresh.push({ secret, value });
    }
  }
  if (fresh.length === 0) {
    return true;
  }
  const names = fresh.map(({ secret }) => '${' + secret.name + ':' + secret.type + '}');
  if (!(await wait(host.ask(names, target)))) {
    return false;
  }
  for (const { secret, value } of fresh) {
    await wait(host.allow(secret, value, target));
  }
  return true;
}

/** A typed value that has the text of a secret is left out: with a placeholder in it, it would be wrong. */
function safeValues(
  { fields }: RequestFields,
  stored: Readonly<Record<string, string>>,
  hidden: readonly HiddenValue[],
): Record<string, string> {
  const types = new Map(fields.map(({ name, type }) => [name, type]));
  return Object.fromEntries(
    Object.entries(stored).filter(
      ([name, value]) =>
        types.get(name) !== 'secret' &&
        types.get(name) !== 'dotenv' &&
        maskText(value, hidden) === value,
    ),
  );
}

/** Also ends the wait for a dialog that is still open. Its answer is not used. */
export function untilCancelled<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = (): void => {
      reject(new CancelledError());
    };
    if (signal.aborted) {
      cancel();
    }
    signal.addEventListener('abort', cancel, { once: true });
    void work.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', cancel);
    });
  });
}
