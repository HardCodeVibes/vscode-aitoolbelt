// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

import type { CallResponse } from '../src/bridge/protocol';

const mocks = vi.hoisted(() => ({
  targets: [] as unknown[],
  pick: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  send: vi.fn<(...args: unknown[]) => Promise<void>>(),
  openFile: vi.fn<(...args: unknown[]) => Promise<CallResponse>>(),
}));

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/progressVscode')>('./helpers/progressVscode')
  ).fakeVscode(),
);
vi.mock('../src/prompts/targets', () => ({
  findAgentTargets: () => mocks.targets,
  pickAgentTarget: mocks.pick,
  sendToTarget: mocks.send,
}));
vi.mock('../src/bridge/openFile', () => ({ openFileTool: mocks.openFile }));

import { openHandover, openHandoverAsJson } from '../src/commands/handoverCommands';
import type { HandoverFile } from '../src/handovers/types';
import { registerHandoverEditor } from '../src/handovers/handoverEditor';
import {
  continueText,
  isHandoverMessage,
  type HandoverFromWebview,
  type HandoverToWebview,
} from '../src/handovers/protocol';
import { FakeEmitter, host, resetHost, uriOf } from './helpers/progressVscode';

const FILE: HandoverFile = {
  formatVersion: 1,
  title: 'My work',
  url: 'https://a.b/work',
  result: 'done',
  openedAt: '2026-12-25T16:20:00.000Z',
  closedAt: '2026-12-25T16:58:00.000Z',
  summary: 'See [docs](https://a.b/docs) and [bad](javascript:alert).',
  openPoints: [],
  nextSteps: [],
  decisions: [],
  files: [
    { path: '/workspace/a.ts', change: 'added' },
    { path: '/workspace/b.ts', change: 'removed' },
  ],
  checks: [],
  tasks: [{ id: 'T1', title: 'One', status: 'done', url: 'https://a.b/1' }],
};
const NAME = '2026-12-25-1758-my-work.ai-handover';

let root: string;

