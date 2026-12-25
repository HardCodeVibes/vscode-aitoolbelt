// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakePanel {
  title: string;
  options: { viewColumn: number; preserveFocus: boolean };
  webview: {
    html: string;
    cspSource: string;
    asWebviewUri: (uri: unknown) => unknown;
    postMessage: (message: Record<string, unknown>) => Promise<boolean>;
    onDidReceiveMessage: (listener: (message: unknown) => void) => void;
  };
  reveal: (column: unknown, preserveFocus: boolean) => void;
  onDidDispose: (listener: () => void) => void;
  posted: Record<string, unknown>[];
  send: (message: unknown) => void;
  close: () => void;
}

const mocks = vi.hoisted(() => ({
  panels: [] as unknown[],
  revealed: [] as unknown[],
  state: { trusted: true, targets: [] as unknown[], folders: [] as unknown[] },
  showWarningMessage: vi.fn<(...args: unknown[]) => Promise<string | undefined>>(),
  showErrorMessage: vi.fn<(...args: unknown[]) => Promise<string | undefined>>(),
  showInformationMessage: vi.fn<(...args: unknown[]) => Promise<string | undefined>>(),
  showSaveDialog: vi.fn<(options: { defaultUri: { fsPath: string } }) => Promise<unknown>>(),
  writeText: vi.fn<(text: string) => Promise<void>>(),
  sendToTarget: vi.fn<(target: unknown, text: string, submit: boolean) => Promise<void>>(),
  pickAgentTarget: vi.fn<() => Promise<unknown>>(),
}));

vi.mock('vscode', async () => {
  const nodeFs = await import('node:fs/promises');
  const nodePath = await import('node:path');
  interface Uri {
    scheme: string;
    fsPath: string;
    toString: () => string;
  }
  const toUri = (fsPath: string): Uri => ({ scheme: 'file', fsPath, toString: () => fsPath });
  const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };
  return {
    FileType,
    ViewColumn: { Active: -1 },
    Uri: {
      file: toUri,
      joinPath: (uri: Uri, ...parts: string[]) => toUri(nodePath.join(uri.fsPath, ...parts)),
    },
    l10n: {
      t: (text: string, ...args: unknown[]) =>
        text.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)])),
    },
    env: { language: 'en', clipboard: { writeText: mocks.writeText } },
    workspace: {
      get isTrusted() {
        return mocks.state.trusted;
      },
      get workspaceFolders() {
        return mocks.state.folders;
      },
      fs: {
        stat: async (uri: Uri) => {
          const link = (await nodeFs.lstat(uri.fsPath)).isSymbolicLink();
          const stat = await nodeFs.stat(uri.fsPath).catch(() => undefined);
          const type = stat?.isDirectory() === true ? FileType.Directory : FileType.File;
          return { type: link ? type | FileType.SymbolicLink : type, size: stat?.size ?? 0 };
        },
        readFile: (uri: Uri) => nodeFs.readFile(uri.fsPath),
        writeFile: (uri: Uri, data: Uint8Array) => nodeFs.writeFile(uri.fsPath, data),
        createDirectory: (uri: Uri) => nodeFs.mkdir(uri.fsPath, { recursive: true }),
      },
    },
    window: {
      showWarningMessage: mocks.showWarningMessage,
      showErrorMessage: mocks.showErrorMessage,
      showInformationMessage: mocks.showInformationMessage,
      showSaveDialog: mocks.showSaveDialog,
      createWebviewPanel: (_type: string, title: string, options: FakePanel['options']) => {
        let onMessage: (message: unknown) => void = () => undefined;
        let onDispose: () => void = () => undefined;
        const panel: FakePanel = {
          title,
          options,
          posted: [],
          webview: {
            html: '',
            cspSource: 'src',
            asWebviewUri: (uri) => uri,
            postMessage: (message) => {
              panel.posted.push(message);
              return Promise.resolve(true);
            },
            onDidReceiveMessage: (listener) => {
              onMessage = listener;
            },
          },
          reveal: (_column, preserveFocus) => {
            mocks.revealed.push([panel.title, preserveFocus]);
          },
          onDidDispose: (listener) => {
            onDispose = listener;
          },
          send: (message) => {
            onMessage(message);
          },
          close: () => {
            onDispose();
          },
        };
        mocks.panels.push(panel);
        return panel;
      },
    },
  };
});
vi.mock('../src/prompts/targets', () => ({
  findAgentTargets: () => mocks.state.targets,
  pickAgentTarget: mocks.pickAgentTarget,
  sendToTarget: mocks.sendToTarget,
}));

import * as vscode from 'vscode';

import { ensureMockupsFolder, resetMockups, showMockupsTool } from '../src/mockups/showMockups';

