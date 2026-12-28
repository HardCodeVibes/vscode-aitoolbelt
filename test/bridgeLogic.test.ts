// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  bridgeAddArgs,
  bridgeRemoveArgs,
  bridgeShowArgs,
  isAddOk,
  isOurServer,
  isRemoveOk,
  removeOpencodeEntry,
  supportsMcp,
} from '../src/bridge/agentConfig';
import { chooseBindAddresses } from '../src/bridge/bindAddress';
import {
  BRIDGE_PROTOCOL,
  LEGACY_MCP_SERVER_NAMES,
  MCP_SERVER_NAME,
  REGISTRATION_MAX_AGE_MS,
  TOOLS_NOTIFY_MIN_INTERVAL_MS,
  parseRegistration,
  shouldNotifyToolsChanged,
  type ToolsChangeState,
  liveRegistrations,
  pickRegistration,
  type Registration,
} from '../src/bridge/protocol';
import {
  BRIDGE_TOOLS,
  GET_APP_DOCUMENTATION_TOOL,
  GET_APP_REVIEW_TOOL,
  MAX_SUBMIT_MESSAGE_LENGTH,
  OPEN_FILE_TOOL,
  SUBMIT_APP_TOOL,
  isInsideFolder,
  isMarkdownPath,
  parseGetAppReviewArgs,
  parseOpenFileArgs,
  parseSubmitAppArgs,
  toolsHash,
  toWorkspaceParts,
} from '../src/bridge/tools';

const NOW = 1_800_000_000_000;

function reg(extra: Partial<Registration> = {}): Registration {
  return {
    protocol: BRIDGE_PROTOCOL,
    port: 4000,
    token: 't',
    updatedAt: NOW - 1000,
    focusedAt: NOW - 5000,
    toolsHash: 'h',
    ...extra,
  };
}

describe('registration', () => {
  it('parses a valid file and rejects broken ones', () => {
    expect(parseRegistration(JSON.stringify(reg()))).toEqual(reg());
    expect(parseRegistration('{oops')).toBeUndefined();
    expect(parseRegistration(JSON.stringify({ ...reg(), port: 'x' }))).toBeUndefined();
    expect(parseRegistration(JSON.stringify({ ...reg(), port: 70000 }))).toBeUndefined();
    expect(parseRegistration(JSON.stringify({ ...reg(), token: '' }))).toBeUndefined();
  });

  it('picks the fresh window that had the focus last', () => {
    const a = reg({ port: 1, focusedAt: NOW - 100 });
    const b = reg({ port: 2, focusedAt: NOW - 50 });
    const stale = reg({ port: 3, focusedAt: NOW, updatedAt: NOW - REGISTRATION_MAX_AGE_MS - 1 });
    const other = reg({ port: 4, focusedAt: NOW, protocol: 99 });
    expect(pickRegistration([a, stale, b, other], NOW)?.port).toBe(2);
    expect(pickRegistration([stale], NOW)).toBeUndefined();
    expect(pickRegistration([], NOW)).toBeUndefined();
    expect(liveRegistrations([a, stale, b, other], NOW).map((r) => r.port)).toEqual([2, 1]);
  });
});