beforeEach(async () => {
  resetHost();
  mocks.targets = [{}];
  mocks.pick.mockReset().mockResolvedValue('target');
  mocks.send.mockReset().mockResolvedValue(undefined);
  mocks.openFile.mockReset().mockResolvedValue({ isError: false, text: 'ok' });
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-editor-'));
  await fs.mkdir(path.join(root, 'env', 'workspace', '.aitools', 'handovers'), { recursive: true });
  await fs.writeFile(path.join(root, 'env', 'docker-compose.yaml'), '');
  host.folders = [{ uri: uriOf(root, 'env'), name: 'env' }];
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const inHandovers = (): string[] => ['env', 'workspace', '.aitools', 'handovers', NAME];

/** Opens the editor for a document and returns what it sent. */
async function open(parts: string[], first: unknown = FILE) {
  let text = typeof first === 'string' ? first : JSON.stringify(first);
  const uri = uriOf(root, ...parts);
  const document = { uri, getText: () => text };
  const sent: HandoverToWebview[] = [];
  const messages = new FakeEmitter();
  registerHandoverEditor({
    extensionUri: uriOf(root),
    subscriptions: [],
  } as unknown as vscode.ExtensionContext);
  const provider = host.providers.get('aitoolbelt.handover') as {
    resolveCustomTextEditor: (document: unknown, panel: unknown) => void;
  };
  const closed = new FakeEmitter();
  provider.resolveCustomTextEditor(document, {
    viewColumn: 2,
    onDidDispose: closed.event,
    webview: {
      cspSource: 'csp',
      asWebviewUri: (value: unknown) => value,
      onDidReceiveMessage: messages.event,
      postMessage: (message: HandoverToWebview) => {
        sent.push(message);
        return Promise.resolve(true);
      },
    },
  });
  const send = (message: HandoverFromWebview): void => {
    messages.fire(message);
  };
  send({ type: 'ready' });
  await vi.waitFor(() => {
    expect(sent).toHaveLength(1);
  });
  return {
    uri,
    sent,
    send,
    change: (value: unknown) => {
      text = JSON.stringify(value);
      host.changeDocument.fire({ document });
    },
  };
}

describe('handover editor', () => {
  it('sends the file, also after a change', async () => {
    const { sent, change } = await open(inHandovers());
    expect(sent[0]).toEqual({
      type: 'handover',
      file: FILE,
      canContinue: true,
      openable: [true, false],
    });
    change({ ...FILE, title: 'Other' });
    await vi.waitFor(() => {
      expect(sent.at(-1)).toMatchObject({ file: { title: 'Other' } });
    });
  });

  it.each([
    ['{', 'broken'],
    [{ formatVersion: 2 }, 'newer'],
  ])('says what is wrong with %j', async (content, reason) => {
    const { sent, send, uri } = await open(inHandovers(), content);
    expect(sent).toEqual([{ type: 'error', reason }]);
    send({ type: 'openJson' });
    await vi.waitFor(() => {
      expect(host.executeCommand).toHaveBeenCalledWith('vscode.openWith', uri, 'default', 2);
    });
  });

  it('continues only with files of the handovers folder', async () => {
    for (const [parts, canContinue, openable] of [
      [['env', 'workspace', NAME], false, true],
      [['other', NAME], false, false],
      [['env', 'workspace', '.aitools', 'handovers', 'sub', NAME], false, true],
    ] as const) {
      const { sent, send } = await open([...parts]);
      expect(sent[0]).toMatchObject({ canContinue, openable: [openable, false] });
      send({ type: 'continue' });
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.pick).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('sends the text to the agent only after the click', async () => {
    const { send } = await open(inHandovers());
    expect(mocks.send).not.toHaveBeenCalled();
    send({ type: 'continue' });
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    expect(mocks.send).toHaveBeenCalledWith(
      'target',
      `Read the handover /workspace/.aitools/handovers/${NAME}. Then ask the user which open point or next step to do first.`,
      true,
    );
  });

  it('says when there is no open agent, and nothing when the user cancels', async () => {
    const { send } = await open(inHandovers());
    mocks.pick.mockResolvedValue(undefined);
    send({ type: 'continue' });
    await vi.waitFor(() => {
      expect(mocks.pick).toHaveBeenCalledTimes(1);
    });
    expect(host.message).not.toHaveBeenCalled();
    mocks.targets = [];
    send({ type: 'continue' });
    await vi.waitFor(() => {
      expect(host.message).toHaveBeenCalledTimes(1);
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('opens files with the checks of the bridge', async () => {
    const { send } = await open(inHandovers());
    mocks.openFile.mockResolvedValue({ isError: true, text: 'It does not exist.' });
    send({ type: 'openFile', index: 0 });
    await vi.waitFor(() => {
      expect(host.message).toHaveBeenCalledWith('warning', 'AI ToolBelt: It does not exist.');
    });
    const [environment, args] = mocks.openFile.mock.calls[0] ?? [];
    expect([String(environment), args]).toEqual([
      uriOf(root, 'env').toString(),
      { path: '/workspace/a.ts' },
    ]);
    send({ type: 'openFile', index: 1 });
    send({ type: 'openFile', index: 9 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.openFile).toHaveBeenCalledTimes(1);
  });

  it('opens only web addresses of the file', async () => {
    const { send } = await open(inHandovers());
    send({ type: 'openUrl' });
    send({ type: 'openTaskUrl', taskId: 'T1' });
    send({ type: 'openTaskUrl', taskId: 'T2' });
    send({ type: 'openSummaryLink', url: 'https://a.b/docs' });
    send({ type: 'openSummaryLink', url: 'https://evil.example' });
    send({ type: 'openSummaryLink', url: 'javascript:alert' });
    await vi.waitFor(() => {
      expect(host.openExternal).toHaveBeenCalledTimes(3);
    });
    expect(host.openExternal.mock.calls.map(([url]) => url).sort()).toEqual([
      'https://a.b/1',
      'https://a.b/docs',
      'https://a.b/work',
    ]);
  });
});

describe('protocol', () => {
  it('refuses wrong messages', () => {
    for (const message of [
      null,
      {},
      { type: 'openFile' },
      { type: 'openFile', index: -1 },
      { type: 'openFile', index: 0.5 },
      { type: 'openTaskUrl', taskId: 1 },
      { type: 'openSummaryLink', url: 'x'.repeat(5001) },
    ]) {
      expect(isHandoverMessage(message)).toBe(false);
    }
  });

  it('has the text for the agent', () => {
    expect(continueText('/workspace/h')).toBe(
      'Read the handover /workspace/h. Then ask the user which open point or next step to do first.',
    );
  });
});

describe('commands', () => {
  it('switch between view and JSON', async () => {
    const uri = uriOf(root, NAME);
    await openHandover(uri);
    await openHandoverAsJson(uri);
    expect(host.executeCommand.mock.calls).toEqual([
      ['vscode.openWith', uri, 'aitoolbelt.handover', 1],
      ['vscode.openWith', uri, 'default', 1],
    ]);
  });

  it('check the file themselves', async () => {
    await openHandover(uriOf(root, 'a.json'));
    await openHandoverAsJson(uriOf(root, 'a.json'));
    expect(host.executeCommand).not.toHaveBeenCalled();
    expect(host.message).toHaveBeenCalledTimes(2);
  });

  it('are in package.json, with editor and language', async () => {
    const { contributes } = JSON.parse(
      await fs.readFile(path.join(__dirname, '..', 'package.json'), 'utf8'),
    ) as {
      contributes: {
        customEditors: { viewType: string; priority: string; selector: unknown }[];
        languages: { id: string; extensions: string[] }[];
        commands: { command: string; icon?: string }[];
        menus: Record<string, { command?: string; when?: string }[]>;
      };
    };
    expect(contributes.customEditors).toContainEqual({
      viewType: 'aitoolbelt.handover',
      displayName: '%customEditor.handover.displayName%',
      selector: [{ filenamePattern: '*.ai-handover' }],
      priority: 'default',
    });
    // Boards are JSON too, so the list can hold more endings.
    expect(contributes.languages).toContainEqual({
      id: 'json',
      extensions: expect.arrayContaining(['.ai-handover']) as string[],
    });
    for (const [id, icon, when] of [
      [
        'aitoolbelt.openHandover',
        '$(preview)',
        'resourceExtname == .ai-handover && activeCustomEditorId != aitoolbelt.handover',
      ],
      ['aitoolbelt.openHandoverAsJson', '$(json)', 'activeCustomEditorId == aitoolbelt.handover'],
    ]) {
      expect(contributes.commands.find((item) => item.command === id)?.icon).toBe(icon);
      const titleItem = contributes.menus['editor/title']?.find((item) => item.command === id);
      expect(titleItem?.when).toBe(when);
      const paletteItem = contributes.menus['commandPalette']?.find((item) => item.command === id);
      expect(paletteItem?.when).toBe('resourceExtname == .ai-handover');
    }
  });
});
