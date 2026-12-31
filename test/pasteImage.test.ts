// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ClipboardImage } from '../src/images/clipboard';

interface FakeTarget {
  terminal: { exitStatus: object | undefined };
  folder: { name: string; uri: { fsPath: string } };
  visible: boolean;
}

const target = (name: string, visible = true): FakeTarget => ({
  terminal: { exitStatus: undefined },
  folder: { name, uri: { fsPath: `/work/${name}` } },
  visible,
});

const mocks = vi.hoisted(() => ({
  env: { remoteName: undefined as string | undefined },
  window: {
    activeTerminal: undefined as object | undefined,
    showWarningMessage: vi.fn<(text: string, ...more: unknown[]) => Promise<unknown>>(),
    withProgress: (_options: unknown, work: () => unknown) => work(),
  },
  executeCommand: vi.fn(),
  folders: [] as unknown[],
  targets: [] as unknown[],
  pick: vi.fn<() => Promise<unknown>>(),
  sendToTarget: vi.fn<(target: unknown, text: string, submit: boolean) => Promise<void>>(),
  read: vi.fn<() => Promise<unknown>>(),
  save: vi.fn<(folder: string, data: Uint8Array, maxBytes: number) => Promise<string>>(),
}));
vi.mock('vscode', () => ({
  l10n: { t: (text: string) => text },
  ProgressLocation: { Window: 10 },
  env: mocks.env,
  window: mocks.window,
  commands: { executeCommand: mocks.executeCommand },
}));
vi.mock('../src/environment/detection', () => ({
  findEnvironmentFolders: () => Promise.resolve(mocks.folders),
}));
vi.mock('../src/prompts/targets', () => ({
  findAgentTargets: () => mocks.targets,
  pickAgentTarget: mocks.pick,
  sendToTarget: mocks.sendToTarget,
  targetLabel: () => 'Claude Code (env)',
}));
vi.mock('../src/commands/openCodingEnvironment', () => ({ OPEN_COMMAND_ID: 'open' }));
vi.mock('../src/images/clipboard', () => ({ readClipboardImage: mocks.read }));
vi.mock('../src/images/saveImage', () => ({ saveImage: mocks.save }));

import { pasteImageCommand } from '../src/commands/pasteImage';

const DATA = Buffer.from('picture');
const PATH = '/workspace/.aitools/images/a.png';
const platform = process.platform;
const setPlatform = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value });
};
const warnings = (): string[] => mocks.window.showWarningMessage.mock.calls.map(([text]) => text);