const FOLDER = '/workspace/.aitools/mockups';
const panels = mocks.panels as FakePanel[];
let base: string;
let mockups: string;
let environment: vscode.Uri;
let context: vscode.ExtensionContext;

function mockup(name: string): Record<string, unknown> {
  return { path: `${FOLDER}/${name}.html`, title: `Title ${name}`, device: 'smartphone' };
}

function show(...names: string[]) {
  return showMockupsTool(context, environment, { designs: names.map(mockup) });
}

function panel(index: number): FakePanel {
  const found = panels[index];
  if (!found) {
    throw new Error(`no panel ${index}`);
  }
  return found;
}

function last(target: FakePanel, type: string): Record<string, unknown> | undefined {
  return target.posted.findLast((message) => message['type'] === type);
}

beforeEach(async () => {
  resetMockups();
  vi.clearAllMocks();
  panels.length = 0;
  mocks.revealed.length = 0;
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-show-'));
  mockups = path.join(base, 'env', 'workspace', '.aitools', 'mockups');
  await fs.mkdir(mockups, { recursive: true });
  await fs.mkdir(path.join(base, 'ext', 'dist', 'webview'), { recursive: true });
  await fs.writeFile(path.join(base, 'ext', 'dist', 'webview', 'mockup-runtime.js'), 'runtime()');
  await fs.writeFile(path.join(base, 'ext', 'dist', 'webview', 'mockup-export.js'), 'library()');
  for (const name of ['a', 'b', 'c']) {
    await fs.writeFile(path.join(mockups, `${name}.html`), `<p>${name}</p>`);
  }
  environment = vscode.Uri.file(path.join(base, 'env'));
  context = {
    extensionUri: vscode.Uri.file(path.join(base, 'ext')),
  } as unknown as vscode.ExtensionContext;
  const target = { terminal: { exitStatus: undefined } };
  mocks.state.trusted = true;
  mocks.state.targets = [target];
  mocks.state.folders = [{ uri: environment, name: 'env' }];
  mocks.pickAgentTarget.mockResolvedValue(target);
  mocks.sendToTarget.mockResolvedValue(undefined);
  for (const message of [mocks.showWarningMessage, mocks.showErrorMessage]) {
    message.mockResolvedValue(undefined);
  }
  mocks.showInformationMessage.mockResolvedValue(undefined);
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

describe('showMockupsTool', () => {
  it('opens one tab per design, the first one in front, without the focus', async () => {
    const answer = await show('a', 'b');
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain('Opened 2 designs');
    expect(panels.map((p) => p.title)).toEqual(['Title a', 'Title b']);
    expect(panels.every((p) => p.options.preserveFocus)).toBe(true);
    expect(mocks.revealed).toEqual([['Title a', true]]);
    panel(1).send({ type: 'ready' });
    expect(last(panel(1), 'state')).toMatchObject({ view: { title: 'Title b', designCount: 2 } });
    await vi.waitFor(() => {
      const content = last(panel(1), 'content') as { srcdoc: string };
      expect(content.srcdoc).toContain('<script>runtime()</script><p>b</p>');
    });
  });

  it('opens nothing when one design is wrong, and does not count the call', async () => {
    await fs.writeFile(path.join(mockups, 'big.html'), 'x'.repeat(5 * 1024 * 1024 + 1));
    for (const name of ['missing', 'big', 'missing', 'big', 'missing', 'big']) {
      const answer = await show('a', name);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain(`${FOLDER}/${name}.html`);
    }
    expect(panels).toHaveLength(0);
    expect((await show('a')).isError).toBe(false);
  });

  it('does not tell the agent a path of the host when a file cannot be read', async () => {
    const read = vi
      .spyOn(vscode.workspace.fs, 'readFile')
      .mockRejectedValueOnce(new Error(`ENOENT: ${mockups}/a.html`));
    const answer = await show('a');
    read.mockRestore();
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain(`${FOLDER}/a.html`);
    expect(answer.text).not.toContain(base);
  });

  it('updates the open tab', async () => {
    await show('a', 'b');
    panel(0).send({ type: 'ready' });
    await fs.writeFile(path.join(mockups, 'a.html'), '<p>new</p>');
    await showMockupsTool(context, environment, {
      designs: [{ ...mockup('a'), title: 'New title' }],
    });
    expect(panels).toHaveLength(2);
    expect(panel(0).title).toBe('New title');
    expect(last(panel(0), 'state')).toMatchObject({ view: { revision: 2, designCount: 2 } });
    await vi.waitFor(() => {
      expect((last(panel(0), 'content') as { srcdoc: string }).srcdoc).toContain('<p>new</p>');
    });
  });

  it('refuses the 6th call in a row until the user allows more', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await show('a')).isError).toBe(false);
    }
    let click: (button: string) => void = () => undefined;
    mocks.showWarningMessage.mockReturnValue(
      new Promise((resolve) => {
        click = resolve;
      }),
    );
    const refused = await show('a');
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain('Stop now');
    await show('a');
    expect(mocks.showWarningMessage).toHaveBeenCalledTimes(1);
    click('Allow More Mockups');
    await vi.waitFor(async () => {
      expect((await show('a')).isError).toBe(false);
    });
  });

  it('runs calls one after the other, so parallel calls cannot pass the limit', async () => {
    const answers = await Promise.all(Array.from({ length: 7 }, () => show('a')));
    expect(answers.filter((answer) => !answer.isError)).toHaveLength(5);
    expect(panels).toHaveLength(1);
  });

  it('opens nothing in an untrusted workspace', async () => {
    mocks.state.trusted = false;
    expect((await show('a')).isError).toBe(true);
    expect((await show('a')).isError).toBe(true);
    expect(panels).toHaveLength(0);
    expect(mocks.showWarningMessage).toHaveBeenCalledTimes(1);
  });
});

