// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildSync } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  collectClaude,
  collectOpencode,
  collectPi,
  collectSessions,
  parseLines,
  parseOpencodeSessions,
  promptText,
  salvagePrompt,
  timeValue,
  type CollectOptions,
} from '../src/sessions/collector';
import type { CollectResult } from '../src/sessions/model';

let home: string;

function options(extra: Partial<CollectOptions> = {}): CollectOptions {
  return { home, env: {}, workspaceDir: home, ...extra };
}

function writeJsonl(file: string, entries: unknown[], mtime?: Date): void {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  if (mtime) {
    utimesSync(file, mtime, mtime);
  }
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'aitoolbelt-collector-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe('collectClaude', () => {
  const dir = (): string => join(home, '.claude', 'projects', '-workspace');

  it('reads id, cwd, times and the first prompt', () => {
    writeJsonl(
      join(dir(), 'aaaa-1111.jsonl'),
      [
        { type: 'user', isMeta: true, cwd: home, message: { content: '<command-name>/init' } },
        {
          type: 'user',
          cwd: home,
          timestamp: '2026-12-01T10:00:00.000Z',
          message: { role: 'user', content: 'Fix   the login\nbug' },
        },
        { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
      ],
      new Date('2026-12-02T10:00:00.000Z'),
    );
    expect(collectClaude(options())).toEqual([
      {
        agent: 'claude',
        id: 'aaaa-1111',
        title: 'Fix the login bug',
        cwd: home,
        cwdExists: true,
        createdAt: Date.parse('2026-12-01T10:00:00.000Z'),
        updatedAt: Date.parse('2026-12-02T10:00:00.000Z'),
        resumeArg: 'aaaa-1111',
      },
    ]);
  });

  it('prefers custom title, then AI title, then summary', () => {
    const base = { type: 'user', cwd: '/gone', message: { content: 'prompt' } };
    writeJsonl(join(dir(), 'a.jsonl'), [base, { type: 'summary', summary: 'Sum' }]);
    writeJsonl(join(dir(), 'b.jsonl'), [
      base,
      { type: 'summary', summary: 'Sum' },
      { type: 'ai-title', aiTitle: 'AI' },
    ]);
    writeJsonl(join(dir(), 'c.jsonl'), [
      base,
      { type: 'ai-title', aiTitle: 'AI' },
      { type: 'custom-title', customTitle: 'Mine' },
      { type: 'custom-title', customTitle: 'Mine 2' },
    ]);
    const titles = Object.fromEntries(collectClaude(options()).map((s) => [s.id, s.title]));
    expect(titles).toEqual({ a: 'Sum', b: 'AI', c: 'Mine 2' });
  });

  it('marks a missing working folder', () => {
    writeJsonl(join(dir(), 'x.jsonl'), [
      { type: 'user', cwd: '/does/not/exist', message: { content: 'hi' } },
    ]);
    expect(collectClaude(options())[0]?.cwdExists).toBe(false);
  });

  it('skips sessions without a conversation and broken lines', () => {
    mkdirSync(dir(), { recursive: true });
    writeFileSync(join(dir(), 'empty.jsonl'), '{"type":"summary"\nnot json\n');
    writeFileSync(join(dir(), 'notes.txt'), 'x');
    expect(collectClaude(options())).toEqual([]);
  });

  it('finds a title at the end of a large file', () => {
    const big = Array.from({ length: 3000 }, (_, i) => ({
      type: 'assistant',
      message: { content: [{ type: 'text', text: `line ${String(i)} ${'x'.repeat(100)}` }] },
    }));
    writeJsonl(join(dir(), 'big.jsonl'), [
      { type: 'user', cwd: home, message: { content: 'start' } },
      ...big,
      { type: 'custom-title', customTitle: 'Named at the end' },
    ]);
    expect(collectClaude(options())[0]?.title).toBe('Named at the end');
  });

  it('keeps pasted text as the prompt, but not command output', () => {
    writeJsonl(join(dir(), 'p.jsonl'), [
      { type: 'user', cwd: home, message: { content: '<command-name>/plugin</command-name>' } },
      {
        type: 'user',
        cwd: home,
        message: { content: '<local-command-stdout>ok</local-command-stdout>' },
      },
      {
        type: 'user',
        cwd: home,
        message: { content: '\n<pasted_content id="x">\nBuild an app</pasted_content>' },
      },
    ]);
    expect(collectClaude(options())[0]?.title).toBe('Build an app');
  });

  it('keeps a session whose first prompt is too long to read', () => {
    const file = join(dir(), 'long.jsonl');
    writeJsonl(file, [
      {
        type: 'user',
        cwd: home,
        message: { role: 'user', content: `Long prompt ${'y'.repeat(200_000)}` },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
    ]);
    const [found] = collectClaude(options());
    expect(found?.id).toBe('long');
    expect(found?.title.startsWith('Long prompt yyy')).toBe(true);
  });

  it('reads a title line that starts exactly at the start of the tail', () => {
    mkdirSync(dir(), { recursive: true });
    const file = join(dir(), 'edge.jsonl');
    const first = JSON.stringify({ type: 'user', cwd: home, message: { content: 'start' } });
    const title = JSON.stringify({ type: 'custom-title', customTitle: 'Edge title' });
    // Fill so that the title line starts exactly 256 KiB before the end of the file.
    const tailBytes = 256 * 1024;
    const target = 400 * 1024 - tailBytes - (first.length + 1) - 1; // bytes of the fill line
    const empty = JSON.stringify({ type: 'x', pad: '' }).length;
    const fill = JSON.stringify({ type: 'x', pad: 'z'.repeat(target - empty) });
    const rest = `${title}\n`.padEnd(tailBytes, ' ');
    writeFileSync(file, `${first}\n${fill}\n${rest}`);
    expect(Buffer.byteLength(`${first}\n${fill}\n`)).toBe(400 * 1024 - tailBytes);
    expect(collectClaude(options())[0]?.title).toBe('Edge title');
  });

  it('uses CLAUDE_CONFIG_DIR', () => {
    const other = join(home, 'other');
    writeJsonl(join(other, 'projects', 'p', 's.jsonl'), [
      { type: 'user', cwd: home, message: { content: 'x' } },
    ]);
    expect(collectClaude(options({ env: { CLAUDE_CONFIG_DIR: other } }))).toHaveLength(1);
  });
});

describe('collectPi', () => {
  const dir = (): string => join(home, '.pi', 'agent', 'sessions', '--workspace--');

  it('reads header, name and first prompt', () => {
    const file = join(dir(), '2026-12-01_abc.jsonl');
    writeJsonl(file, [
      { type: 'session', version: 3, id: 'abc', timestamp: '2026-12-01T09:00:00.000Z', cwd: home },
      {
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: 'Refactor auth' }] },
      },
      { type: 'session_info', name: 'Auth work' },
    ]);
    expect(collectPi(options())).toMatchObject([
      {
        agent: 'pi',
        id: 'abc',
        title: 'Auth work',
        cwd: home,
        cwdExists: true,
        createdAt: Date.parse('2026-12-01T09:00:00.000Z'),
        resumeArg: file,
      },
    ]);
  });

  it('falls back to the first prompt and skips files without header', () => {
    writeJsonl(join(dir(), 'a.jsonl'), [
      { type: 'session', id: 'a', cwd: '/x' },
      { type: 'message', message: { role: 'user', content: 'Hello pi' } },
    ]);
    writeJsonl(join(dir(), 'b.jsonl'), [{ type: 'message' }]);
    expect(collectPi(options()).map((s) => s.title)).toEqual(['Hello pi']);
  });
});

