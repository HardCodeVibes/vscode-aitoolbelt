// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { buildSync } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () => {
  const fake = (
    await vi.importActual<typeof import('./helpers/boardVscode')>('./helpers/boardVscode')
  ).fakeVscode() as { window: object; workspace: object };
  const disposable = { dispose: (): void => undefined };
  // What the BridgeManager needs. The bridge is off, so it starts no server and no Docker.
  Object.assign(fake.window, {
    state: { focused: false },
    onDidChangeWindowState: () => disposable,
  });
  Object.defineProperties(fake.workspace, {
    onDidChangeConfiguration: { value: () => disposable },
    getConfiguration: { value: () => ({ get: () => false }) },
  });
  return fake;
});

// Only the build of esbuild can read a Markdown file.
vi.mock('../src/apps/agentTools', () => ({}));
vi.mock('../src/workflows/agent/workflowDocumentation.md', () => ({ default: '# The text' }));

import { BoardService } from '../src/boards/boardService';
import { MAX_READS_PER_HOUR, MAX_UPDATES_PER_HOUR } from '../src/bridge/callLimits';
import { LIMIT_TEXT } from '../src/boards/toolTexts';
import { BridgeManager } from '../src/bridge/bridgeManager';

import { createBridgeHandler, listen, type BridgeApi } from '../src/bridge/httpApi';
import {
  BRIDGE_PROTOCOL,
  type BridgeToolDefinition,
  type CallResponse,
  type Registration,
} from '../src/bridge/protocol';
import { BRIDGE_TOOLS, toolsHash } from '../src/bridge/tools';
import type { ProgressStore } from '../src/progress/store';
import { READ_LIMIT_TEXT, repeatedAnswerText } from '../src/workflows/agent/limitedRead';
import { SUGGESTIONS_KEY } from '../src/workflows/agent/suggestionStore';
import { Approvals } from '../src/workflows/approval';
import type { WorkflowParts } from '../src/workflows/workflowParts';
import { WorkflowService } from '../src/workflows/workflowService';
import { host, resetHost, uriOf } from './helpers/boardVscode';

let dir: string;
let script: string;
let server: { port: number; close: () => Promise<void> } | undefined;
let client: Client | undefined;
const calls: { environment: string; name: string; args: Record<string, unknown> }[] = [];
const clients: (string | undefined)[] = [];

beforeAll(() => {
  // Bundle the script like esbuild.mjs does, so the test needs no "npm run build".
  script =
    buildSync({
      entryPoints: [join(__dirname, '..', 'src', 'bridge', 'bridgeMain.ts')],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      target: 'node20',
      write: false,
    }).outputFiles[0]?.text ?? '';
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aitoolbelt-bridge-'));
  writeFileSync(join(dir, 'mcp.js'), script);
  calls.length = 0;
  clients.length = 0;
});

afterEach(async () => {
  await client?.close();
  client = undefined;
  await server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

afterAll(() => undefined);

async function startWindow(
  tools: readonly BridgeToolDefinition[] = BRIDGE_TOOLS,
  override: Partial<BridgeApi> = {},
) {
  const api: BridgeApi = {
    resolveToken: (token) => (token === 'secret' ? 'env-1' : undefined),
    tools,
    callTool: (environment, name, args, client): Promise<CallResponse> => {
      calls.push({ environment, name, args });
      clients.push(client);
      return Promise.resolve({
        isError: false,
        text: `Opened ${String(args['path'])} in VS Code.`,
      });
    },
    ...override,
  };
  server = await listen(createBridgeHandler(api), ['127.0.0.1']);
  return server.port;
}

function register(
  port: number,
  extra: Partial<Registration> = {},
  file = 'window-test.json',
): void {
  const registration: Registration = {
    protocol: BRIDGE_PROTOCOL,
    port,
    token: 'secret',
    updatedAt: Date.now(),
    focusedAt: Date.now(),
    toolsHash: toolsHash(BRIDGE_TOOLS),
    ...extra,
  };
  writeFileSync(join(dir, file), JSON.stringify(registration));
}

async function connect(): Promise<Client> {
  client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(dir, 'mcp.js')],
      env: { AITOOLBELT_BRIDGE_HOST: '127.0.0.1', PATH: process.env['PATH'] ?? '' },
      stderr: 'pipe',
    }),
  );
  return client;
}