describe('tool vscode_open_file', () => {
  it('is defined fully, with the vscode_ prefix and an example', () => {
    for (const tool of BRIDGE_TOOLS) {
      expect(tool.name).toMatch(/^vscode_[a-z0-9_]+$/);
      expect(tool.description).toContain('Example');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      for (const property of Object.values(tool.inputSchema.properties)) {
        expect(property.description.length).toBeGreaterThan(20);
      }
    }
    expect(OPEN_FILE_TOOL.inputSchema.required).toEqual(['path']);
  });

  it('has a stable hash that changes with the tools', () => {
    expect(toolsHash(BRIDGE_TOOLS)).toBe(toolsHash(BRIDGE_TOOLS));
    expect(toolsHash([])).not.toBe(toolsHash(BRIDGE_TOOLS));
  });

  it('checks the arguments', () => {
    expect(parseOpenFileArgs({ path: '/workspace/a.ts' })).toEqual({
      ok: true,
      value: { path: '/workspace/a.ts' },
    });
    expect(parseOpenFileArgs({ path: '/workspace/a.ts', line: 3, column: 2 })).toEqual({
      ok: true,
      value: { path: '/workspace/a.ts', line: 3, column: 2 },
    });
    for (const bad of [
      undefined,
      {},
      { path: 3 },
      { path: '/workspace/a', line: 0 },
      { path: '/workspace/a', line: 1.5 },
      { path: '/workspace/a', column: 2 },
      { path: '/workspace/a', extra: true },
    ]) {
      expect(parseOpenFileArgs(bad).ok).toBe(false);
    }
  });

  it.each([
    ['/workspace/src/app.ts', ['src', 'app.ts']],
    ['/workspace/./src//app.ts', ['src', 'app.ts']],
    ['/workspace/a/../b.md', ['b.md']],
    ['/workspace/..cache/x.md', ['..cache', 'x.md']],
  ])('maps %s', (path, parts) => {
    expect(toWorkspaceParts(path)).toEqual({ ok: true, parts });
  });

  it.each([
    'src/app.ts',
    '/workspace',
    '/workspace/',
    '/workspace/../etc/passwd',
    '/workspace2/a',
    '/home/node/.claude.json',
    'C:\\workspace\\a',
    '/workspace/..\\..\\secret.txt',
    '/workspace/a\\b.txt',
    '/workspace/c:/x',
    '/workspace/a\u0000b',
  ])('rejects %s', (path) => {
    expect(toWorkspaceParts(path).ok).toBe(false);
  });

  it('knows Markdown files', () => {
    expect(isMarkdownPath('/workspace/README.md')).toBe(true);
    expect(isMarkdownPath('/workspace/docs/x.MARKDOWN')).toBe(true);
    expect(isMarkdownPath('/workspace/a.mdx')).toBe(false);
  });
});

describe('app tools', () => {
  it('tool definitions have vscode_ names, examples and full parameter texts', () => {
    expect(BRIDGE_TOOLS.map((t) => t.name)).toEqual([
      'vscode_open_file',
      'vscode_submit_to_clipboard',
      'vscode_get_supported_languages',
      'vscode_open_editor',
      'vscode_get_app_documentation',
      'vscode_submit_app',
      'vscode_get_app_review',
      'vscode_show_design_mockups',
      'vscode_open_progress',
      'vscode_update_progress',
      'vscode_close_progress',
      'vscode_get_progress',
      'vscode_list_boards',
      'vscode_get_board',
      'vscode_get_board_cards',
      'vscode_update_board',
      'vscode_get_api_endpoints',
      'vscode_get_workflows',
      'vscode_get_workflow_documentation',
      'vscode_submit_workflow',
      'vscode_run_workflow',
      'vscode_get_workflow_run',
    ]);
    for (const tool of [GET_APP_DOCUMENTATION_TOOL, SUBMIT_APP_TOOL, GET_APP_REVIEW_TOOL]) {
      expect(tool.name).toMatch(/^vscode_[a-z0-9_]+$/);
      expect(tool.title.length).toBeGreaterThan(5);
      expect(tool.description).toContain('Example');
      expect(tool.description).toContain('->');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      for (const [name, property] of Object.entries(tool.inputSchema.properties)) {
        expect(property.description.length).toBeGreaterThan(40);
        // Optional parameters say so and name their default.
        if (!tool.inputSchema.required.includes(name)) {
          expect(property.description).toContain('Optional');
          expect(property.description).toContain('Default');
        }
      }
    }
    expect(GET_APP_DOCUMENTATION_TOOL.inputSchema.properties).toEqual({});
    expect(SUBMIT_APP_TOOL.inputSchema.required).toEqual(['path']);
    expect(Object.keys(SUBMIT_APP_TOOL.inputSchema.properties)).toEqual(['path', 'message']);
    expect(GET_APP_REVIEW_TOOL.inputSchema.required).toEqual(['reviewId']);
  });

  it('the tools that can lead to a new call say when to stop (no endless loop)', () => {
    for (const tool of [SUBMIT_APP_TOOL, GET_APP_REVIEW_TOOL]) {
      expect(tool.description).toContain('The result comes into your terminal');
      expect(tool.description).toContain('Do not call');
    }
    expect(GET_APP_REVIEW_TOOL.description).toContain('3');
    expect(SUBMIT_APP_TOOL.description).toContain('20');
    expect(SUBMIT_APP_TOOL.inputSchema.properties['message']?.description).toContain('2,000');
  });

  it('checks the arguments of vscode_submit_app', () => {
    expect(MAX_SUBMIT_MESSAGE_LENGTH).toBe(2000);
    expect(parseSubmitAppArgs({ path: '/workspace/my-app' })).toEqual({
      ok: true,
      value: { path: '/workspace/my-app' },
    });
    expect(parseSubmitAppArgs({ path: '/workspace/my-app', message: 'Hi' })).toEqual({
      ok: true,
      value: { path: '/workspace/my-app', message: 'Hi' },
    });
    // An empty message is the same as no message.
    expect(parseSubmitAppArgs({ path: '/workspace/a', message: '' })).toEqual({
      ok: true,
      value: { path: '/workspace/a' },
    });
    expect(parseSubmitAppArgs({ path: '/workspace/a', message: 'x'.repeat(2000) }).ok).toBe(true);
    for (const bad of [
      undefined,
      {},
      { path: 3 },
      { path: '' },
      { path: '/workspace/a', message: 3 },
      { path: '/workspace/a', message: 'x'.repeat(2001) },
      { path: '/workspace/a', extra: true },
    ]) {
      expect(parseSubmitAppArgs(bad).ok).toBe(false);
    }
  });

  it('checks the arguments of vscode_get_app_review', () => {
    expect(parseGetAppReviewArgs({ reviewId: 'a1b2-c3' })).toEqual({
      ok: true,
      value: { reviewId: 'a1b2-c3' },
    });
    for (const bad of [undefined, {}, { reviewId: '' }, { reviewId: 5 }, { reviewId: 'a', x: 1 }]) {
      expect(parseGetAppReviewArgs(bad).ok).toBe(false);
    }
    expect(parseGetAppReviewArgs({ reviewId: 'x'.repeat(101) }).ok).toBe(false);
  });
});

