// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Turns the fields of a prompt template into what the form shows (FieldView) and the values
// for the final prompt. No vscode import: file access comes in from the caller, so Vitest can
// test this module with real temp folders.

import path from 'node:path';

import { CONTAINER_WORKSPACE } from '../bridge/tools';
import {
  PathChangedError,
  readRealPath,
  resolveArgumentPath,
  resolveInside,
  toContainerPath,
} from './paths';
import type { FieldView } from './protocol';
import type { FieldDefinition } from './template';

/** Largest file that a "file" field reads (1 MB). */
export const MAX_FILE_BYTES = 1_048_576;

/** All files and texts of one request body together (50 MB). So no "upload" file is larger. */
export const MAX_BODY_BYTES = 50 * 1024 * 1024;

/** English texts. The caller translates them with `vscode.l10n.t`. */
export const RESOLVE_MESSAGES = {
  noEnvironment: 'This file is not in a coding environment.',
  missing: 'The file or folder does not exist.',
  outsideEnvironment: 'The path must be inside the folder of the coding environment.',
  outsideWorkspace: 'The path must be inside the "workspace" folder of the coding environment.',
  outsideFolder: 'The path must be inside the workspace folder of this file.',
  notAFile: 'This is not a file.',
  tooBig: 'The file is larger than 1 MB.',
  binary: 'The file is not a text file. It contains a NUL byte.',
  readFailed: 'Cannot read the file: {0}',
  changed: 'The file changed while it was read. Try again.',
  untrusted: 'Trust this folder to run scripts.',
  queued: 'Waits for the other scripts.',
  notSet: 'The variable is not set.',
  notInDotenv: '{0} is not in {1}.',
  noDotenv: 'There is no .env file for {0}.',
  uploadTooBig: 'The file is larger than 50 MB.',
  uploadFailed: 'Cannot read the file.',
} as const;

export type ResolveMessage = keyof typeof RESOLVE_MESSAGES;

/** File access on the machine of the files. Paths are host paths. */
export interface ResolverIo {
  realpath: (p: string) => Promise<string>;
  stat: (p: string) => Promise<{ size: number; isFile: boolean }>;
  readFile: (p: string) => Promise<Uint8Array>;
}

export interface EnvironmentInfo {
  /** Name of the VS Code workspace folder. */
  name: string;
  /** Host path of the environment folder. */
  dir: string;
}

export type ScriptRunState =
  | { kind: 'queued' }
  | { kind: 'running' }
  | { kind: 'done'; value: string; durationMs: number }
  | { kind: 'error'; message: string; durationMs?: number };

/** The .env file that the user chose, or why it cannot be used (translated text, without values). */
export type DotenvInput =
  { fileName: string; values: ReadonlyMap<string, string> } | { problem: string };

export interface ResolveInput {
  fields: readonly FieldDefinition[];
  /** Stored values: typed text, and host paths of chosen files. */
  stored: Readonly<Record<string, string>>;
  environment: EnvironmentInfo | undefined;
  /** Host path of the folder of the .ai-prompt file. */
  promptDir: string;
  scripts: ReadonlyMap<string, ScriptRunState>;
  trusted: boolean;
  approved: boolean;
  processEnv: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  /** Host path of the workspace folder. "file" and "upload" fields use it when there is no environment. */
  fileRoot?: string;
  /**
   * Host path of the folder "workspace" for a run that an AI agent asks for. Then "file" and "upload" fields
   * read only files that are really in it: the agent can read the text or get the file sent, and it can write
   * the path and make links.
   */
  agentFileRoot?: string;
  /** Names of the secrets that have a stored value. */
  secrets?: ReadonlySet<string>;
  /** For "dotenv" fields. Without it they are an error. */
  dotenv?: DotenvInput;
  translate: (key: ResolveMessage, ...args: string[]) => string;
}