function request(port: number, options: http.RequestOptions): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, ...options }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('bridge script with a window', () => {
  it('lists the tools of the window and forwards a call', async () => {
    register(await startWindow());
    const mcp = await connect();
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name)).toEqual(BRIDGE_TOOLS.map((t) => t.name));
    expect(tools[0]?.inputSchema.required).toEqual(['path']);

    const result = await mcp.callTool({
      name: 'vscode_open_file',
      arguments: { path: '/workspace/README.md' },
    });
    expect(result.isError).toBe(false);
    expect(result.content).toEqual([
      { type: 'text', text: 'Opened /workspace/README.md in VS Code.' },
    ]);
    expect(calls).toEqual([
      { environment: 'env-1', name: 'vscode_open_file', args: { path: '/workspace/README.md' } },
    ]);
  }, 20_000);

  it('sends the name of the agent', async () => {
    register(await startWindow());
    const mcp = await connect();
    await mcp.callTool({ name: 'vscode_open_file', arguments: { path: '/workspace/a' } });
    expect(clients).toEqual(['test-agent']);
  }, 20_000);

  it('refuses a request over 64 KB before it is sent', async () => {
    register(await startWindow());
    const mcp = await connect();
    const result = await mcp.callTool({
      name: 'vscode_open_file',
      arguments: { path: 'ä'.repeat(33_000) },
    });
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'The request is too large. Send shorter texts.' }],
    });
    expect(calls).toEqual([]);
  }, 20_000);

  it('accepts calls of old scripts, without a name', async () => {
    const port = await startWindow();
    const body = JSON.stringify({ name: 'vscode_open_file', arguments: {} });
    const response = await fetch(`http://127.0.0.1:${port}/v1/call`, {
      method: 'POST',
      headers: { Authorization: 'Bearer secret' },
      body,
    });
    expect(response.status).toBe(200);
    expect(clients).toEqual([undefined]);
  });

  it('tells the agent when the window offers other tools', async () => {
    const port = await startWindow();
    register(port);
    const mcp = await connect();
    await mcp.listTools();
    const changed = new Promise<void>((resolve) => {
      mcp.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        resolve();
      });
    });
    register(port, { toolsHash: 'new-tools' });
    await changed;
  }, 20_000);
});

