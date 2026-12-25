// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { buildSync } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createBridgeHandler, listen, type BridgeApi } from '../src/bridge/httpApi';
import {
  BRIDGE_PROTOCOL,
  type BridgeToolDefinition,
  type CallResponse,
  type Registration,
} from '../src/bridge/protocol';
import { BRIDGE_TOOLS, toolsHash } from '../src/bridge/tools';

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

async function startWindow(tools: readonly BridgeToolDefinition[] = BRIDGE_TOOLS) {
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
