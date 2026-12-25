// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Shows the replayed agent in a terminal. It has its own neutral look, not the one of a real agent. */

import * as path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { runDialog, type AgentIo, type AgentStep } from './agentDialog.ts';

const NAMES: Record<string, { label: string; client: string }> = {
  claude: { label: 'Claude Code', client: 'claude-code' },
  opencode: { label: 'opencode', client: 'opencode' },
  pi: { label: 'pi', client: 'pi' },
};

const ESC = '\x1b[';
const DIM = `${ESC}2m`;
const BOLD = `${ESC}1m`;
const BLUE = `${ESC}94m`;
const GREEN = `${ESC}92m`;
const OFF = `${ESC}0m`;
const PASTE_START = `${ESC}200~`;
const PASTE_END = `${ESC}201~`;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const print = (text: string): void => {
  process.stdout.write(text.replaceAll('\n', '\r\n'));
};

/** Reads keys and pastes, shows them, and gives a text for each Enter. */
function readInput(): () => Promise<string> {
  const sent: string[] = [];
  const waiting: ((text: string) => void)[] = [];
  let line = '';
  let buffer = '';
  const submit = (): void => {
    const text = line;
    line = '';
    print('\n\n');
    const next = waiting.shift();
    if (next) {
      next(text);
    } else {
      sent.push(text);
    }
  };
  process.stdin.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    while (buffer !== '') {
      if (buffer.startsWith(PASTE_START)) {
        const end = buffer.indexOf(PASTE_END);
        if (end < 0) {
          return; // the end of the paste is not here yet
        }
        const text = buffer.slice(PASTE_START.length, end).replaceAll('\r', '\n');
        line += text;
        print(text.replaceAll('\n', '\n  '));
        buffer = buffer.slice(end + PASTE_END.length);
      } else if (buffer.startsWith('\x1b')) {
        buffer = ''; // other keys, and answers of the terminal
      } else {
        const key = buffer.charAt(0);
        buffer = buffer.slice(1);
        if (key === '\r') {
          submit();
        } else if (key >= ' ') {
          line += key;
          print(key);
        }
      }
    }
  });
  return () => {
    print(`${BLUE}›${OFF} ${line}`);
    const ready = sent.shift();
    return ready === undefined
      ? new Promise((resolve) => waiting.push(resolve))
      : Promise.resolve(ready);
  };
}

/** The first text of the arguments, for example a path or a title. */
function shortArguments(args: Record<string, unknown>): string {
  const first = Object.values(args).find((value) => typeof value === 'string' && value !== '$id');
  return typeof first === 'string' ? first : '';
}

export async function runAgent(command: string, steps: readonly AgentStep[]): Promise<void> {
  const { label, client } = NAMES[command] ?? { label: command, client: command };
  process.stdin.setRawMode(true);
  // Bracketed paste, like all three agents.
  print(`${ESC}?2004h${BOLD}${label}${OFF} ${DIM}/workspace${OFF}\n\n`);

  const mcp = new Client({ name: client, version: '1.0.0' });
  let connected: Promise<void> | undefined;
  const io: AgentIo = {
    input: readInput(),
    pause: wait,
    async say(text) {
      print(`${GREEN}●${OFF} `);
      for (const word of text.split(/(?<= )/)) {
        print(word.replaceAll('\n', '\n  '));
        await wait(28);
      }
      print('\n\n');
      await wait(200);
    },
    async showCall(name, args) {
      print(`${BLUE}●${OFF} ${BOLD}${name}${OFF} ${DIM}${shortArguments(args)}${OFF}\n\n`);
      await wait(300);
    },
    async callTool(name, args) {
      connected ??= mcp.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [path.resolve('workspace', '.aitools', 'bridge', 'mcp.js')],
          env: { AITOOLBELT_BRIDGE_HOST: '127.0.0.1' },
          stderr: 'ignore',
        }),
      );
      await connected;
      const result = await mcp.callTool({ name, arguments: args });
      const [content] = result.content as { type: string; text?: string }[];
      return { text: content?.text ?? '', isError: result.isError === true };
    },
  };
  await runDialog(steps, io);
  // The agent stays open and waits for the user.
  await io.input();
}
