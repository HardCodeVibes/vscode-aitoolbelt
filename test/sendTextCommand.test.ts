// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendToTarget: vi.fn<(target: unknown, text: string, submit: boolean) => Promise<void>>(),
}));

vi.mock('vscode', () => ({
  Uri: vi.fn(),
  l10n: { t: (text: string) => text },
  window: {
    activeTextEditor: {
      document: { uri: 'file:///a', getText: () => 'Hello', offsetAt: () => 0 },
      selections: [],
    },
    visibleTextEditors: [],
    showWarningMessage: vi.fn(),
  },
}));
vi.mock('../src/environment/detection', () => ({
  findEnvironmentFolders: () => Promise.resolve([{ name: 'env' }]),
}));
vi.mock('../src/prompts/targets', () => {
  const target = { terminal: { exitStatus: undefined } };
  return {
    findAgentTargets: () => [target],
    pickAgentTarget: () => Promise.resolve(target),
    sendToTarget: mocks.sendToTarget,
    targetLabel: () => 'Claude Code (env)',
  };
});
vi.mock('../src/commands/openCodingEnvironment', () => ({ OPEN_COMMAND_ID: 'open' }));

import { sendTextCommand } from '../src/commands/sendText';

describe('sendTextCommand', () => {
  beforeEach(() => {
    mocks.sendToTarget.mockReset();
  });

  it('ignores a second run while the first one still sends', async () => {
    mocks.sendToTarget.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await Promise.all([sendTextCommand(true), sendTextCommand(true)]);
    expect(mocks.sendToTarget).toHaveBeenCalledTimes(1);
  });

  it('can send again after a run, also after an error', async () => {
    mocks.sendToTarget.mockRejectedValueOnce(new Error('closed'));
    await expect(sendTextCommand(false)).rejects.toThrow('closed');
    await sendTextCommand(false);
    expect(mocks.sendToTarget).toHaveBeenCalledTimes(2);
  });
});