describe('pasteImageCommand', () => {
  beforeEach(() => {
    mocks.env.remoteName = undefined;
    mocks.window.activeTerminal = undefined;
    mocks.window.showWarningMessage.mockReset().mockResolvedValue(undefined);
    mocks.executeCommand.mockReset();
    const one = target('env');
    mocks.folders = [one.folder];
    mocks.targets = [one];
    mocks.pick.mockReset().mockResolvedValue(one);
    mocks.sendToTarget.mockReset().mockResolvedValue();
    mocks.read.mockReset().mockResolvedValue({ kind: 'image', data: DATA });
    mocks.save.mockReset().mockResolvedValue(PATH);
  });

  afterEach(() => {
    setPlatform(platform);
  });

  it('pastes the path and a space, without Enter', async () => {
    await pasteImageCommand();
    expect(mocks.save).toHaveBeenCalledWith('/work/env', DATA, 10 * 1024 * 1024);
    expect(mocks.sendToTarget.mock.calls).toEqual([[mocks.targets[0], `${PATH} `, false]]);
    expect(warnings()).toEqual([]);
  });

  it('uses the focused terminal when it is an agent', async () => {
    const [first, second] = [target('one'), target('two')];
    mocks.targets = [first, second];
    mocks.window.activeTerminal = second.terminal;
    await pasteImageCommand();
    expect(mocks.pick).not.toHaveBeenCalled();
    expect(mocks.save.mock.calls[0]?.[0]).toBe('/work/two');
    // A shell, or an agent behind another tab.
    mocks.window.activeTerminal = {};
    await pasteImageCommand();
    mocks.targets = [first, { ...second, visible: false }];
    mocks.window.activeTerminal = second.terminal;
    await pasteImageCommand();
    expect(mocks.pick).toHaveBeenCalledTimes(2);
  });

  it.each<[Exclude<ClipboardImage['kind'], 'image'>, RegExp]>([
    ['none', /no picture in the clipboard/],
    ['too-big', /too big.*10 MB/],
    ['failed', /could not be read/],
  ])('says what is wrong: %s', async (kind, message) => {
    mocks.read.mockResolvedValue({ kind });
    await pasteImageCommand();
    expect(warnings()).toEqual([expect.stringMatching(message)]);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.sendToTarget).not.toHaveBeenCalled();
  });

  it.each<[NodeJS.Platform, RegExp]>([
    ['linux', /wl-clipboard.*xclip/],
    ['darwin', /program of the system/],
    ['win32', /program of the system/],
  ])('says which program is missing: %s', async (value, message) => {
    setPlatform(value);
    mocks.read.mockResolvedValue({ kind: 'no-program' });
    await pasteImageCommand();
    expect(warnings()).toEqual([expect.stringMatching(message)]);
  });

  it('does not read the clipboard of another computer', async () => {
    mocks.env.remoteName = 'ssh-remote';
    await pasteImageCommand();
    expect(warnings()).toEqual([expect.stringMatching(/remote window/)]);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('offers to open an agent', async () => {
    mocks.targets = [];
    mocks.window.showWarningMessage.mockResolvedValue('Open Coding Environment');
    await pasteImageCommand();
    expect(mocks.executeCommand).toHaveBeenCalledWith('open');
    mocks.folders = [];
    await pasteImageCommand();
    expect(warnings()[1]).toMatch(/^No coding environment found/);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('pastes nothing when the user cancels or the agent closes', async () => {
    mocks.pick.mockResolvedValue(undefined);
    await pasteImageCommand();
    expect(mocks.save).not.toHaveBeenCalled();
    const closed = target('env');
    mocks.pick.mockResolvedValue(closed);
    mocks.save.mockImplementation(() => {
      closed.terminal.exitStatus = {};
      return Promise.resolve(PATH);
    });
    await pasteImageCommand();
    expect(warnings()).toEqual(['The AI agent was closed. Nothing was sent.']);
    expect(mocks.sendToTarget).not.toHaveBeenCalled();
  });

  it('gives a clear error without details, and ignores a held key', async () => {
    mocks.save.mockRejectedValueOnce(new Error('EACCES /secret'));
    await expect(pasteImageCommand()).rejects.toThrow(/^The picture could not be saved/);
    await Promise.all([pasteImageCommand(), pasteImageCommand()]);
    expect(mocks.sendToTarget).toHaveBeenCalledTimes(1);
  });
});

describe('Paste image in package.json', () => {
  const read = (name: string): string => readFileSync(path.join(__dirname, '..', name), 'utf8');
  const { contributes } = JSON.parse(read('package.json')) as {
    contributes: {
      commands: { command: string; title: string; category?: string }[];
      keybindings: object[];
      menus: Record<string, { command?: string; when?: string }[]>;
      configurationDefaults: Record<string, unknown>;
    };
  };
  const names = JSON.parse(read('package.nls.json')) as Record<string, string>;
  const ID = 'aitoolbelt.pasteImage';

  it('is in the palette and has a key in the terminal', () => {
    expect(contributes.commands).toContainEqual({
      command: ID,
      title: '%command.pasteImage.title%',
      category: '%command.category%',
    });
    expect(names['command.pasteImage.title']).toBe('Paste image into agent');
    expect(contributes.menus['commandPalette']).toContainEqual({
      command: ID,
      when: 'aitoolbelt.hasCodingEnvironment',
    });
    expect(contributes.keybindings).toContainEqual({
      command: ID,
      key: 'ctrl+alt+v',
      mac: 'cmd+alt+v',
      when: 'terminalFocus && aitoolbelt.hasCodingEnvironment',
    });
    // Without this, VS Code sends the key to the agent on Windows and Linux.
    expect(contributes.configurationDefaults).toEqual({
      'terminal.integrated.commandsToSkipShell': [ID],
    });
  });
});