describe('feedback', () => {
  async function withFeedback(): Promise<void> {
    await show('a', 'b');
    panel(0).send({ type: 'setFeedback', chosen: true, comment: 'Bigger', seq: 1 });
  }

  it('goes to the agent once and allows new calls', async () => {
    for (let i = 0; i < 4; i++) {
      await show('a');
    }
    await withFeedback();
    expect(last(panel(1), 'state')).toMatchObject({ view: { canSend: true } });
    panel(0).send({ type: 'sendFeedback' });
    panel(1).send({ type: 'sendFeedback' });
    await vi.waitFor(() => {
      expect(last(panel(0), 'state')).toMatchObject({
        view: { canSend: false, comment: '', chosen: true, feedbackSeq: 1 },
      });
    });
    expect(mocks.sendToTarget).toHaveBeenCalledTimes(1);
    const [, text, submit] = mocks.sendToTarget.mock.calls[0] ?? [];
    expect(submit).toBe(true);
    expect(text).toContain(`1. "Title a" (${FOLDER}/a.html): chosen. Comment: Bigger`);
    expect(text).toContain('2. "Title b"');
    expect((await show('a')).isError).toBe(false);
  });

  it('is not sent when there is nothing to send', async () => {
    await show('a');
    panel(0).send({ type: 'sendFeedback' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(mocks.pickAgentTarget).not.toHaveBeenCalled();
  });

  it('stays without an agent, and can be copied', async () => {
    mocks.state.targets = [];
    mocks.showInformationMessage.mockResolvedValue('Copy Feedback');
    await withFeedback();
    panel(0).send({ type: 'sendFeedback' });
    await vi.waitFor(() => {
      expect(mocks.writeText).toHaveBeenCalledTimes(1);
    });
    expect(mocks.writeText.mock.calls[0]?.[0]).toContain('Bigger');
    expect(last(panel(0), 'state')).toMatchObject({ view: { comment: 'Bigger', canSend: true } });
  });

  it('stays when the user cancels the picker or the terminal is gone', async () => {
    await withFeedback();
    for (const target of [undefined, { terminal: { exitStatus: { code: 0 } } }]) {
      mocks.pickAgentTarget.mockClear();
      mocks.pickAgentTarget.mockResolvedValue(target);
      panel(0).send({ type: 'sendFeedback' });
      await vi.waitFor(() => {
        expect(mocks.pickAgentTarget).toHaveBeenCalledTimes(1);
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(mocks.sendToTarget).not.toHaveBeenCalled();
    expect(mocks.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(last(panel(0), 'state')).toMatchObject({ view: { comment: 'Bigger', canSend: true } });
  });

  it('is gone after the last tab closes', async () => {
    await withFeedback();
    panel(0).close();
    panel(1).close();
    await show('a');
    panel(2).send({ type: 'ready' });
    expect(last(panel(2), 'state')).toMatchObject({ view: { revision: 1, comment: '' } });
  });
});

describe('export', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');

  it('saves files where the user wants', async () => {
    await show('a');
    const target = path.join(base, 'out.png');
    mocks.showSaveDialog.mockResolvedValue(vscode.Uri.file(target));
    panel(0).send({ type: 'save', format: 'pngFull', data: png });
    await vi.waitFor(async () => {
      expect((await fs.readFile(target)).toString('base64')).toBe(png);
    });
    expect(mocks.showSaveDialog.mock.calls[0]?.[0].defaultUri.fsPath).toBe(
      path.join(base, 'env', 'title-a.png'),
    );
    panel(0).send({ type: 'save', format: 'pngFull', data: 'AAAA' });
    panel(0).send({ type: 'save', format: 'svg', data: '<html>' });
    await vi.waitFor(() => {
      expect(mocks.showErrorMessage).toHaveBeenCalledTimes(2);
    });
    expect(mocks.showSaveDialog).toHaveBeenCalledTimes(1);
  });

  it('gives the library and all designs for a ZIP, and names missing files', async () => {
    await show('a', 'b');
    panel(0).send({ type: 'requestExportLibrary' });
    panel(0).send({ type: 'requestZipDesigns' });
    await vi.waitFor(() => {
      expect(last(panel(0), 'exportLibrary')).toMatchObject({ source: 'library()' });
      expect((last(panel(0), 'zipDesigns') as { designs: unknown[] }).designs).toHaveLength(2);
    });
    const { designs } = last(panel(0), 'zipDesigns') as { designs: { id: string }[] };
    const target = path.join(base, 'out.zip');
    mocks.showSaveDialog.mockResolvedValue(vscode.Uri.file(target));
    const size = { width: 390, height: 844 };
    panel(0).send({
      type: 'saveZip',
      items: designs.map(({ id }) => ({ id, size, svg: '<svg/>' })),
    });
    await vi.waitFor(() => {
      expect(mocks.showWarningMessage.mock.calls[0]?.[0]).toContain('title-a.png');
    });
    expect((await fs.readFile(target)).subarray(0, 2).toString()).toBe('PK');
  });

  it('writes the HTML for Figma and asks the agent', async () => {
    await show('a');
    panel(0).send({ type: 'sendToFigma', html: '<p>static</p>' });
    await vi.waitFor(() => {
      expect(mocks.sendToTarget).toHaveBeenCalledTimes(1);
    });
    const [name] = (await fs.readdir(mockups)).filter((file) => file.includes('figma'));
    expect(name).toMatch(/^a\.[0-9a-f-]{36}\.figma\.html$/);
    expect(mocks.sendToTarget.mock.calls[0]?.[1]).toContain(`${FOLDER}/${name ?? ''}`);
    expect(await fs.readFile(path.join(mockups, name ?? ''), 'utf8')).toBe('<p>static</p>');
  });

  it('refuses big HTML for the agent', async () => {
    await show('a');
    panel(0).send({ type: 'sendToFigma', html: 'x'.repeat(200 * 1024 + 1) });
    await vi.waitFor(() => {
      expect(mocks.showWarningMessage).toHaveBeenCalledTimes(1);
    });
    expect(mocks.sendToTarget).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('never writes through a symbolic link', async () => {
    // The container can swap files at any time, so the name of the new file cannot be guessed.
    await show('a');
    const secret = path.join(base, 'secret');
    await fs.writeFile(secret, 'keep');
    await fs.symlink(secret, path.join(mockups, 'a.figma.html'));
    panel(0).send({ type: 'sendToFigma', html: '<p>static</p>' });
    await vi.waitFor(() => {
      expect(mocks.sendToTarget).toHaveBeenCalledTimes(1);
    });
    expect(await fs.readFile(secret, 'utf8')).toBe('keep');

    // The folder itself is a link now.
    await fs.rename(mockups, path.join(base, 'moved'));
    await fs.symlink(path.join(base, 'moved'), mockups);
    panel(0).send({ type: 'sendToFigma', html: '<p>static</p>' });
    await vi.waitFor(() => {
      expect(mocks.showErrorMessage).toHaveBeenCalledTimes(1);
    });
    expect(mocks.sendToTarget).toHaveBeenCalledTimes(1);
  });

  it('shows fixed texts for a failed export, never text of the mockup', async () => {
    await show('a');
    const failed = { type: 'exportFailed', format: 'svg' };
    panel(0).send({ ...failed, reason: 'see [details](command:x)' });
    panel(0).send({ ...failed, reason: 'timeout' });
    await vi.waitFor(() => {
      expect(mocks.showErrorMessage).toHaveBeenCalledTimes(1);
    });
    expect(mocks.showErrorMessage.mock.calls[0]?.[0]).toContain('took too long');
  });
});

describe('ensureMockupsFolder', () => {
  it('creates only the folder and leaves an existing one alone', async () => {
    await ensureMockupsFolder(environment);
    expect((await fs.readdir(mockups)).sort()).toEqual(['a.html', 'b.html', 'c.html']);
    await fs.rm(path.join(base, 'env', 'workspace', '.aitools'), { recursive: true });
    await ensureMockupsFolder(environment);
    expect(await fs.readdir(mockups)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('does not follow symbolic links', async () => {
    const outside = path.join(base, 'outside');
    await fs.mkdir(outside);
    await fs.rm(path.join(base, 'env', 'workspace', '.aitools'), { recursive: true });
    await fs.symlink(outside, path.join(base, 'env', 'workspace', '.aitools'));
    await expect(ensureMockupsFolder(environment)).rejects.toThrow();
    expect(await fs.readdir(outside)).toEqual([]);
  });
});
