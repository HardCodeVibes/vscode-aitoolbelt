// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The bridge script in the container (bundled to dist/bridge.js, copied to
 * /workspace/.aitools/bridge/mcp.js). The agents start it as their MCP server "vscode-aitools"
 * (stdio).
 *
 * It knows no tools itself: it gets the tool list from the live VS Code window and forwards
 * every call there. When the window offers other tools, it sends "tools/list_changed".
 *
 * `node mcp.js remove-opencode-entry [name...]` removes the bridge from the opencode config
 * instead (default: the current and the old names).
 */

import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { ALL_MCP_SERVER_NAMES, REMOVE_OPENCODE_ARG, removeOpencodeEntry } from './agentConfig';
import {
  BRIDGE_PROTOCOL,
  MAX_BODY_BYTES,
  MCP_SERVER_NAME,
  REGISTRATION_PREFIX,
  liveRegistrations,
  parseRegistration,
  shouldNotifyToolsChanged,
  type ToolsChangeState,
  type BridgeToolDefinition,
  type CallRequest,
  type CallResponse,
  type Registration,
  type ToolsResponse,
} from './protocol';
import { UPDATE_BOARD_TOOL } from '../boards/tools';
import { SUBMIT_WORKFLOW_TOOL } from '../workflows/agent/tools';
import { BRIDGE_TOOLS, toolsHash } from './tools';

const VERSION = '1';
const POLL_MS = 5_000;
const TOOLS_TIMEOUT_MS = 5_000;
const CALL_TIMEOUT_MS = 30_000;
const NO_WINDOW =
  'No VS Code window has this coding environment open. Ask the user to open the folder of the coding environment in VS Code (the folder with docker-compose.yaml), and to check that the setting "aitoolbelt.bridge.enabled" is on.';

/** What to do when a call is too large. For other tools, shorter texts are the answer. */
const TOO_LARGE: ReadonlyMap<string, string> = new Map([
  [
    // Up to 50 operations: each text can be short enough on its own.
    UPDATE_BOARD_TOOL.name,
    'The request is too large: a call has at most 64 KB. Send fewer operations in one call.',
  ],
  [
    SUBMIT_WORKFLOW_TOOL.name,
    'The workflow is too large: a call has at most 64 KB. Write it into the file yourself. The user reviews it before its first run.',
  ],
]);

/** Folder of this script: the registrations of the windows are next to it. */
const bridgeDir = __dirname;
const host = process.env['AITOOLBELT_BRIDGE_HOST'] ?? 'host.docker.internal';

function readRegistrations(): Registration[] {
  let names: string[];
  try {
    names = fs.readdirSync(bridgeDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.startsWith(REGISTRATION_PREFIX) && name.endsWith('.json'))
    .map((name) => {
      try {
        return parseRegistration(fs.readFileSync(path.join(bridgeDir, name), 'utf8'));
      } catch {
        return undefined;
      }
    })
    .filter((r): r is Registration => r !== undefined);
}

/** Live windows, the one that had the focus last first. */
function liveWindows(): Registration[] {
  return liveRegistrations(readRegistrations(), Date.now());
}

/** The window is gone (closed, reloaded) or the port now belongs to another program. */
class WindowGoneError extends Error {}

function request<T>(
  registration: Registration,
  method: 'GET' | 'POST',
  urlPath: string,
  timeoutMs: number,
  body?: unknown,
): Promise<T> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise<T>((resolve, reject) => {
    const req = http.request(
      {
        host,
        port: registration.port,
        method,
        path: urlPath,
        timeout: timeoutMs,
        headers: {
          Authorization: `Bearer ${registration.token}`,
          ...(data === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          if (res.statusCode === 401) {
            reject(new WindowGoneError('The VS Code window does not know this token.'));
            return;
          }
          if (res.statusCode !== 200) {
            reject(new Error(`The VS Code window answered with HTTP ${String(res.statusCode)}.`));
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
          } catch {
            reject(new Error('The VS Code window sent an answer that is not JSON.'));
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('The VS Code window did not answer in time.'));
    });
    req.on('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'ECONNREFUSED'
          ? new WindowGoneError('The VS Code window is closed.')
          : error,
      );
    });
    req.end(data);
  });
}

/** Tools of the live window; the tools of this script when there is no window. */
async function currentTools(): Promise<{ tools: BridgeToolDefinition[]; hash: string }> {
  for (const registration of liveWindows()) {
    try {
      const answer = await request<ToolsResponse>(
        registration,
        'GET',
        '/v1/tools',
        TOOLS_TIMEOUT_MS,
      );
      if (answer.protocol === BRIDGE_PROTOCOL && Array.isArray(answer.tools)) {
        return { tools: answer.tools, hash: registration.toolsHash };
      }
    } catch {
      // Try the next window.
    }
  }
  return { tools: [...BRIDGE_TOOLS], hash: toolsHash(BRIDGE_TOOLS) };
}

