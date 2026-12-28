// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/tabsVscode')>('./helpers/tabsVscode')
  ).fakeVscode(),
);
// The code imports the bridge with all its tools, and only the build of esbuild can read Markdown files.
vi.mock('../src/apps/appDocumentation.md', () => ({ default: '' }));
vi.mock('../src/workflows/agent/workflowDocumentation.md', () => ({ default: '' }));

import { emptyBoard, writeBoard } from '../src/boards/format';
import { registerCloseWarning } from '../src/openTabs/closeWarning';
import { setSharedFiles, SharedFiles } from '../src/openTabs/sharedFiles';
import { ui } from './helpers/boardUiVscode';
import { host, uriOf } from './helpers/boardVscode';
import {
  changeSetting,
  closeTab,
  memento,
  openInput,
  openTab,
  resetTabs,
  settings,
  settingUpdates,
  tabEvents,
} from './helpers/tabsVscode';

const BOARD_VIEW = 'aitoolbelt.board';
const OPEN_AGAIN = 'Open Again';
const NEVER = "Don't Show Again";
const OPEN_API = 'openapi: 3.1.0\n';
const WAIT_MS = 500;
const oneText = (name: string): string =>
  `Agents cannot use ${name} any more, because its tab is closed.`;

let root: string;
let shared: SharedFiles;
let files: MockInstance<SharedFiles['files']>;
let subscriptions: vscode.Disposable[];

const at = (...parts: string[]): vscode.Uri => uriOf(root, ...parts) as unknown as vscode.Uri;
const outside = (name: string): vscode.Uri => at('outside', name);
const inWorkspace = (...parts: string[]): vscode.Uri => at('env', 'workspace', ...parts);
const board = (more: object = {}): string => writeBoard({ ...emptyBoard('Shop'), ...more }, '');

async function put(uri: vscode.Uri, text: string): Promise<void> {
  await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
  await fs.writeFile(uri.fsPath, text);
}

const warnings = (): unknown[][] =>
  host.progress.message.mock.calls
    .filter(([kind]) => kind === 'warning')
    .map(([, ...args]) => args);
/** The files that Open Again opened. */
const openedAgain = (): string[] =>
  host.progress.executeCommand.mock.calls.map(([, uri]) => String(uri));

/** The files of the tabs are read. The checks after it read some more files. */
async function reads(): Promise<void> {
  await files.mock.results.at(-1)?.value;
  await delay(40);
}