/** The file of an "upload" field. Its bytes are read only when they are sent. */
export interface UploadFile {
  /** Without folders. */
  fileName: string;
  size: number;
  /** Only for the user (Copy As). Never in a request, a run or an answer for an agent. */
  hostPath: string;
  /** Checks place, type and size again, then reads. Throws only an UploadError. */
  read(): Promise<Uint8Array>;
  /** The error when this file and the others of the same body are too big together. */
  tooBig(): UploadError;
}

/** "message" is translated and has no path. "cause" can have one. */
export class UploadError extends Error {}

export interface ResolveResult {
  views: FieldView[];
  /** Values by field name, plus the constants. Always '' for a secret: only its name is known here. */
  values: Record<string, string>;
  /** Only fields with a file and without an error. */
  uploads: ReadonlyMap<string, UploadFile>;
}

const PATH_TYPES: readonly string[] = ['file', 'upload', 'path', 'script'];

/**
 * A script result belongs to one run. It is used only when no newer run started for the field
 * and the field still exists (the document can change while a script runs).
 */
export function isCurrentRun(
  runGeneration: number,
  currentGeneration: number,
  fieldStillExists: boolean,
): boolean {
  return fieldStillExists && runGeneration === currentGeneration;
}

export function workspaceDirOf(environment: EnvironmentInfo): string {
  return path.join(environment.dir, 'workspace');
}

export function constantValues(environment: EnvironmentInfo | undefined): Record<string, string> {
  return { WORKSPACE_NAME: environment?.name ?? '', WORKSPACE_PATH: CONTAINER_WORKSPACE };
}

function own(values: Readonly<Record<string, string>>, name: string): string | undefined {
  return Object.hasOwn(values, name) ? values[name] : undefined;
}

/** The host path of a file, upload, path or script field: the argument, else the chosen path. */
export function fieldHostPath(
  field: FieldDefinition,
  stored: Readonly<Record<string, string>>,
  promptDir: string,
  environment: EnvironmentInfo | undefined,
): string | undefined {
  if (field.argument !== undefined && field.argument !== '') {
    const workspaceDir = environment ? workspaceDirOf(environment) : promptDir;
    return resolveArgumentPath(field.argument, promptDir, workspaceDir);
  }
  const chosen = own(stored, field.name);
  // Only absolute host paths come from the file dialog. Other text (for example a value that
  // was typed when the field was a text field) counts as "not chosen".
  return chosen === undefined || !path.isAbsolute(chosen) ? undefined : chosen;
}

/**
 * The environment of a prompt file (keys are folder URIs). The environment that contains the
 * file; else the one that the user picked; else the one of the only visible target, of the
 * only target, or the only environment of the window. Else none: the user must pick one.
 */
export function selectEnvironmentKey(input: {
  ownKey: string | undefined;
  chosenKey: string | undefined;
  environmentKeys: readonly string[];
  targets: readonly { key: string; visible: boolean }[];
}): string | undefined {
  if (input.ownKey !== undefined) {
    return input.ownKey;
  }
  if (input.chosenKey !== undefined && input.environmentKeys.includes(input.chosenKey)) {
    return input.chosenKey;
  }
  const visible = input.targets.filter((t) => t.visible);
  if (visible.length === 1) {
    return visible[0]?.key;
  }
  if (input.targets.length === 1) {
    return input.targets[0]?.key;
  }
  return input.environmentKeys.length === 1 ? input.environmentKeys[0] : undefined;
}

/** Changes when the field must run again: other type, argument or chosen path. */
export function fieldSignature(
  field: FieldDefinition,
  stored: Readonly<Record<string, string>>,
): string {
  return JSON.stringify([field.type, field.argument ?? null, own(stored, field.name) ?? null]);
}

function isFixed(field: FieldDefinition): boolean {
  return field.argument !== undefined && field.argument !== '';
}

/** The path as the user sees it: relative to the prompt file when possible. */
function shownPath(field: FieldDefinition, hostPath: string, promptDir: string): string {
  if (field.argument !== undefined && field.argument !== '') {
    return field.argument;
  }
  const relative = path.relative(promptDir, hostPath);
  if (relative === '' || path.isAbsolute(relative)) {
    return hostPath;
  }
  const posix = relative.split(path.sep).join('/');
  return posix.startsWith('..') ? posix : `./${posix}`;
}

