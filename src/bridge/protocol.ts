// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Private protocol between a VS Code window and the bridge script (`mcp.js`) in the container.
 * Pure: no `vscode` import (bundled into the container script too).
 *
 * The agents speak MCP (stdio) with `mcp.js`. `mcp.js` speaks this small JSON API with the
 * window: `GET /v1/tools` and `POST /v1/call`, with `Authorization: Bearer <token>`.
 */

/** Change it only for changes that old `mcp.js` files cannot handle. */
export const BRIDGE_PROTOCOL = 1;

/** Name of the MCP server in the agent configs. */
export const MCP_SERVER_NAME = 'vscode-aitools';
/**
 * Other names of our server in agent configs. AI ToolBelt removes these entries, but only
 * when they start our bridge script.
 */
export const LEGACY_MCP_SERVER_NAMES: readonly string[] = ['vscode'];

/** Bridge folder, relative to the environment folder (host side). */
export const BRIDGE_FOLDER = ['workspace', '.aitools', 'bridge'] as const;
/** The bridge script in the container. */
export const CONTAINER_SCRIPT_PATH = '/workspace/.aitools/bridge/mcp.js';
export const SCRIPT_FILE = 'mcp.js';
export const REGISTRATION_PREFIX = 'window-';

/** Max size of the body of `POST /v1/call`. */
export const MAX_BODY_BYTES = 64 * 1024;

/** A window rewrites its registration this often. */
export const HEARTBEAT_MS = 30_000;
/** Older registrations belong to closed or hanging windows. */
export const REGISTRATION_MAX_AGE_MS = 90_000;

/** Content of `workspace/.aitools/bridge/window-<id>.json`. */
export interface Registration {
  protocol: number;
  /** Port of the window server on the machine of VS Code. */
  port: number;
  /** Secret for `Authorization: Bearer <token>`. One token per window and environment. */
  token: string;
  /** Last heartbeat, milliseconds since 1970. */
  updatedAt: number;
  /** Last time the window had the focus, milliseconds since 1970. */
  focusedAt: number;
  /** Hash of the tool list of the window (see `toolsHash`). */
  toolsHash: string;
}

export function parseRegistration(text: string): Registration | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof data !== 'object' || data === null) {
    return undefined;
  }
  const r = data as Record<string, unknown>;
  const port = r['port'];
  const valid =
    typeof r['protocol'] === 'number' &&
    typeof port === 'number' &&
    Number.isInteger(port) &&
    port > 0 &&
    port < 65536 &&
    typeof r['token'] === 'string' &&
    r['token'] !== '' &&
    typeof r['updatedAt'] === 'number' &&
    typeof r['focusedAt'] === 'number' &&
    typeof r['toolsHash'] === 'string';
  if (!valid) {
    return undefined;
  }
  return {
    protocol: r['protocol'] as number,
    port,
    token: r['token'] as string,
    updatedAt: r['updatedAt'] as number,
    focusedAt: r['focusedAt'] as number,
    toolsHash: r['toolsHash'] as string,
  };
}

/** Live windows of this protocol, the one that had the focus last first. */
export function liveRegistrations(
  registrations: readonly Registration[],
  now: number,
): Registration[] {
  return registrations
    .filter((r) => r.protocol === BRIDGE_PROTOCOL && now - r.updatedAt <= REGISTRATION_MAX_AGE_MS)
    .sort((a, b) => b.focusedAt - a.focusedAt || b.updatedAt - a.updatedAt);
}

/** The live window of this protocol that had the focus last. */
export function pickRegistration(
  registrations: readonly Registration[],
  now: number,
): Registration | undefined {
  return liveRegistrations(registrations, now)[0];
}

/** JSON schema of one tool parameter. */
export interface ToolProperty {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  enum?: readonly string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  /** Only for arrays. */
  minItems?: number;
  maxItems?: number;
  items?: ToolProperty;
  /** Only for objects. */
  properties?: Record<string, ToolProperty>;
  required?: string[];
  additionalProperties?: false;
}

/** An MCP tool as the window offers it. */
export interface BridgeToolDefinition {
  /** Always starts with "vscode_". */
  name: string;
  title: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, ToolProperty>;
    required: string[];
    additionalProperties: false;
  };
}

/** Answer of `GET /v1/tools`. */
export interface ToolsResponse {
  protocol: number;
  tools: BridgeToolDefinition[];
}

/** Body of `POST /v1/call`. */
export interface CallRequest {
  name: string;
  arguments: Record<string, unknown>;
  /** Client name of the agent, for example "claude-code". Old scripts do not send it. */
  client?: string;
}

/** Answer of `POST /v1/call`. */
export interface CallResponse {
  isError: boolean;
  text: string;
}

/** The script tells the agent about changed tools at most once per this time. */
export const TOOLS_NOTIFY_MIN_INTERVAL_MS = 60_000;

/** Memory of the script between two checks of the tool hash of the window. */
export interface ToolsChangeState {
  lastWindowHash: string | undefined;
  /** Hashes that were already announced. A hash is never announced twice. */
  notified: Set<string>;
  lastNotifyAt: number;
}

/**
 * Decides if the script sends "tools/list_changed". This must never become a loop: a hash is
 * announced once, and there is a pause between two messages. It changes `state`.
 */
export function shouldNotifyToolsChanged(
  state: ToolsChangeState,
  windowHash: string,
  sentHash: string | undefined,
  now: number,
): boolean {
  state.lastWindowHash = windowHash;
  if (sentHash === undefined || windowHash === sentHash) {
    return false;
  }
  if (state.notified.has(windowHash)) {
    return false;
  }
  if (state.notified.size > 0 && now - state.lastNotifyAt < TOOLS_NOTIFY_MIN_INTERVAL_MS) {
    return false;
  }
  state.notified.add(windowHash);
  state.lastNotifyAt = now;
  return true;
}