describe('board tools behind the bridge', () => {
  const board = '/workspace/.aitools/boards/shop.ai-board';
  let manager: BridgeManager;
  let boards: BoardService;
  let workflows: WorkflowService;
  let folder: string;
  const suggestionUpdate = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    resetHost();
    suggestionUpdate.mockClear();
    folder = join(dir, 'env');
    mkdirSync(join(folder, 'workspace', '.aitools'), { recursive: true });
    writeFileSync(join(folder, 'docker-compose.yaml'), '');
    host.progress.folders = [{ uri: uriOf(folder), name: 'env' }];
    boards = new BoardService();
    workflows = new WorkflowService(new Approvals({} as vscode.Memento));
    const context = {
      workspaceState: { get: () => undefined, update: suggestionUpdate },
    } as unknown as vscode.ExtensionContext;
    manager = new BridgeManager(context, undefined as unknown as ProgressStore, boards, {
      context,
      service: workflows,
    } as unknown as WorkflowParts);
    manager.update([uriOf(folder) as unknown as vscode.Uri]);
  });

  afterEach(() => {
    manager.dispose();
    boards.dispose();
    workflows.dispose();
  });

  async function agent(): Promise<(name: string, args: object) => Promise<string>> {
    const environment = uriOf(folder).toString();
    register(
      await startWindow(BRIDGE_TOOLS, {
        // callTool is private: the window server is the only other caller.
        callTool: (_environment, name, args, client) =>
          manager['callTool'](environment, name, args, client),
      }),
    );
    const mcp = await connect();
    return async (name: string, args: object) => {
      const result = await mcp.callTool({ name, arguments: args as Record<string, unknown> });
      return (result.content as { text: string }[])[0]?.text ?? '';
    };
  }

  it('keeps the counts of an environment that goes away and comes back', async () => {
    const uri = uriOf(folder) as unknown as vscode.Uri;
    const update = async (): Promise<string> =>
      (await manager['callTool'](uri.toString(), 'vscode_update_board', {}, undefined)).text;
    for (let call = 0; call < MAX_UPDATES_PER_HOUR; call++) {
      expect(await update()).not.toBe(LIMIT_TEXT);
    }
    expect(await update()).toBe(LIMIT_TEXT);
    // The container can rename "workspace/.aitools" and back.
    manager.update([]);
    manager.update([uri]);
    expect(await update()).toBe(LIMIT_TEXT);
  });

  it.each(['vscode_submit_to_clipboard', 'vscode_get_supported_languages', 'vscode_open_editor'])(
    'knows the tool %s',
    async (name) => {
      const answer = await manager['callTool'](uriOf(folder).toString(), name, { x: 1 }, undefined);
      expect(answer).toEqual({ isError: true, text: 'Unknown argument: x.' });
    },
  );

  it('creates, lists and reads a board', async () => {
    const tool = await agent();
    const created = await tool('vscode_update_board', {
      path: board,
      create: true,
      operations: [
        { op: 'board', title: 'Shop' },
        { op: 'add', type: 'task', title: 'Write tests' },
      ],
    });
    expect(created).toContain('Saved. Added: #1');
    expect(existsSync(join(folder, 'workspace', '.aitools', 'boards', 'shop.ai-board'))).toBe(true);
    expect(await tool('vscode_list_boards', {})).toContain(`${board} "Shop" 1 card`);
    expect(await tool('vscode_get_board', { path: board })).toContain('"Write tests"');
    expect(await tool('vscode_get_board_cards', { path: board, ids: [1] })).toContain(
      'by Agent (agent)',
    );
  }, 20_000);

  it('says to send fewer operations when a call is too large', async () => {
    const tool = await agent();
    const description = 'x'.repeat(2000);
    const operations = Array.from({ length: 50 }, () => ({
      op: 'add',
      type: 'task',
      title: 'Long',
      description,
    }));
    const answer = await tool('vscode_update_board', { path: board, operations });
    expect(answer).toBe(
      'The request is too large: a call has at most 64 KB. Send fewer operations in one call.',
    );
  }, 20_000);

  it('says what to do with a workflow that is too large for a call', async () => {
    const tool = await agent();
    const answer = await tool('vscode_submit_workflow', {
      path: '/workspace/.aitools/api/shop.http-workflows',
      workflow: { id: 'big', title: 'Big', description: 'x'.repeat(70 * 1024), steps: [] },
    });
    expect(answer).toBe(
      'The workflow is too large: a call has at most 64 KB. Write it into the file yourself. The user reviews it before its first run.',
    );
  }, 20_000);

  it('stores a suggested workflow', async () => {
    const tool = await agent();
    const answer = await tool('vscode_submit_workflow', {
      path: '/workspace/.aitools/api/shop.http-workflows',
      workflow: { id: 'list', title: 'List', steps: [] },
    });
    expect(answer).toContain('Round: 1 of at most 20.');
    expect(suggestionUpdate).toHaveBeenCalledWith(SUGGESTIONS_KEY, expect.anything());
  }, 20_000);

  it('takes a run request, and names what is wrong with it', async () => {
    const tool = await agent();
    const answer = await tool('vscode_run_workflow', {
      path: '/workspace/.aitools/api/none.http-workflows',
      id: 'buy',
      reason: 'To check it.',
    });
    expect(answer).toContain('/workspace/.aitools/api/none.http-workflows does not exist');
  }, 20_000);

  it('reads only runs that an agent asked for', async () => {
    const tool = await agent();
    const answer = await tool('vscode_get_workflow_run', { requestId: 'none' });
    expect(answer).toContain('There is no run request "none".');
  }, 20_000);

  it('says that an update without an answer may be saved', async () => {
    register(
      await startWindow(BRIDGE_TOOLS, {
        // The connection breaks after the call arrived, like after the timeout.
        callTool: () => {
          void server?.close();
          server = undefined;
          return new Promise<CallResponse>(() => undefined);
        },
      }),
    );
    const mcp = await connect();
    const result = await mcp.callTool({ name: 'vscode_update_board', arguments: {} });
    const text = JSON.stringify(result.content);
    expect(result.isError).toBe(true);
    expect(text).toContain('The change may be saved.');
    expect(text).toContain('Read the board');
  }, 20_000);

  it('writes one period before the note about the change', async () => {
    register(
      await startWindow(BRIDGE_TOOLS, {
        // An answer that the server cannot send: it answers with HTTP 500.
        callTool: () => Promise.resolve({ isError: false, text: 1n as unknown as string }),
      }),
    );
    const mcp = await connect();
    const result = await mcp.callTool({ name: 'vscode_update_board', arguments: {} });
    expect(JSON.stringify(result.content)).toContain('HTTP 500. The change may be saved.');
  }, 20_000);

  it('keeps the counts of equal answers, also when the environment goes away', async () => {
    const environment = uriOf(folder).toString();
    const list = () => manager['callTool'](environment, 'vscode_list_boards', {}, undefined);
    await list();
    await list();
    await list();
    expect((await list()).text).toContain('Do not call this tool again');
    manager.update([uriOf(folder) as unknown as vscode.Uri]);
    expect((await list()).text).toContain('Do not call this tool again');
    manager.update([]);
    manager.update([uriOf(folder) as unknown as vscode.Uri]);
    expect((await list()).text).toContain('Do not call this tool again');
  });

  it('refuses the fourth same call for endpoints, but not another one', async () => {
    const endpoints = (args: Record<string, unknown>) =>
      manager['callTool'](uriOf(folder).toString(), 'vscode_get_api_endpoints', args, undefined);
    for (let call = 0; call < 3; call++) {
      expect((await endpoints({})).text).toContain('No OpenAPI file is known');
    }
    const { isError, text } = await endpoints({});
    expect(isError).toBe(true);
    expect(text).toMatch(/^You already got this answer 3 times\. Stop /);
    expect((await endpoints({ path: '/workspace/a.yaml' })).text).toContain('does not exist');
  });

  it.each([
    { name: 'vscode_get_workflows', text: 'There are no workflows', max: 3 },
    // Several subagents of one environment read it.
    { name: 'vscode_get_workflow_documentation', text: '# The text', max: 10 },
  ])('answers the same call of $name $max times, then refuses it', async ({ name, text, max }) => {
    const tool = (args: Record<string, unknown>) =>
      manager['callTool'](uriOf(folder).toString(), name, args, undefined);
    for (let call = 0; call < max; call++) {
      const answer = await tool({});
      expect(answer.isError).toBe(false);
      expect(answer.text).toContain(text);
    }
    expect(await tool({})).toEqual({ isError: true, text: repeatedAnswerText(max) });
    expect(repeatedAnswerText(max)).toContain(`this answer ${String(max)} times. Stop`);
    expect((await tool({ other: 1 })).text).toContain('unknown field: other');
  });

  it('refuses call 601 for endpoints in an hour, with a count of its own', async () => {
    const environment = uriOf(folder).toString();
    const endpoints = (name: string) =>
      manager['callTool'](environment, 'vscode_get_api_endpoints', { [name]: 1 }, undefined);
    for (let call = 1; call <= MAX_READS_PER_HOUR; call++) {
      expect((await endpoints('x' + String(call))).text).toMatch(
        /unknown field: .+ Correct it once, then stop and tell the user\.$/,
      );
    }
    expect(await endpoints('x')).toEqual({ isError: true, text: READ_LIMIT_TEXT });
    expect(READ_LIMIT_TEXT).toContain('Stop');
    const boardList = await manager['callTool'](environment, 'vscode_list_boards', {}, undefined);
    expect(boardList.isError).toBe(false);
  });
});