/** Reads an environment variable. On Windows the names are case-insensitive. */
export function readEnvironmentVariable(
  processEnv: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  name: string,
): string | undefined {
  if (platform === 'win32') {
    const upper = name.toUpperCase();
    const key = Object.keys(processEnv).find((k) => k.toUpperCase() === upper);
    return key === undefined ? undefined : processEnv[key];
  }
  return Object.hasOwn(processEnv, name) ? processEnv[name] : undefined;
}

type Check = { ok: true; realPath: string } | { ok: false; message: string };

async function checkPlace(
  input: ResolveInput,
  io: ResolverIo,
  root: string,
  hostPath: string,
  outside: ResolveMessage,
): Promise<Check> {
  const result = await resolveInside(root, hostPath, io.realpath);
  if (result.status === 'inside') {
    return { ok: true, realPath: result.realPath };
  }
  return {
    ok: false,
    message: input.translate(result.status === 'missing' ? 'missing' : outside),
  };
}

/**
 * Reads a "file" field: size limit, no NUL byte, UTF-8. `realPath` comes from the inside check;
 * the read fails when it is no longer a real path after reading (see readRealPath).
 */
async function readTextFile(
  input: ResolveInput,
  io: ResolverIo,
  realPath: string,
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  try {
    const read = await readRealPath(
      realPath,
      async (p): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; message: string }> => {
        const info = await io.stat(p);
        if (!info.isFile) {
          return { ok: false, message: input.translate('notAFile') };
        }
        if (info.size > MAX_FILE_BYTES) {
          return { ok: false, message: input.translate('tooBig') };
        }
        return { ok: true, bytes: await io.readFile(p) };
      },
      io.realpath,
    );
    if (!read.ok) {
      return read;
    }
    // The file can grow between stat and read.
    if (read.bytes.length > MAX_FILE_BYTES) {
      return { ok: false, message: input.translate('tooBig') };
    }
    if (read.bytes.includes(0)) {
      return { ok: false, message: input.translate('binary') };
    }
    return { ok: true, text: new TextDecoder().decode(read.bytes) };
  } catch (error) {
    if (error instanceof PathChangedError) {
      return { ok: false, message: input.translate('changed') };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, message: input.translate('readFailed', reason) };
  }
}

/** Type and size of an "upload" file, without reading it. "realPath" comes from the inside check. */
async function statUpload(
  input: ResolveInput,
  io: ResolverIo,
  realPath: string,
): Promise<{ ok: true; size: number } | { ok: false; message: string }> {
  const info = await io.stat(realPath);
  if (!info.isFile) {
    return { ok: false, message: input.translate('notAFile') };
  }
  return info.size > MAX_BODY_BYTES
    ? { ok: false, message: input.translate('uploadTooBig') }
    : { ok: true, size: info.size };
}

/** Why an "upload" file cannot be used. No reason of the system: it can have a path. */
function uploadError(input: ResolveInput, error: unknown): UploadError {
  const key = error instanceof PathChangedError ? 'changed' : 'uploadFailed';
  return new UploadError(input.translate(key), { cause: error });
}

/** The same checks as for the view, right before the read: the file can be another one by now. */
async function readUpload(
  input: ResolveInput,
  io: ResolverIo,
  root: string,
  hostPath: string,
  outside: ResolveMessage,
): Promise<Uint8Array> {
  const check = await checkPlace(input, io, root, hostPath, outside);
  if (!check.ok) {
    throw new UploadError(check.message);
  }
  const bytes = await readRealPath(
    check.realPath,
    async (p) => {
      const info = await statUpload(input, io, p);
      if (!info.ok) {
        throw new UploadError(info.message);
      }
      return io.readFile(p);
    },
    io.realpath,
  );
  // The file can grow between stat and read.
  if (bytes.length > MAX_BODY_BYTES) {
    throw new UploadError(input.translate('uploadTooBig'));
  }
  return bytes;
}