async function callTool(call: CallRequest): Promise<CallResponse> {
  // The window would only answer "HTTP 413", and the agent would not know what to do.
  if (Buffer.byteLength(JSON.stringify(call)) > MAX_BODY_BYTES) {
    const text = TOO_LARGE.get(call.name) ?? 'The request is too large. Send shorter texts.';
    return { isError: true, text };
  }
  const windows = liveWindows();
  let lastError: unknown;
  for (const registration of windows) {
    try {
      return await request<CallResponse>(registration, 'POST', '/v1/call', CALL_TIMEOUT_MS, call);
    } catch (error) {
      lastError = error;
      // Only a window that is gone is skipped. Other errors (for example a timeout) may mean
      // that the tool ran, so it must not run a second time in another window.
      if (!(error instanceof WindowGoneError)) {
        break;
      }
    }
  }
  if (lastError === undefined || lastError instanceof WindowGoneError) {
    return { isError: true, text: NO_WINDOW };
  }
  const reason = lastError instanceof Error ? lastError.message : 'unknown error';
  // The update may still run, and a second "add" or "comment" would make duplicates.
  const text = `Could not reach VS Code: ${reason}`;
  const note =
    'The change may be saved. Read the board with vscode_get_board before you send it again.';
  return {
    isError: true,
    text: call.name === UPDATE_BOARD_TOOL.name ? `${text.replace(/\.$/, '')}. ${note}` : text,
  };
}

async function runServer(): Promise<void> {
  // The low-level server: the tools come from the window as JSON schemas, so they cannot be
  // registered with the high-level `registerTool` (which needs zod schemas).
  const { server } = new McpServer(
    { name: MCP_SERVER_NAME, version: VERSION },
    { capabilities: { tools: { listChanged: true } } },
  );
  let sentHash: string | undefined;
  const changeState: ToolsChangeState = {
    lastWindowHash: undefined,
    notified: new Set<string>(),
    lastNotifyAt: 0,
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const { tools, hash } = await currentTools();
    sentHash = hash;
    return { tools };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const client = server.getClientVersion()?.name;
    const result = await callTool({
      name: req.params.name,
      arguments: req.params.arguments ?? {},
      ...(client === undefined ? {} : { client }),
    });
    return { content: [{ type: 'text', text: result.text }], isError: result.isError };
  });

  // New tools after an update of the extension: tell the agent (if it listed tools before).
  // shouldNotifyToolsChanged keeps this from looping (once per hash, once per minute).
  const timer = setInterval(() => {
    // No live window: nothing new to tell. The fallback tools are not a change.
    const hash = liveWindows()[0]?.toolsHash;
    if (hash !== undefined && shouldNotifyToolsChanged(changeState, hash, sentHash, Date.now())) {
      sentHash = hash;
      void server.sendToolListChanged().catch(() => undefined);
    }
  }, POLL_MS);
  timer.unref();

  process.stdin.on('end', () => {
    process.exit(0);
  });
  await server.connect(new StdioServerTransport());
}

/** `node mcp.js remove-opencode-entry [name...]`: removes our entries from the opencode config. */
function removeFromOpencode(names: readonly string[]): number {
  const list = names.map((name) => `"${name}"`).join(', ');
  const configHome = process.env['XDG_CONFIG_HOME'] ?? path.join(os.homedir(), '.config');
  let code = 0;
  let removed = false;
  for (const name of ['opencode.json', 'opencode.jsonc']) {
    const file = path.join(configHome, 'opencode', name);
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const result = removeOpencodeEntry(text, names);
    if (result.error) {
      process.stderr.write(`${file}: ${result.error}\n`);
      code = 1;
    } else if (result.changed && result.text !== undefined) {
      fs.writeFileSync(file, result.text);
      process.stdout.write(`Removed MCP server ${list} from ${file}.\n`);
      removed = true;
    }
  }
  if (!removed && code === 0) {
    process.stdout.write(`No MCP server named ${list} in the opencode config.\n`);
  }
  return code;
}

if (process.argv[2] === REMOVE_OPENCODE_ARG) {
  const names = process.argv.slice(3);
  process.exitCode = removeFromOpencode(names.length > 0 ? names : ALL_MCP_SERVER_NAMES);
} else {
  runServer().catch((error: unknown) => {
    process.stderr.write(
      `AI ToolBelt bridge: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
}