describe('chooseBindAddresses', () => {
  it('uses loopback for Docker Desktop', () => {
    expect(
      chooseBindAddresses({ operatingSystem: 'Docker Desktop', localAddresses: ['127.0.0.1'] }),
    ).toEqual(['127.0.0.1']);
  });
  it('adds the Docker bridge address on Docker Engine, if it is local', () => {
    expect(
      chooseBindAddresses({
        operatingSystem: 'Ubuntu 24.04 LTS',
        bridgeGateway: '172.17.0.1',
        localAddresses: ['127.0.0.1', '172.17.0.1'],
      }),
    ).toEqual(['127.0.0.1', '172.17.0.1']);
  });
  it('finds no safe address otherwise', () => {
    expect(
      chooseBindAddresses({
        operatingSystem: 'Debian',
        bridgeGateway: '172.17.0.1',
        localAddresses: ['127.0.0.1'],
      }),
    ).toBeUndefined();
    expect(
      chooseBindAddresses({
        operatingSystem: 'Debian',
        bridgeGateway: '0.0.0.0',
        localAddresses: ['0.0.0.0'],
      }),
    ).toBeUndefined();
    expect(chooseBindAddresses({ operatingSystem: 'Debian', localAddresses: [] })).toBeUndefined();
  });
});

describe('isInsideFolder', () => {
  it('accepts the folder and files inside, also names that start with two dots', () => {
    expect(isInsideFolder('/w', '/w')).toBe(true);
    expect(isInsideFolder('/w', '/w/a/b.md')).toBe(true);
    expect(isInsideFolder('/w', '/w/..cache/x.md')).toBe(true);
    expect(isInsideFolder('/w', '/x/a')).toBe(false);
    expect(isInsideFolder('/w', '/w2/a')).toBe(false);
    expect(isInsideFolder('/w/a', '/w')).toBe(false);
  });
});

