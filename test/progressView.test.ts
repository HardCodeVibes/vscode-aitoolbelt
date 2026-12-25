// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

const mocks = vi.hoisted(() => ({
  targets: [] as { agent: { id: string }; terminal: { show: () => void } }[],
}));

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/progressVscode')>('./helpers/progressVscode')
  ).fakeVscode(),
);
vi.mock('../src/prompts/targets', () => ({ findAgentTargets: () => mocks.targets }));

import { removeFinishedProgress } from '../src/commands/progressCommands';
import { applyUpdate, closeRecord, openRecord } from '../src/progress/model';
import { registerProgressView } from '../src/progress/progressView';
import {
  isProgressMessage,
  type ProgressFromWebview,
  type ProgressToWebview,
} from '../src/progress/protocol';
import { ProgressStore } from '../src/progress/store';
import type { ProgressRecord, TaskStatus } from '../src/progress/types';
import { buildView, waitingCount } from '../src/progress/viewModel';
import { FOCUS_UNSUPPORTED, focusEnvironment } from '../src/progress/windowFocus';
import { FakeEmitter, host, resetHost, uriOf } from './helpers/progressVscode';

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
let next = 0;

interface Options {
  env?: string;
  name?: string;
  statuses?: TaskStatus[];
  agent?: 'claude' | 'opencode';
  at?: number;
  workspaceFile?: string;
  url?: string;
  taskUrl?: string;
  title?: string;
}

function record(options: Options = {}): ProgressRecord {
  next += 1;
  const { env = 'file:///envs/my-env', workspaceFile, url, taskUrl } = options;
  return openRecord(
    {
      title: options.title ?? 'Work',
      ...(url === undefined ? {} : { url }),
      tasks: (options.statuses ?? ['running']).map((status, i) => ({
        id: `T${i + 1}`,
        title: `Task ${i + 1}`,
        status,
        ...(taskUrl === undefined ? {} : { url: taskUrl }),
      })),
    },
    {
      id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
      environment: {
        uri: env,
        name: options.name ?? 'my-env',
        ...(workspaceFile === undefined ? {} : { workspaceFile }),
      },
      agent: options.agent ?? 'claude',
    },
    options.at ?? NOW,
  );
}

const closed = (options: Options, handover?: string): ProgressRecord =>
  closeRecord(record(options), 'done', handover, (options.at ?? NOW) + 38 * MINUTE).record;

beforeEach(() => {
  resetHost();
  mocks.targets = [];
});

describe('buildView', () => {
  it('sorts environments and cards', () => {
    const view = buildView(
      [
        record({ env: 'file:///z', name: 'zoo' }),
        record({ env: 'file:///b', name: 'bee' }),
        closed({ env: 'file:///m', name: 'me', title: 'Closed', at: NOW + 9 }),
        record({ env: 'file:///m', name: 'me', title: 'Old', at: NOW }),
        record({ env: 'file:///m', name: 'me', title: 'New', at: NOW + 5 }),
      ],
      ['file:///m'],
      NOW + MINUTE,
    );
    expect(view.map(({ name, here }) => [name, here])).toEqual([
      ['me', true],
      ['bee', false],
      ['zoo', false],
    ]);
    expect(view[0]?.cards.map((card) => card.title)).toEqual(['New', 'Old', 'Closed']);
  });

  it('shows the agent on cards only when there are several', () => {
    const one = buildView([record(), record()], [], NOW)[0];
    expect(one?.agents).toEqual(['Claude Code']);
    expect(one?.cards.every((card) => card.agent === undefined)).toBe(true);
    const two = buildView([record(), record({ agent: 'opencode' })], [], NOW)[0];
    expect(two?.agents).toEqual(['Claude Code', 'opencode']);
    expect(two?.cards.map((card) => card.agent).sort()).toEqual(['Claude Code', 'opencode']);
  });

  it('keeps folders with the same name apart', () => {
    const view = buildView(
      [record({ env: 'file:///a/x' }), record({ env: 'file:///b/x' })],
      [],
      NOW,
    );
    expect(view.map(({ key, name }) => [key, name])).toEqual([
      ['file:///a/x', 'my-env'],
      ['file:///b/x', 'my-env'],
    ]);
  });

  it('has the minutes and says when there is no update', () => {
    const [card] =
      buildView([record({ statuses: ['done', 'running'] })], [], NOW + 12 * MINUTE)[0]?.cards ?? [];
    expect(card).toMatchObject({
      status: 'running',
      finished: 1,
      total: 2,
      staleMinutes: 12,
      current: { id: 'T2', minutes: 12 },
    });
    const [fresh] = buildView([record()], [], NOW + 9 * MINUTE)[0]?.cards ?? [];
    expect(fresh).not.toHaveProperty('staleMinutes');
  });

  it('has no current task after closing', () => {
    const [card] = buildView([closed({}, 'file:///h')], [], NOW + 999 * MINUTE)[0]?.cards ?? [];
    expect(card).toMatchObject({ closed: true, status: 'done', minutes: 38, hasHandover: true });
    expect(card).not.toHaveProperty('current');
  });

  it('counts open cards that wait', () => {
    expect(
      waitingCount([
        record({ statuses: ['waiting', 'running'] }),
        record(),
        closed({ statuses: ['waiting'] }),
      ]),
    ).toBe(1);
  });
});