/** The time after a change of the tabs is over. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(WAIT_MS);
  await reads();
}

async function start(): Promise<void> {
  registerCloseWarning({ subscriptions } as unknown as vscode.ExtensionContext, shared);
  await settle();
}

async function expectWarning(text: string, ...buttons: string[]): Promise<void> {
  await settle();
  await vi.waitFor(() => {
    expect(warnings()).toEqual([[text, ...buttons]]);
  });
}

async function expectNone(): Promise<void> {
  await settle();
  expect(warnings()).toEqual([]);
}

function closeWindow(): void {
  subscriptions.forEach((item) => {
    item.dispose();
  });
}

beforeEach(async () => {
  resetTabs();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // The temp folder of macOS is behind a link.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-tab-warning-')));
  await put(at('env', 'docker-compose.yaml'), '');
  await fs.mkdir(inWorkspace('.aitools').fsPath, { recursive: true });
  host.progress.folders.push({ uri: uriOf(root, 'env'), name: 'env' });
  await put(outside('shop.ai-board'), board());
  await put(outside('shop.yaml'), OPEN_API);
  shared = new SharedFiles(memento(), () => []);
  setSharedFiles(shared);
  files = vi.spyOn(shared, 'files');
  subscriptions = [];
});

afterEach(async () => {
  closeWindow();
  shared.dispose();
  setSharedFiles(undefined);
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

describe('the warning', () => {
  it('comes once for a closed board, with both buttons', async () => {
    openTab(outside('shop.ai-board'), { viewType: BOARD_VIEW });
    await start();
    closeTab(outside('shop.ai-board'));
    await expectWarning(oneText('shop.ai-board'), OPEN_AGAIN, NEVER);
    await settle();
    expect(warnings()).toHaveLength(1);
  });

  it('comes for a tab that was opened later, and for a preview tab', async () => {
    await start();
    openTab(outside('shop.ai-board'), { isPreview: true });
    await settle();
    closeTab(outside('shop.ai-board'));
    await expectWarning(oneText('shop.ai-board'), OPEN_AGAIN, NEVER);
  });

  it('is one for several files, with their number', async () => {
    await put(outside('list.http-workflows'), '{}');
    const all = ['shop.ai-board', 'shop.yaml', 'list.http-workflows'].map(outside);
    all.forEach((file) => {
      openTab(file);
    });
    // The same file in two groups is one file.
    openTab(outside('shop.yaml'), { column: 2 });
    await start();
    all.forEach((file) => {
      closeTab(file);
    });
    closeTab(outside('shop.yaml'), 2);
    await expectWarning(
      'Agents cannot use 3 files any more, because their tabs are closed.',
      OPEN_AGAIN,
      NEVER,
    );
  });

  it('shows no link of a file name', async () => {
    const file = outside('[a](b).http-workflows');
    await put(file, '{}');
    openTab(file);
    await start();
    closeTab(file);
    await expectWarning(oneText('[a] (b).http-workflows'), OPEN_AGAIN, NEVER);
  });

  it('comes for an OpenAPI file with broken text, also when it was broken for some time', async () => {
    openTab(outside('shop.yaml'));
    await start();
    await put(outside('shop.yaml'), 'broken');
    openTab(outside('shop.ai-board'));
    await settle();
    closeTab(outside('shop.yaml'));
    await expectWarning(oneText('shop.yaml'), OPEN_AGAIN, NEVER);
  });

  it('comes for a file that became an OpenAPI file while its tab was open', async () => {
    await put(outside('new.yaml'), '');
    openTab(outside('new.yaml'));
    await start();
    await put(outside('new.yaml'), OPEN_API);
    const [tab] = vscode.window.tabGroups.all[0]?.tabs ?? [];
    Object.assign(tab ?? {}, { isDirty: true });
    tabEvents.tabs.fire({ opened: [], closed: [], changed: [tab] });
    await settle();
    closeTab(outside('new.yaml'));
    await expectWarning(oneText('new.yaml'), OPEN_AGAIN, NEVER);
  });

  it('knows the files that were open before the user trusted the window', async () => {
    host.progress.trusted = false;
    openTab(outside('shop.ai-board'));
    await start();
    host.progress.trusted = true;
    ui.trust.fire();
    await settle();
    closeTab(outside('shop.ai-board'));
    await expectWarning(oneText('shop.ai-board'), OPEN_AGAIN, NEVER);
  });

  it('knows the files that were open before the user turned sharing on', async () => {
    settings.set('aitoolbelt.openTabs.share', false);
    openTab(outside('shop.ai-board'));
    await start();
    changeSetting('aitoolbelt.openTabs.share', true);
    await settle();
    closeTab(outside('shop.ai-board'));
    await expectWarning(oneText('shop.ai-board'), OPEN_AGAIN, NEVER);
  });

  it('comes when the tab closes while the files are still read', async () => {
    openTab(outside('shop.ai-board'));
    await start();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    // This read looks at the tabs after the file is gone.
    files.mockImplementationOnce(async () => {
      await gate;
      return [];
    });
    openTab(outside('shop.yaml'));
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    closeTab(outside('shop.ai-board'));
    release();
    await expectWarning(oneText('shop.ai-board'), OPEN_AGAIN, NEVER);
  });

  it('does not wait longer because of events that change nothing', async () => {
    openTab(outside('shop.ai-board'));
    await start();
    closeTab(outside('shop.ai-board'));
    // For example a terminal with a new title.
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(WAIT_MS / 5);
      tabEvents.tabs.fire({ opened: [], closed: [], changed: [{}] });
    }
    await reads();
    expect(warnings()).toHaveLength(1);
  });
});

describe('an OpenAPI file below workspace', () => {
  const api = (): vscode.Uri => inWorkspace('docs', 'shop.yaml');
  const workflows = (): vscode.Uri => inWorkspace('docs', 'shop.http-workflows');
  beforeEach(async () => {
    await put(api(), OPEN_API);
  });

  it('gives none without a workflow file beside it', async () => {
    openTab(api());
    await start();
    closeTab(api());
    await expectNone();
  });

  it('names the workflow file beside it, and opens the OpenAPI file again', async () => {
    await put(workflows(), '{}');
    host.progress.message.mockResolvedValue(OPEN_AGAIN);
    openTab(api(), { viewType: 'aitoolbelt.apiClient' });
    await start();
    closeTab(api());
    await expectWarning(oneText('shop.http-workflows'), OPEN_AGAIN, NEVER);
    await vi.waitFor(() => {
      expect(openedAgain()).toEqual([api().toString()]);
    });
  });

  it('gives none while the workflow file is open itself', async () => {
    await put(workflows(), '{}');
    openTab(api());
    openTab(workflows());
    await start();
    closeTab(api());
    await expectNone();
  });

  it('counts the workflow file once when both tabs close', async () => {
    await put(workflows(), '{}');
    openTab(api());
    openTab(workflows());
    await start();
    closeTab(api());
    closeTab(workflows());
    await expectWarning(oneText('shop.http-workflows'), OPEN_AGAIN, NEVER);
  });

  it('gives none when both files are in .aitools', async () => {
    const own = inWorkspace('.aitools', 'api', 'shop.yaml');
    await put(own, OPEN_API);
    await put(inWorkspace('.aitools', 'api', 'shop.http-workflows'), '{}');
    openTab(own);
    await start();
    closeTab(own);
    await expectNone();
  });
});

describe('no warning', () => {
  it('for files of .aitools, also when they are deleted', async () => {
    const file = inWorkspace('.aitools', 'boards', 'web.ai-board');
    const deleted = inWorkspace('.aitools', 'boards', 'old.ai-board');
    await put(file, board());
    await put(deleted, board());
    openTab(file);
    openTab(deleted);
    await start();
    await fs.rm(deleted.fsPath);
    closeTab(file);
    closeTab(deleted);
    await expectNone();
  });

  it('for a workflow file while the OpenAPI file beside it is open', async () => {
    await put(outside('shop.http-workflows'), '{}');
    openTab(outside('shop.yaml'));
    openTab(outside('shop.http-workflows'));
    await start();
    closeTab(outside('shop.http-workflows'));
    await expectNone();
  });

  it('without an environment', async () => {
    openTab(outside('shop.ai-board'));
    await start();
    host.progress.folders.length = 0;
    closeTab(outside('shop.ai-board'));
    await expectNone();
  });

  it.each(['bridge.enabled', 'openTabs.share', 'openTabs.warnOnClose'])(
    'when %s is off',
    async (name) => {
      openTab(outside('shop.ai-board'));
      await start();
      settings.set('aitoolbelt.' + name, false);
      closeTab(outside('shop.ai-board'));
      await expectNone();
    },
  );

  it('for a board that is not for agents, also when it is deleted', async () => {
    await put(outside('shop.ai-board'), board({ agentAccess: false }));
    await put(outside('old.ai-board'), board({ agentAccess: false }));
    openTab(outside('shop.ai-board'));
    openTab(outside('old.ai-board'));
    await start();
    await fs.rm(outside('old.ai-board').fsPath);
    closeTab(outside('shop.ai-board'));
    closeTab(outside('old.ai-board'));
    await expectNone();
  });

  it('for a board that is not for agents since a moment', async () => {
    openTab(outside('shop.ai-board'));
    await start();
    await put(outside('shop.ai-board'), board({ agentAccess: false }));
    closeTab(outside('shop.ai-board'));
    await expectNone();
  });

  it('for a file that was never shared', async () => {
    await put(outside('package.json'), '{}');
    openTab(outside('package.json'));
    openTab(outside('notes.md'));
    await start();
    closeTab(outside('package.json'));
    closeTab(outside('notes.md'));
    await expectNone();
  });

  it('for a tab that moves to another group, also in several events', async () => {
    openTab(outside('shop.ai-board'));
    await start();
    closeTab(outside('shop.ai-board'));
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    openTab(outside('shop.ai-board'), { column: 2 });
    await expectNone();
  });

  it('for a preview tab that is replaced by a file or by the settings', async () => {
    openTab(outside('shop.ai-board'), { isPreview: true });
    openTab(outside('shop.yaml'), { isPreview: true, column: 2 });
    await start();
    closeTab(outside('shop.ai-board'));
    openTab(outside('notes.md'), { isPreview: true });
    closeTab(outside('shop.yaml'), 2);
    openInput(undefined, 2);
    await expectNone();
  });

  it.each(['file', 'folder'])('for a renamed %s, which is still known then', async (kind) => {
    openTab(outside('shop.ai-board'));
    await start();
    const isFile = kind === 'file';
    const oldUri = isFile ? outside('shop.ai-board') : at('outside');
    const newUri = isFile ? outside('store.ai-board') : at('new');
    const newFile = isFile ? newUri : at('new', 'shop.ai-board');
    await fs.rename(oldUri.fsPath, newUri.fsPath);
    closeTab(outside('shop.ai-board'));
    openTab(newFile);
    tabEvents.renamed.fire({ files: [{ oldUri, newUri }] });
    await expectNone();
    closeTab(newFile);
    await expectWarning(oneText(path.basename(newFile.fsPath)), OPEN_AGAIN, NEVER);
  });

  it.each(['shop.txt', 'shop.json'])(
    'after a rename to %s, because agents lost the file at the rename',
    async (name) => {
      openTab(outside('shop.ai-board'));
      await start();
      await fs.rename(outside('shop.ai-board').fsPath, outside(name).fsPath);
      closeTab(outside('shop.ai-board'));
      openTab(outside(name));
      const change = { oldUri: outside('shop.ai-board'), newUri: outside(name) };
      tabEvents.renamed.fire({ files: [change] });
      await settle();
      closeTab(outside(name));
      await expectNone();
    },
  );

  it('for a file that is open again before the message', async () => {
    openTab(outside('shop.ai-board'));
    await start();
    closeTab(outside('shop.ai-board'));
    // This read looked at the tabs before the file is open again.
    files.mockImplementationOnce(() => {
      openTab(outside('shop.ai-board'));
      return Promise.resolve([]);
    });
    await expectNone();
  });

  it('when the window closes before the 500 ms are over', async () => {
    openTab(outside('shop.ai-board'));
    await start();
    closeTab(outside('shop.ai-board'));
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    closeWindow();
    await expectNone();
  });

  it('when the window closes while the files are read', async () => {
    openTab(outside('shop.ai-board'));
    await start();
    closeTab(outside('shop.ai-board'));
    vi.advanceTimersByTime(WAIT_MS);
    closeWindow();
    await expectNone();
  });
});

describe('the buttons', () => {
  it('opens all files again with their editors, in the old group if it is there', async () => {
    host.progress.message.mockResolvedValue(OPEN_AGAIN);
    openTab(outside('notes.md'), { column: 2 });
    openTab(outside('shop.ai-board'), { viewType: BOARD_VIEW, column: 2 });
    openTab(outside('shop.yaml'), { column: 3 });
    await start();
    closeTab(outside('shop.ai-board'), 2);
    closeTab(outside('shop.yaml'), 3);
    await settle();
    await vi.waitFor(() => {
      expect(openedAgain()).toHaveLength(2);
    });
    const [first, second] = host.progress.executeCommand.mock.calls;
    // Not as a preview: the second file would replace the first one.
    expect(first).toEqual([
      ...['vscode.openWith', outside('shop.ai-board'), BOARD_VIEW],
      { viewColumn: 2, preview: false },
    ]);
    expect(second).toEqual([
      ...['vscode.openWith', outside('shop.yaml'), 'default'],
      { viewColumn: vscode.ViewColumn.Active, preview: false },
    ]);
  });

  it('has no Open Again for a deleted file', async () => {
    openTab(outside('shop.ai-board'));
    await start();
    await fs.rm(outside('shop.ai-board').fsPath);
    closeTab(outside('shop.ai-board'));
    await expectWarning(oneText('shop.ai-board'), NEVER);
  });

  it('opens only the files that are still there', async () => {
    host.progress.message.mockResolvedValue(OPEN_AGAIN);
    openTab(outside('shop.ai-board'));
    openTab(outside('shop.yaml'));
    await start();
    await fs.rm(outside('shop.ai-board').fsPath);
    closeTab(outside('shop.ai-board'));
    closeTab(outside('shop.yaml'));
    await settle();
    await vi.waitFor(() => {
      expect(openedAgain()).toEqual([outside('shop.yaml').toString()]);
    });
  });

  it('turns the warning off in the settings of the user', async () => {
    host.progress.message.mockResolvedValue(NEVER);
    openTab(outside('shop.ai-board'));
    await start();
    closeTab(outside('shop.ai-board'));
    await settle();
    await vi.waitFor(() => {
      expect(settingUpdates).toEqual([
        ['aitoolbelt.openTabs.warnOnClose', false, vscode.ConfigurationTarget.Global],
      ]);
    });
    expect(openedAgain()).toEqual([]);
  });
});