describe('agent config', () => {
  it('uses the name "vscode-aitools" and knows the old name "vscode"', () => {
    expect(MCP_SERVER_NAME).toBe('vscode-aitools');
    expect(LEGACY_MCP_SERVER_NAMES).toEqual(['vscode']);
  });

  it('builds the add and remove commands', () => {
    const script = ['node', '/workspace/.aitools/bridge/mcp.js'];
    expect(bridgeAddArgs('claude')).toEqual([
      'claude',
      'mcp',
      'add',
      '--scope',
      'user',
      'vscode-aitools',
      '--',
      ...script,
    ]);
    expect(bridgeAddArgs('opencode')).toEqual([
      'opencode',
      'mcp',
      'add',
      'vscode-aitools',
      '--global',
      '--',
      ...script,
    ]);
    expect(bridgeAddArgs('pi')).toEqual(['pi', 'mcp', 'add', 'vscode-aitools', '--', ...script]);
    expect(bridgeRemoveArgs('claude')).toEqual([
      'claude',
      'mcp',
      'remove',
      '--scope',
      'user',
      'vscode-aitools',
    ]);
    expect(bridgeRemoveArgs('claude', 'vscode')).toEqual([
      'claude',
      'mcp',
      'remove',
      '--scope',
      'user',
      'vscode',
    ]);
    expect(bridgeRemoveArgs('pi')).toEqual(['pi', 'mcp', 'remove', 'vscode-aitools']);
    expect(bridgeRemoveArgs('pi', 'vscode')).toEqual(['pi', 'mcp', 'remove', 'vscode']);
    expect(bridgeRemoveArgs('opencode')).toEqual([...script, 'remove-opencode-entry']);
    expect(bridgeRemoveArgs('opencode', 'vscode')).toEqual([
      ...script,
      'remove-opencode-entry',
      'vscode',
    ]);
  });

  it('builds the show commands', () => {
    expect(bridgeShowArgs('claude', 'vscode')).toEqual(['claude', 'mcp', 'get', 'vscode']);
    expect(bridgeShowArgs('pi', 'vscode')).toEqual(['pi', 'mcp', 'list', '--json']);
    expect(bridgeShowArgs('opencode', 'vscode')).toBeUndefined();
  });

  it('removes an old "vscode" entry only when it starts our script (Claude Code)', () => {
    const ours =
      'vscode:\n  Scope: User config (available in all your projects)\n  Type: stdio\n  Command: node\n  Args: /workspace/.aitools/bridge/mcp.js\n';
    expect(isOurServer('claude', 'vscode', ours)).toBe(true);
    expect(
      isOurServer('claude', 'vscode', ours.replace('/workspace/.aitools/bridge/mcp.js', 'x.js')),
    ).toBe(false);
    expect(isOurServer('claude', 'vscode', ours.replace('User config', 'Project config'))).toBe(
      false,
    );
    expect(isOurServer('claude', 'vscode', 'No MCP server named "vscode".')).toBe(false);
  });

  it('removes an old "vscode" entry only when it starts our script (pi)', () => {
    const list = (servers: unknown[]) => JSON.stringify({ servers, errors: [] });
    const ours = {
      name: 'vscode',
      scope: 'global',
      transport: 'node /workspace/.aitools/bridge/mcp.js',
    };
    expect(isOurServer('pi', 'vscode', list([ours]))).toBe(true);
    expect(isOurServer('pi', 'vscode', `warning\n${list([ours])}`)).toBe(true);
    expect(isOurServer('pi', 'vscode', list([{ ...ours, transport: 'node x.js' }]))).toBe(false);
    expect(isOurServer('pi', 'vscode', list([{ ...ours, scope: 'local' }]))).toBe(false);
    expect(isOurServer('pi', 'vscode', list([{ ...ours, name: 'vscode-aitools' }]))).toBe(false);
    expect(isOurServer('pi', 'vscode', 'not json')).toBe(false);
    expect(isOurServer('opencode', 'vscode', '')).toBe(false);
  });

  it('reads the results', () => {
    expect(isAddOk('claude', 1, 'MCP server vscode already exists in user config')).toBe(true);
    expect(isAddOk('pi', 1, 'error')).toBe(false);
    expect(isRemoveOk('claude', 1, 'No MCP server named "vscode" in user scope')).toBe(true);
    expect(isRemoveOk('pi', 1, 'No global MCP server named "vscode" in /x')).toBe(true);
    expect(isRemoveOk('pi', 1, 'Permission denied')).toBe(false);
  });

  it('knows which pi supports MCP', () => {
    expect(supportsMcp('pi', '0.99.0')).toBe(true);
    expect(supportsMcp('pi', '1.10.0')).toBe(true);
    expect(supportsMcp('pi', '0.87.1')).toBe(false);
    expect(supportsMcp('pi', undefined)).toBe(false);
    expect(supportsMcp('claude', undefined)).toBe(true);
  });

  it('removes only our entry from the opencode config', () => {
    const ours = { type: 'local', command: ['node', '/workspace/.aitools/bridge/mcp.js'] };
    const v2 = JSON.stringify({
      theme: 'x',
      mcp: { servers: { vscode: ours, other: { type: 'remote' } } },
    });
    expect(JSON.parse(removeOpencodeEntry(v2).text ?? '')).toEqual({
      theme: 'x',
      mcp: { servers: { other: { type: 'remote' } } },
    });
    const both = JSON.stringify({
      mcp: { servers: { vscode: ours, 'vscode-aitools': ours, other: { type: 'remote' } } },
    });
    expect(JSON.parse(removeOpencodeEntry(both).text ?? '')).toEqual({
      mcp: { servers: { other: { type: 'remote' } } },
    });
    expect(JSON.parse(removeOpencodeEntry(both, ['vscode']).text ?? '')).toEqual({
      mcp: { servers: { 'vscode-aitools': ours, other: { type: 'remote' } } },
    });
    const v1 = JSON.stringify({ mcp: { vscode: ours } });
    expect(JSON.parse(removeOpencodeEntry(v1).text ?? '')).toEqual({ mcp: {} });
    const foreign = JSON.stringify({
      mcp: { servers: { vscode: { type: 'local', command: ['x'] } } },
    });
    expect(removeOpencodeEntry(foreign)).toEqual({ changed: false });
    expect(removeOpencodeEntry('{}')).toEqual({ changed: false });
    expect(removeOpencodeEntry('// comment\n{}')).toEqual({ changed: false });
    expect(
      removeOpencodeEntry(
        '// comment\n{"mcp":{"vscode":{"command":["node","/workspace/.aitools/bridge/mcp.js"]}}}',
      ).error,
    ).toBeDefined();
  });
});