describe('bridge script with a closed window', () => {
  it('skips a closed window that had the focus last and uses the next one', async () => {
    const live = await startWindow();
    const closed = await listen(
      createBridgeHandler({
        resolveToken: () => undefined,
        tools: [],
        callTool: () => Promise.reject(new Error('no')),
      }),
      ['127.0.0.1'],
    );
    await closed.close();
    register(live, { focusedAt: Date.now() - 60_000 });
    register(closed.port, { focusedAt: Date.now() }, 'window-closed.json');
    const mcp = await connect();
    const result = await mcp.callTool({
      name: 'vscode_open_file',
      arguments: { path: '/workspace/a' },
    });
    expect(result.isError).toBe(false);
    expect(calls).toHaveLength(1);
  }, 20_000);
});

describe('bridge script without a window', () => {
  it('offers its own tools and answers calls with a clear error', async () => {
    const mcp = await connect();
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name)).toEqual(BRIDGE_TOOLS.map((t) => t.name));
    const result = await mcp.callTool({
      name: 'vscode_open_file',
      arguments: { path: '/workspace/a' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      'No VS Code window has this coding environment open',
    );
  }, 20_000);

  it('ignores an old registration of a closed window', async () => {
    register(await startWindow(), { updatedAt: Date.now() - 10 * 60_000 });
    const mcp = await connect();
    const result = await mcp.callTool({
      name: 'vscode_open_file',
      arguments: { path: '/workspace/a' },
    });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  }, 20_000);
});

describe('window server', () => {
  it('needs the token and refuses browsers', async () => {
    const port = await startWindow();
    expect(await request(port, { path: '/v1/tools' })).toBe(401);
    expect(
      await request(port, { path: '/v1/tools', headers: { Authorization: 'Bearer wrong' } }),
    ).toBe(401);
    expect(
      await request(port, {
        path: '/v1/tools',
        headers: { Authorization: 'Bearer secret', Origin: 'https://evil.example' },
      }),
    ).toBe(403);
    expect(
      await request(port, { path: '/v1/tools', headers: { Authorization: 'Bearer secret' } }),
    ).toBe(200);
    expect(
      await request(port, { path: '/other', headers: { Authorization: 'Bearer secret' } }),
    ).toBe(404);
  });

  it('refuses large requests', async () => {
    const port = await startWindow();
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/v1/call',
          headers: { Authorization: 'Bearer secret' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      req.end('x'.repeat(200 * 1024));
    });
    expect(status).toBe(413);
    expect(calls).toEqual([]);
  });
});