function scriptView(
  input: ResolveInput,
  base: FieldView,
  state: ScriptRunState | undefined,
): { view: FieldView; value: string } {
  if (!input.trusted) {
    return {
      view: { ...base, status: 'needsApproval', message: input.translate('untrusted') },
      value: '',
    };
  }
  switch (state?.kind) {
    case 'done':
      return {
        view: { ...base, status: 'ok', value: state.value, durationMs: state.durationMs },
        value: state.value,
      };
    case 'error':
      return {
        view: {
          ...base,
          status: 'error',
          message: state.message,
          ...(state.durationMs === undefined ? {} : { durationMs: state.durationMs }),
        },
        value: '',
      };
    case 'running':
      return { view: { ...base, status: 'running' }, value: '' };
    case 'queued':
      return {
        view: { ...base, status: 'running', message: input.translate('queued') },
        value: '',
      };
    case undefined:
      return { view: { ...base, status: input.approved ? 'empty' : 'needsApproval' }, value: '' };
  }
}

function dotenvField(input: ResolveInput, base: FieldView): { view: FieldView; value: string } {
  const { dotenv } = input;
  const value = dotenv && 'values' in dotenv ? dotenv.values.get(base.name) : undefined;
  if (value !== undefined) {
    return { view: { ...base, status: value === '' ? 'empty' : 'ok' }, value };
  }
  let message: string;
  if (!dotenv) {
    message = input.translate('noDotenv', base.name);
  } else if ('problem' in dotenv) {
    message = dotenv.problem;
  } else {
    message = input.translate('notInDotenv', base.name, dotenv.fileName);
  }
  return { view: { ...base, status: 'error', message }, value: '' };
}

async function resolveField(
  input: ResolveInput,
  io: ResolverIo,
  field: FieldDefinition & { type: FieldView['type'] },
): Promise<{ view: FieldView; value: string; upload?: UploadFile }> {
  const base: FieldView = {
    name: field.name,
    type: field.type,
    value: '',
    fixed: isFixed(field),
    status: 'ok',
  };

  if (field.type === 'text' || field.type === 'multiline') {
    const value = own(input.stored, field.name) ?? '';
    return { view: { ...base, value, status: value === '' ? 'empty' : 'ok' }, value };
  }
  if (field.type === 'env') {
    const fromEnv = readEnvironmentVariable(input.processEnv, input.platform, field.name);
    const value = fromEnv ?? field.argument ?? '';
    const view: FieldView = { ...base, value, status: value === '' ? 'empty' : 'ok' };
    if (fromEnv === undefined) {
      if (field.argument === undefined) {
        view.message = input.translate('notSet');
      } else {
        view.usedDefault = true;
      }
    }
    return { view, value };
  }

  if (field.type === 'secret') {
    const isStored = input.secrets?.has(field.name) === true;
    return { view: { ...base, status: isStored ? 'ok' : 'empty' }, value: '' };
  }
  if (field.type === 'dotenv') {
    return dotenvField(input, base);
  }

  // file, upload, path, script
  const environment = input.environment;
  // The content of these goes into the request, so an agent run has its own root for them.
  const hasContent = field.type === 'file' || field.type === 'upload';
  const agentRoot = hasContent ? input.agentFileRoot : undefined;
  const root = agentRoot ?? environment?.dir ?? (hasContent ? input.fileRoot : undefined);
  if (root === undefined) {
    return {
      view: { ...base, status: 'error', message: input.translate('noEnvironment') },
      value: '',
    };
  }
  const hostPath = fieldHostPath(field, input.stored, input.promptDir, environment);
  if (hostPath === undefined) {
    return { view: { ...base, status: 'empty' }, value: '' };
  }
  const withPath: FieldView = { ...base, path: shownPath(field, hostPath, input.promptDir) };

  // Without an environment only "file" and "upload" get here.
  if (field.type === 'path' && environment) {
    const workspaceDir = workspaceDirOf(environment);
    const check = await checkPlace(input, io, workspaceDir, hostPath, 'outsideWorkspace');
    const containerPath = check.ok ? toContainerPath(hostPath, workspaceDir) : undefined;
    if (!check.ok || containerPath === undefined) {
      const message = check.ok ? input.translate('outsideWorkspace') : check.message;
      return { view: { ...withPath, status: 'error', message }, value: '' };
    }
    return { view: { ...withPath, value: containerPath }, value: containerPath };
  }

  const outside =
    agentRoot !== undefined
      ? 'outsideWorkspace'
      : environment
        ? 'outsideEnvironment'
        : 'outsideFolder';
  const check = await checkPlace(input, io, root, hostPath, outside);
  if (!check.ok) {
    return { view: { ...withPath, status: 'error', message: check.message }, value: '' };
  }
  if (field.type === 'script') {
    return scriptView(input, withPath, input.scripts.get(field.name));
  }
  if (field.type === 'upload') {
    let info: Awaited<ReturnType<typeof statUpload>>;
    try {
      info = await readRealPath(check.realPath, (p) => statUpload(input, io, p), io.realpath);
    } catch (error) {
      info = { ok: false, message: uploadError(input, error).message };
    }
    if (!info.ok) {
      return { view: { ...withPath, status: 'error', message: info.message }, value: '' };
    }
    const upload: UploadFile = {
      fileName: path.basename(hostPath),
      size: info.size,
      hostPath,
      read: () =>
        readUpload(input, io, root, hostPath, outside).catch((error: unknown) => {
          throw error instanceof UploadError ? error : uploadError(input, error);
        }),
      tooBig: () => new UploadError(input.translate('uploadTooBig')),
    };
    return { view: { ...withPath, size: info.size }, value: upload.fileName, upload };
  }
  const read = await readTextFile(input, io, check.realPath);
  if (!read.ok) {
    return { view: { ...withPath, status: 'error', message: read.message }, value: '' };
  }
  // The content is not sent to the WebView field (it can be big); the preview shows it.
  return { view: withPath, value: read.text };
}

