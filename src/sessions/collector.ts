// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Collects the sessions of all AI agents. This code runs INSIDE the container
 * (`docker compose exec -T dev node -`), so it MUST only use Node.js built-in modules.
 *
 * It never writes anything. It reads only the start and the end of each session file,
 * so large transcripts stay fast.
 *
 * The file formats of the agents can change. Every value is read defensively: a file that
 * cannot be read is skipped, never the whole list.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { AgentSession, CollectResult } from './model';

const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 256 * 1024;
const MAX_TITLE_LENGTH = 200;

export interface CollectOptions {
  home: string;
  env: Record<string, string | undefined>;
  /** Folder for agent commands that list sessions (opencode). */
  workspaceDir: string;
  /** Runs a program and returns its stdout. Replace it in tests. */
  run?: (command: string, args: string[], cwd: string) => string;
}

export function collectSessions(options: CollectOptions): CollectResult {
  const result: CollectResult = { sessions: [], errors: [] };
  const collectors: [AgentSession['agent'], () => AgentSession[]][] = [
    ['claude', () => collectClaude(options)],
    ['pi', () => collectPi(options)],
    ['opencode', () => collectOpencode(options)],
  ];
  for (const [agent, collect] of collectors) {
    try {
      result.sessions.push(...collect());
    } catch (error) {
      result.errors.push({
        agent,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}

// ---------------------------------------------------------------- Claude Code

export function collectClaude(options: CollectOptions): AgentSession[] {
  const configDir = options.env['CLAUDE_CONFIG_DIR'] ?? path.join(options.home, '.claude');
  const projectsDir = path.join(configDir, 'projects');
  const sessions: AgentSession[] = [];

  for (const file of listJsonlFiles(projectsDir)) {
    const session = readClaudeSession(file);
    if (session) {
      sessions.push(session);
    }
  }
  return sessions;
}

function readClaudeSession(file: string): AgentSession | undefined {
  const { head, tail, stat } = readHeadAndTail(file);
  const id = path.basename(file, '.jsonl');

  let cwd: string | undefined;
  let createdAt: number | undefined;
  let firstPrompt: string | undefined;
  let customTitle: string | undefined;
  let aiTitle: string | undefined;
  let summary: string | undefined;
  const seen = { messages: false };

  const scan = (lines: unknown[]): void => {
    for (const entry of lines) {
      if (!isRecord(entry)) {
        continue;
      }
      const type = entry['type'];
      if (type === 'custom-title') {
        customTitle = stringValue(entry['customTitle']) ?? customTitle;
      } else if (type === 'ai-title') {
        aiTitle = stringValue(entry['aiTitle']) ?? stringValue(entry['title']) ?? aiTitle;
      } else if (type === 'summary') {
        summary = stringValue(entry['summary']) ?? summary;
      }
      if (type === 'user' || type === 'assistant') {
        seen.messages = true;
      }
      cwd ??= stringValue(entry['cwd']);
      createdAt ??= timeValue(entry['timestamp']);
      if (firstPrompt === undefined && type === 'user' && entry['isMeta'] !== true) {
        firstPrompt = promptText(
          isRecord(entry['message']) ? entry['message']['content'] : undefined,
        );
      }
    }
  };
  scan(parseLines(head));
  // A very long first prompt can be cut at the end of the head.
  firstPrompt ??= salvagePrompt(head);
  // Titles can be anywhere; the newest one is near the end.
  scan(parseLines(tail));

  if (!seen.messages && customTitle === undefined) {
    // No conversation: nothing to resume.
    return undefined;
  }
  const originalTitle = customTitle ?? aiTitle ?? summary ?? firstPrompt ?? id;
  return {
    agent: 'claude',
    id,
    title: shorten(originalTitle),
    cwd: cwd ?? '',
    cwdExists: cwd ? fs.existsSync(cwd) : false,
    createdAt: createdAt ?? stat.birthtimeMs,
    updatedAt: stat.mtimeMs,
    resumeArg: id,
  };
}

// ---------------------------------------------------------------- pi

export function collectPi(options: CollectOptions): AgentSession[] {
  const agentDir = options.env['PI_CODING_AGENT_DIR'] ?? path.join(options.home, '.pi', 'agent');
  const sessionsDir = options.env['PI_CODING_AGENT_SESSION_DIR'] ?? path.join(agentDir, 'sessions');
  const sessions: AgentSession[] = [];

  for (const file of listJsonlFiles(sessionsDir)) {
    const session = readPiSession(file);
    if (session) {
      sessions.push(session);
    }
  }
  return sessions;
}

function readPiSession(file: string): AgentSession | undefined {
  const { head, tail, stat } = readHeadAndTail(file);
  const headLines = parseLines(head);
  const header = headLines[0];
  if (!isRecord(header) || header['type'] !== 'session') {
    return undefined;
  }
  const id = stringValue(header['id']) ?? path.basename(file, '.jsonl');
  const cwd = stringValue(header['cwd']) ?? '';

  let name: string | undefined;
  let firstPrompt: string | undefined;
  for (const entry of [...headLines, ...parseLines(tail)]) {
    if (!isRecord(entry)) {
      continue;
    }
    if (entry['type'] === 'session_info') {
      name = stringValue(entry['name']) ?? name;
    }
    const message = entry['message'];
    if (
      firstPrompt === undefined &&
      entry['type'] === 'message' &&
      isRecord(message) &&
      message['role'] === 'user'
    ) {
      firstPrompt = promptText(message['content']);
    }
  }
  if (firstPrompt === undefined && name === undefined) {
    return undefined;
  }
  return {
    agent: 'pi',
    id,
    title: shorten(name ?? firstPrompt ?? id),
    cwd,
    cwdExists: cwd ? fs.existsSync(cwd) : false,
    createdAt: timeValue(header['timestamp']) ?? stat.birthtimeMs,
    updatedAt: stat.mtimeMs,
    // pi opens a session file directly, in the session's own working folder.
    resumeArg: file,
  };
}

// ---------------------------------------------------------------- opencode

export function collectOpencode(options: CollectOptions): AgentSession[] {
  const binary = findOpencode(options);
  if (!binary) {
    return [];
  }
  const run = options.run ?? defaultRun;
  const output = run(
    binary,
    ['session', 'list', '--format', 'json', '--max-count', '1000'],
    options.workspaceDir,
  );
  return parseOpencodeSessions(output);
}

/** Reads the JSON of `opencode session list --format json`. Unknown fields are ignored. */
export function parseOpencodeSessions(output: string): AgentSession[] {
  const text = output.trim();
  if (text === '') {
    return [];
  }
  const data: unknown = JSON.parse(text);
  const items: unknown[] = Array.isArray(data)
    ? data
    : isRecord(data) && Array.isArray(data['sessions'])
      ? data['sessions']
      : [];

  const sessions: AgentSession[] = [];
  for (const item of items) {
    if (!isRecord(item)) {
      continue;
    }
    const id = stringValue(item['id']);
    if (!id) {
      continue;
    }
    const time = isRecord(item['time']) ? item['time'] : {};
    const cwd = stringValue(item['directory']) ?? stringValue(item['cwd']) ?? '';
    const updatedAt =
      timeValue(time['updated']) ?? timeValue(item['updated']) ?? timeValue(item['updatedAt']);
    const createdAt =
      timeValue(time['created']) ?? timeValue(item['created']) ?? timeValue(item['createdAt']);
    sessions.push({
      agent: 'opencode',
      id,
      title: shorten(stringValue(item['title']) ?? id),
      cwd,
      cwdExists: cwd ? fs.existsSync(cwd) : false,
      createdAt: createdAt ?? updatedAt ?? 0,
      updatedAt: updatedAt ?? createdAt ?? 0,
      resumeArg: id,
    });
  }
  return sessions;
}

function findOpencode(options: CollectOptions): string | undefined {
  const candidates = [
    path.join(options.home, '.opencode', 'bin', 'opencode'),
    ...(options.env['PATH'] ?? '')
      .split(path.delimiter)
      .filter((dir) => dir !== '')
      .map((dir) => path.join(dir, 'opencode')),
  ];
  return candidates.find((file) => {
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

function defaultRun(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 50 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// ---------------------------------------------------------------- helpers

/** All *.jsonl files in the sub folders of `dir` (one level deep). */
function listJsonlFiles(dir: string): string[] {
  let folders: fs.Dirent[];
  try {
    folders = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const folder of folders) {
    if (!folder.isDirectory()) {
      continue;
    }
    const folderPath = path.join(dir, folder.name);
    try {
      for (const entry of fs.readdirSync(folderPath, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          files.push(path.join(folderPath, entry.name));
        }
      }
    } catch {
      // folder not readable: skip it
    }
  }
  return files;
}

function readHeadAndTail(file: string): { head: string; tail: string; stat: fs.Stats } {
  const stat = fs.statSync(file);
  const fd = fs.openSync(file, 'r');
  try {
    const headSize = Math.min(HEAD_BYTES, stat.size);
    const headBuffer = Buffer.alloc(headSize);
    fs.readSync(fd, headBuffer, 0, headSize, 0);

    let tail = '';
    if (stat.size > HEAD_BYTES) {
      // Read one byte more (it is part of the head), so a line that starts exactly at the
      // start of the tail is kept: everything up to the first new line is a cut line.
      const tailSize = Math.min(TAIL_BYTES, stat.size - HEAD_BYTES) + 1;
      const tailBuffer = Buffer.alloc(tailSize);
      fs.readSync(fd, tailBuffer, 0, tailSize, stat.size - tailSize);
      tail = tailBuffer.toString('utf8');
      tail = tail.slice(tail.indexOf('\n') + 1);
    }
    return { head: headBuffer.toString('utf8'), tail, stat };
  } finally {
    fs.closeSync(fd);
  }
}

/** Parses JSON lines. Broken lines (for example a cut last line) are skipped. */
export function parseLines(text: string): unknown[] {
  const result: unknown[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') {
      continue;
    }
    try {
      result.push(JSON.parse(trimmed));
    } catch {
      // skip
    }
  }
  return result;
}

/** Text of a user prompt. Returns undefined for tool results and command messages. */
export function promptText(content: unknown): string | undefined {
  let text: string | undefined;
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .filter((part): part is Record<string, unknown> => isRecord(part) && part['type'] === 'text')
      .map((part) => stringValue(part['text']) ?? '')
      .join(' ');
  }
  const trimmed = text?.trim();
  // Command output and system messages of Claude Code are not prompts of the user.
  if (!trimmed || INTERNAL_TAGS.some((tag) => trimmed.startsWith(`<${tag}`))) {
    return undefined;
  }
  // Other tags (for example around pasted text) are removed; their content stays.
  const clean = trimmed
    .replace(/<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || undefined;
}

/** Tags at the start of Claude Code messages that the user did not type as a prompt. */
const INTERNAL_TAGS = [
  'command-name',
  'command-message',
  'command-args',
  'local-command-',
  'bash-input',
  'bash-stdout',
  'bash-stderr',
  'system-reminder',
  'user-prompt-submit-hook',
  'task-notification',
];

/**
 * Gets the start of the first user prompt from a JSON line that is cut at the end of the
 * head (the line is too long to parse).
 */
export function salvagePrompt(head: string): string | undefined {
  const lastLine = head.slice(head.lastIndexOf('\n') + 1);
  if (!lastLine.includes('"type":"user"') || lastLine.includes('"isMeta":true')) {
    return undefined;
  }
  const match = /"content":"((?:[^"\\]|\\.){1,2000})/.exec(lastLine);
  if (!match?.[1]) {
    return undefined;
  }
  // Remove a cut escape sequence at the end, then decode the JSON string.
  const raw = match[1].replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, '');
  try {
    return promptText(JSON.parse(`"${raw}"`));
  } catch {
    return undefined;
  }
}

function shorten(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > MAX_TITLE_LENGTH ? `${clean.slice(0, MAX_TITLE_LENGTH - 1)}…` : clean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** Time as milliseconds since 1970, from an ISO string or a number (seconds or ms). */
export function timeValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Values below year 2001 in ms are seconds.
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string') {
    const time = Date.parse(value);
    return Number.isNaN(time) ? undefined : time;
  }
  return undefined;
}