describe('isProgressMessage', () => {
  it.each<ProgressFromWebview>([
    { type: 'ready' },
    { type: 'openEnvironment' },
    { type: 'focusEnvironment', key: 'k' },
    { type: 'focusCard', id: 'x' },
    { type: 'openLink', id: 'x' },
    { type: 'openLink', id: 'x', taskId: 'T1' },
    { type: 'openHandover', id: 'x' },
    { type: 'remove', id: 'x' },
  ])('accepts %j', (message) => {
    expect(isProgressMessage(message)).toBe(true);
  });

  it.each([
    [null],
    ['ready'],
    [{}],
    [{ type: 'other' }],
    [{ type: 'toString' }],
    [{ type: 'focusEnvironment' }],
    [{ type: 'focusEnvironment', key: 1 }],
    [{ type: 'remove', id: 1 }],
    [{ type: 'openLink', id: 'x', taskId: 1 }],
    [{ type: 'remove', id: 'x'.repeat(5001) }],
  ])('refuses %j', (message) => {
    expect(isProgressMessage(message)).toBe(false);
  });
});

describe('focusEnvironment', () => {
  const target = (id = 'claude') => ({ agent: { id }, terminal: { show: vi.fn() } });

  it('shows the only terminal of the agent in this window', async () => {
    host.folders = [{ uri: uriOf('/envs/my-env'), name: 'my-env' }];
    const [mine, other] = [target(), target('opencode')];
    mocks.targets = [mine, other];
    await focusEnvironment(record());
    expect(mine.terminal.show).toHaveBeenCalledTimes(1);
    expect(other.terminal.show).not.toHaveBeenCalled();
    expect(host.executeCommand).not.toHaveBeenCalled();
  });

  it.each([[[]], [[target(), target()]]])('does nothing without exactly one', async (targets) => {
    host.folders = [{ uri: uriOf('/envs/my-env'), name: 'my-env' }];
    mocks.targets = targets;
    await focusEnvironment(record());
    targets.forEach((item) => {
      expect(item.terminal.show).not.toHaveBeenCalled();
    });
    expect(host.executeCommand).not.toHaveBeenCalled();
    expect(host.message).not.toHaveBeenCalled();
  });

  it.each([undefined, 'file:///envs/all.code-workspace'])(
    'opens the folder or workspace of another window (%s)',
    async (workspaceFile) => {
      await focusEnvironment(record(workspaceFile === undefined ? {} : { workspaceFile }));
      const [command, uri, options] = host.executeCommand.mock.calls[0] ?? [];
      expect([command, String(uri), options]).toEqual([
        'vscode.openFolder',
        workspaceFile ?? 'file:///envs/my-env',
        { forceNewWindow: true },
      ]);
    },
  );

  it('names the window when it cannot open it', async () => {
    await focusEnvironment(record({ workspaceFile: 'untitled:/Untitled-1.code-workspace' }));
    const platforms = FOCUS_UNSUPPORTED as NodeJS.Platform[];
    platforms.push(process.platform);
    try {
      await focusEnvironment(record());
    } finally {
      platforms.pop();
    }
    expect(host.message.mock.calls).toEqual([
      ['info', 'Switch to the window my-env.'],
      ['info', 'Switch to the window my-env.'],
    ]);
    expect(host.executeCommand).not.toHaveBeenCalled();
  });
});

