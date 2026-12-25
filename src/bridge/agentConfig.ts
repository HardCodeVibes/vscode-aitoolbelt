// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * How the bridge is added to and removed from the config of each agent in the container.
 * Pure: no `vscode` import (the opencode part also runs in the container, in `mcp.js`).
 */

import { CONTAINER_SCRIPT_PATH, LEGACY_MCP_SERVER_NAMES, MCP_SERVER_NAME } from './protocol';

export type BridgeAgentId = 'claude' | 'opencode' | 'pi';

const SCRIPT_COMMAND = ['node', CONTAINER_SCRIPT_PATH];
export const REMOVE_OPENCODE_ARG = 'remove-opencode-entry';

/** `pi mcp` exists since pi 0.99.0. */
export const PI_MIN_MCP_VERSION = '0.99.0';

/** All names of our MCP server: the current one first, then the old ones. */
export const ALL_MCP_SERVER_NAMES: readonly string[] = [
  MCP_SERVER_NAME,
  ...LEGACY_MCP_SERVER_NAMES,
];

/** Command (in the container) that adds or replaces the MCP server "vscode-aitools". */
export function bridgeAddArgs(agent: BridgeAgentId): string[] {
  switch (agent) {
    case 'claude':
      return ['claude', 'mcp', 'add', '--scope', 'user', MCP_SERVER_NAME, '--', ...SCRIPT_COMMAND];
    case 'opencode':
      return ['opencode', 'mcp', 'add', MCP_SERVER_NAME, '--global', '--', ...SCRIPT_COMMAND];
    case 'pi':
      return ['pi', 'mcp', 'add', MCP_SERVER_NAME, '--', ...SCRIPT_COMMAND];
  }
}

/**
 * Command (in the container) that removes the MCP server `name` (default: the current name).
 * opencode has no remove command, so `mcp.js` removes only our entries from the opencode config
 * itself; without `name`, it removes the current and the old names.
 */
export function bridgeRemoveArgs(agent: BridgeAgentId, name?: string): string[] {
  switch (agent) {
    case 'claude':
      return ['claude', 'mcp', 'remove', '--scope', 'user', name ?? MCP_SERVER_NAME];
    case 'opencode':
      return [...SCRIPT_COMMAND, REMOVE_OPENCODE_ARG, ...(name === undefined ? [] : [name])];
    case 'pi':
      return ['pi', 'mcp', 'remove', name ?? MCP_SERVER_NAME];
  }
}

/**
 * Command (in the container) that shows the MCP server `name`, so we can check that it is ours
 * before we remove it. Undefined for opencode: `mcp.js` checks the entry itself.
 */
export function bridgeShowArgs(agent: BridgeAgentId, name: string): string[] | undefined {
  switch (agent) {
    case 'claude':
      return ['claude', 'mcp', 'get', name];
    case 'opencode':
      return undefined;
    case 'pi':
      return ['pi', 'mcp', 'list', '--json'];
  }
}

/**
 * Reads the output of `bridgeShowArgs`: true only if the global (user) entry `name` starts
 * our bridge script. Entries of the user with the same name are never ours.
 */
export function isOurServer(agent: BridgeAgentId, name: string, output: string): boolean {
  switch (agent) {
    case 'claude':
      return (
        output.includes(`${name}:`) &&
        /scope:\s*user/i.test(output) &&
        output.includes(CONTAINER_SCRIPT_PATH)
      );
    case 'opencode':
      return false;
    case 'pi':
      return isOurPiServer(name, output);
  }
}

function isOurPiServer(name: string, output: string): boolean {
  const start = output.indexOf('{');
  if (start < 0) {
    return false;
  }
  let data: unknown;
  try {
    data = JSON.parse(output.slice(start));
  } catch {
    return false;
  }
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const servers = (data as Record<string, unknown>)['servers'];
  if (!Array.isArray(servers)) {
    return false;
  }
  return servers.some((value: unknown) => {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const server = value as Record<string, unknown>;
    const transport = server['transport'];
    return (
      server['name'] === name &&
      server['scope'] === 'global' &&
      typeof transport === 'string' &&
      transport.includes(CONTAINER_SCRIPT_PATH)
    );
  });
}

/** Claude Code says "already exists" (exit 1) when the entry is there: that is fine. */
export function isAddOk(
  agent: BridgeAgentId,
  exitCode: number | undefined,
  output: string,
): boolean {
  return exitCode === 0 || (agent === 'claude' && /already exists/i.test(output));
}

/** "No MCP server named ..." means: nothing to remove, which is fine. */
export function isRemoveOk(
  _agent: BridgeAgentId,
  exitCode: number | undefined,
  output: string,
): boolean {
  return exitCode === 0 || /no (global )?mcp server named/i.test(output);
}

/** Can this agent (in this version) use MCP servers? */
export function supportsMcp(agent: BridgeAgentId, version: string | undefined): boolean {
  if (agent !== 'pi') {
    return true;
  }
  if (version === undefined) {
    return false;
  }
  const [a, b, c] = version.split('.').map((n) => Number.parseInt(n, 10));
  const [x, y, z] = PI_MIN_MCP_VERSION.split('.').map(Number);
  const current = [a ?? 0, b ?? 0, c ?? 0];
  const minimum = [x ?? 0, y ?? 0, z ?? 0];
  for (let i = 0; i < 3; i++) {
    const diff = (current[i] ?? 0) - (minimum[i] ?? 0);
    if (diff !== 0) {
      return diff > 0;
    }
  }
  return true;
}

function isOurEntry(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const command = (value as Record<string, unknown>)['command'];
  return Array.isArray(command) && command.includes(CONTAINER_SCRIPT_PATH);
}

/**
 * Removes our entries `names` from an opencode config (`mcp.servers.<name>` or `mcp.<name>`).
 * Only plain JSON; entries with another command are kept.
 */
export function removeOpencodeEntry(
  text: string,
  names: readonly string[] = ALL_MCP_SERVER_NAMES,
): {
  changed: boolean;
  text?: string;
  error?: string;
} {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // Comments (JSONC) are fine as long as our entry is not in the file.
    if (!text.includes(CONTAINER_SCRIPT_PATH)) {
      return { changed: false };
    }
    return {
      changed: false,
      error: `The opencode config is not plain JSON. Remove "${names.join('", "')}" by hand.`,
    };
  }
  if (typeof data !== 'object' || data === null) {
    return { changed: false };
  }
  const mcp = (data as Record<string, unknown>)['mcp'];
  if (typeof mcp !== 'object' || mcp === null) {
    return { changed: false };
  }
  const mcpRecord = mcp as Record<string, unknown>;
  const servers = mcpRecord['servers'];
  let changed = false;
  if (typeof servers === 'object' && servers !== null) {
    const serversRecord = servers as Record<string, unknown>;
    const ours = names.filter((name) => isOurEntry(serversRecord[name]));
    if (ours.length > 0) {
      mcpRecord['servers'] = Object.fromEntries(
        Object.entries(serversRecord).filter(([name]) => !ours.includes(name)),
      );
      changed = true;
    }
  }
  const ours = names.filter((name) => isOurEntry(mcpRecord[name]));
  if (ours.length > 0) {
    (data as Record<string, unknown>)['mcp'] = Object.fromEntries(
      Object.entries(mcpRecord).filter(([name]) => !ours.includes(name)),
    );
    changed = true;
  }
  return changed ? { changed, text: `${JSON.stringify(data, null, 2)}\n` } : { changed };
}