function isFieldType(
  field: FieldDefinition,
): field is FieldDefinition & { type: FieldView['type'] } {
  return field.type !== 'const';
}

/** Resolves all fields, one after the other. Files are read again on every call. */
export async function resolveFields(input: ResolveInput, io: ResolverIo): Promise<ResolveResult> {
  const views: FieldView[] = [];
  const values: Record<string, string> = {};
  const uploads = new Map<string, UploadFile>();
  const set = (name: string, value: string): void => {
    Object.defineProperty(values, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  };
  for (const field of input.fields) {
    if (!isFieldType(field)) {
      continue;
    }
    const { view, value, upload } = await resolveField(input, io, field);
    views.push(view);
    if (upload) {
      uploads.set(field.name, upload);
    }
    set(field.name, value);
  }
  for (const [name, value] of Object.entries(constantValues(input.environment))) {
    set(name, value);
  }
  return { views, values, uploads };
}

/**
 * Counts for `sendBlockReason` (send.ts). `untrusted`: the folder is not trusted and the
 * template has a script field (scripts cannot run, so Send is blocked).
 */
export function summarizeViews(
  views: readonly FieldView[],
  trusted = true,
): {
  fieldErrors: number;
  missingChoices: number;
  running: number;
  needsApproval: number;
  untrusted: boolean;
} {
  let fieldErrors = 0;
  let missingChoices = 0;
  let running = 0;
  let needsApproval = 0;
  for (const view of views) {
    if (view.status === 'error') {
      fieldErrors++;
    } else if (view.status === 'running') {
      running++;
    } else if (view.status === 'needsApproval') {
      needsApproval++;
    } else if (view.status === 'empty' && PATH_TYPES.includes(view.type)) {
      if (view.path === undefined) {
        missingChoices++;
      } else {
        // A script with a path but without a result cannot be sent yet.
        needsApproval++;
      }
    }
  }
  return {
    fieldErrors,
    missingChoices,
    running,
    needsApproval,
    untrusted: !trusted && views.some((view) => view.type === 'script'),
  };
}