describe('view', () => {
  let root: string;
  let store: ProgressStore;
  let context: vscode.ExtensionContext;
  let send: (message: unknown) => void;
  const sent: ProgressToWebview[] = [];
  const view = {
    visible: true,
    badge: undefined as { value: number } | undefined,
    webview: {
      options: {},
      html: '',
      cspSource: 'csp',
      asWebviewUri: (uri: unknown) => uri,
      postMessage: (message: ProgressToWebview) => {
        sent.push(message);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: new FakeEmitter().event,
    },
    onDidChangeVisibility: new FakeEmitter().event,
    onDidDispose: new FakeEmitter().event,
  };

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-view-'));
    context = {
      globalStorageUri: uriOf(root, 'storage'),
      extensionUri: uriOf(root),
      subscriptions: [],
    } as unknown as vscode.ExtensionContext;
    store = new ProgressStore(context);
    sent.length = 0;
    view.badge = undefined;
    const messages = new FakeEmitter();
    view.webview.onDidReceiveMessage = messages.event;
    send = (message) => {
      messages.fire(message);
    };
    registerProgressView(context, store);
    const provider = host.providers.get('aitoolbelt.progress') as {
      resolveWebviewView: (view: unknown) => void;
    };
    provider.resolveWebviewView(view);
  });

  afterEach(async () => {
    context.subscriptions.forEach((item) => {
      void item.dispose();
    });
    store.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('has a strict CSP and sends the state', async () => {
    expect(view.webview.html).toContain("default-src 'none'");
    expect(view.webview.html).not.toContain('unsafe');
    await store.save(record());
    send({ type: 'ready' });
    expect(sent.at(-1)).toMatchObject({ type: 'state', environments: [{ name: 'my-env' }] });
  });

  it('opens only addresses of the record', async () => {
    const item = record({ url: 'https://a.b/x%2Fy?q=a%26b', taskUrl: 'https://a.b/2' });
    await store.save(item);
    send({ type: 'openLink', id: item.id, url: 'https://evil.example' });
    send({ type: 'openLink', id: item.id, taskId: 'T1' });
    send({ type: 'openLink', id: item.id, taskId: 'T9' });
    send({ type: 'openLink', id: 'unknown' });
    await vi.waitFor(() => {
      expect(host.openExternal).toHaveBeenCalledTimes(2);
    });
    // As text: vscode.Uri would change %2F and %26.
    expect(host.openExternal.mock.calls.map(([url]) => url)).toEqual([
      'https://a.b/x%2Fy?q=a%26b',
      'https://a.b/2',
    ]);
  });

  it('asks before it removes an open card', async () => {
    const [open, done] = [record(), closed({})];
    await store.save(open);
    await store.save(done);
    send({ type: 'remove', id: done.id });
    await vi.waitFor(() => {
      expect(store.all().map((item) => item.id)).toEqual([open.id]);
    });
    expect(host.message).not.toHaveBeenCalled();

    send({ type: 'remove', id: open.id });
    await vi.waitFor(() => {
      expect(host.message).toHaveBeenCalledTimes(1);
    });
    expect(host.message.mock.calls[0]?.[2]).toMatchObject({ modal: true });
    expect(store.all()).toHaveLength(1);

    host.message.mockResolvedValue('Remove');
    send({ type: 'remove', id: open.id });
    await vi.waitFor(() => {
      expect(store.all()).toEqual([]);
    });
  });

  it('opens the handover, or says that it is gone', async () => {
    const file = uriOf(root, 'a.ai-handover');
    const item = closed({}, file.toString());
    await store.save(item);
    send({ type: 'openHandover', id: item.id });
    await vi.waitFor(() => {
      expect(host.message).toHaveBeenCalledWith(
        'warning',
        'The handover file does not exist any more.',
      );
    });
    await fs.writeFile(file.fsPath, '{}');
    send({ type: 'openHandover', id: item.id });
    await vi.waitFor(() => {
      expect(host.executeCommand).toHaveBeenCalled();
    });
    const [command, uri, viewType] = host.executeCommand.mock.calls[0] ?? [];
    expect([command, String(uri), viewType]).toEqual([
      'vscode.openWith',
      file.toString(),
      'aitoolbelt.handover',
    ]);
  });

  it('shows how many agents wait', async () => {
    const [status] = host.statusItems;
    const [first, second] = [record({ statuses: ['waiting'] }), record({ statuses: ['waiting'] })];
    await store.save(first);
    expect(view.badge?.value).toBe(1);
    expect(status).toMatchObject({
      visible: true,
      text: '$(bell-dot) 1 agent waits for you',
      command: 'aitoolbelt.showProgress',
    });
    await store.save(second);
    expect(view.badge?.value).toBe(2);
    expect(status?.text).toBe('$(bell-dot) 2 agents wait for you');
    for (const item of [first, second]) {
      const running = applyUpdate(
        item,
        { id: item.id, tasks: [{ id: 'T1', status: 'running' }], removeTaskIds: [] },
        NOW,
      );
      if (running.ok) {
        await store.save(running.value);
      }
    }
    expect(view.badge).toBeUndefined();
    expect(status?.visible).toBe(false);
  });

  it('removes all finished cards', async () => {
    const open = record();
    await store.save(open);
    await store.save(closed({}));
    await store.save(closed({ env: 'file:///other' }));
    await removeFinishedProgress(store);
    expect(store.all().map((item) => item.id)).toEqual([open.id]);
  });
});