describe('opencode', () => {
  it('parses the session list (array, time object)', () => {
    const sessions = parseOpencodeSessions(
      JSON.stringify([
        {
          id: 'ses_1',
          title: 'Dark mode',
          directory: '/nope',
          time: { created: 1765000000000, updated: 1765100000000 },
        },
        { id: 'ses_2', updated: 1765200000, created: 1765000000 },
        { title: 'no id' },
      ]),
    );
    expect(sessions).toMatchObject([
      { id: 'ses_1', title: 'Dark mode', cwd: '/nope', cwdExists: false, updatedAt: 1765100000000 },
      { id: 'ses_2', title: 'ses_2', updatedAt: 1765200000000, createdAt: 1765000000000 },
    ]);
  });

  it('accepts an object with "sessions" and empty output', () => {
    expect(parseOpencodeSessions('{"sessions":[{"id":"x"}]}')).toHaveLength(1);
    expect(parseOpencodeSessions('  ')).toEqual([]);
  });

  it('runs "opencode session list" only if opencode is installed', () => {
    const calls: string[][] = [];
    const run = (command: string, args: string[]): string => {
      calls.push([command, ...args]);
      return '[{"id":"s1","title":"T"}]';
    };
    expect(collectOpencode(options({ run, env: { PATH: '' } }))).toEqual([]);
    expect(calls).toEqual([]);

    const binary = join(home, '.opencode', 'bin', 'opencode');
    mkdirSync(join(binary, '..'), { recursive: true });
    writeFileSync(binary, '');
    expect(collectOpencode(options({ run }))).toHaveLength(1);
    expect(calls[0]).toEqual([
      binary,
      'session',
      'list',
      '--format',
      'json',
      '--max-count',
      '1000',
    ]);
  });
});