describe('shouldNotifyToolsChanged', () => {
  function fresh(): ToolsChangeState {
    return { lastWindowHash: undefined, notified: new Set<string>(), lastNotifyAt: 0 };
  }

  it('does not notify before the first tools/list', () => {
    expect(shouldNotifyToolsChanged(fresh(), 'b', undefined, 0)).toBe(false);
  });

  it('does not repeat while the window hash stays the same', () => {
    const state = fresh();
    const results: boolean[] = [];
    for (let now = 0; now <= 600_000; now += 5_000) {
      results.push(shouldNotifyToolsChanged(state, 'b', 'a', now));
    }
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results[0]).toBe(true);
  });

  it('notifies once when the window hash changes', () => {
    const state = fresh();
    expect(shouldNotifyToolsChanged(state, 'a', 'a', 0)).toBe(false);
    expect(shouldNotifyToolsChanged(state, 'b', 'a', 5_000)).toBe(true);
    expect(shouldNotifyToolsChanged(state, 'b', 'a', 10_000)).toBe(false);
  });

  it('at most once per minute', () => {
    const state = fresh();
    expect(shouldNotifyToolsChanged(state, 'b', 'a', 0)).toBe(true);
    expect(shouldNotifyToolsChanged(state, 'c', 'a', 10_000)).toBe(false);
    expect(shouldNotifyToolsChanged(state, 'd', 'a', 20_000)).toBe(false);
    expect(shouldNotifyToolsChanged(state, 'e', 'a', 10_000 + TOOLS_NOTIFY_MIN_INTERVAL_MS)).toBe(
      true,
    );
  });

  it('never twice for the same hash', () => {
    const state = fresh();
    expect(shouldNotifyToolsChanged(state, 'b', 'a', 0)).toBe(true);
    expect(shouldNotifyToolsChanged(state, 'c', 'a', 100_000)).toBe(true);
    expect(shouldNotifyToolsChanged(state, 'b', 'a', 200_000)).toBe(false);
  });
});