describe('collectSessions', () => {
  it('reports an error of one agent and keeps the others', () => {
    writeJsonl(join(home, '.claude', 'projects', 'p', 's.jsonl'), [
      { type: 'user', cwd: home, message: { content: 'x' } },
    ]);
    const binary = join(home, '.opencode', 'bin', 'opencode');
    mkdirSync(join(binary, '..'), { recursive: true });
    writeFileSync(binary, '');
    const result = collectSessions(
      options({
        run: () => {
          throw new Error('server down');
        },
      }),
    );
    expect(result.sessions.map((s) => s.agent)).toEqual(['claude']);
    expect(result.errors).toEqual([{ agent: 'opencode', message: 'server down' }]);
  });
});

describe('collector bundle', () => {
  // Built here with the options of esbuild.mjs, so the test does not need "npm run build" first.
  it('runs with "node -" and prints JSON', () => {
    writeJsonl(join(home, '.claude', 'projects', 'p', 's.jsonl'), [
      { type: 'user', cwd: home, message: { content: 'From the bundle' } },
    ]);
    const script = buildSync({
      entryPoints: [join(__dirname, '..', 'src', 'sessions', 'collectorMain.ts')],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      target: 'node20',
      write: false,
    }).outputFiles[0]?.text;
    const output = execFileSync(process.execPath, ['-'], {
      input: script,
      cwd: home,
      // os.homedir() reads HOME on Linux and macOS, but USERPROFILE on Windows.
      env: { HOME: home, USERPROFILE: home, PATH: '' },
      encoding: 'utf8',
    });
    const result = JSON.parse(output) as CollectResult;
    expect(result.sessions.map((s) => s.title)).toEqual(['From the bundle']);
    expect(result.errors).toEqual([]);
  });
});

describe('helpers', () => {
  it('promptText ignores tool results and tags', () => {
    expect(promptText([{ type: 'tool_result', content: 'x' }])).toBeUndefined();
    expect(promptText('<local-command-stdout>x')).toBeUndefined();
    expect(
      promptText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]),
    ).toBe('a b');
  });
  it('salvagePrompt reads a cut user line', () => {
    expect(
      salvagePrompt('{"a":1}\n{"type":"user","message":{"content":"Hello \\"you\\" \\u00e4\\u00'),
    ).toBe('Hello "you" ä');
    expect(salvagePrompt('{"type":"user","isMeta":true,"message":{"content":"x')).toBeUndefined();
    expect(salvagePrompt('{"type":"assistant","message":{"content":"x')).toBeUndefined();
  });
  it('timeValue reads ISO strings, seconds and milliseconds', () => {
    expect(timeValue('2026-01-01T00:00:00Z')).toBe(Date.parse('2026-01-01T00:00:00Z'));
    expect(timeValue(1765000000)).toBe(1765000000000);
    expect(timeValue(1765000000000)).toBe(1765000000000);
    expect(timeValue('nope')).toBeUndefined();
    expect(timeValue(-1)).toBeUndefined();
  });
  it('parseLines skips broken lines', () => {
    expect(parseLines('{"a":1}\n{broken\n\n[1]')).toEqual([{ a: 1 }, [1]]);
  });
});
