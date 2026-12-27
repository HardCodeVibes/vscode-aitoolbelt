// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// What the prompt form sends, asks and stores, and in which order.

import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  targets: [] as unknown[],
  pick: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  send: vi.fn<(...args: unknown[]) => Promise<void>>(),
}));

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/promptVscode')>('./helpers/promptVscode')
  ).fakeVscode(),
);
vi.mock('../src/prompts/targets', () => ({
  findAgentTargets: () => mocks.targets,
  onDidChangeTargets: () => ({ dispose: () => undefined }),
  pickAgentTarget: mocks.pick,
  sendToTarget: mocks.send,
  targetLabel: () => 'Claude Code (env)',
}));

import { PROMPT_FORM_VIEW_TYPE, registerPromptEditor } from '../src/prompts/promptEditor';
import type { PromptFromWebview, PromptState, PromptToWebview } from '../src/prompts/protocol';
import { resetUi, ui } from './helpers/boardUiVscode';
import { type FakeDocument, host, openDocument, resetHost, uriOf } from './helpers/boardVscode';
import { FakeEmitter } from './helpers/progressVscode';
import {
  type PromptFolders,
  MemoryState,
  letRunEnd,
  makeFolders,
  wasRun,
  writeScript,
} from './helpers/promptVscode';

let folders: PromptFolders;
let state: MemoryState;
let script: string;
/** Everything that leaves the form, in its order. */
let events: string[];
const closers: (() => void)[] = [];

beforeEach(() => {
  resetHost();
  resetUi();
  folders = makeFolders();
  state = new MemoryState();
  script = path.join(folders.prompts, 's.ts');
  events = [];
  host.progress.folders = [{ uri: uriOf(folders.env), name: 'env' }];
  mocks.targets = [{ folder: { uri: uriOf(folders.env) }, visible: true }];
  mocks.pick.mockReset().mockImplementation(() => {
    events.push('pick');
    return Promise.resolve(mocks.targets[0]);
  });
  mocks.send.mockReset().mockImplementation((_target, text, submit) => {
    events.push(`send ${String(submit)}: ${String(text)}`);
    return Promise.resolve();
  });
});

afterEach(() => {
  closers.splice(0).forEach((close) => {
    close();
  });
  rmSync(folders.root, { recursive: true, force: true });
});

const fieldText = (field: PromptState['fields'][number]): string =>
  [field.name, field.status, field.value, field.message].filter(Boolean).join(' ');

interface Form {
  document: FakeDocument;
  states: PromptState[];
  send: (message: PromptFromWebview) => void;
  close: () => void;
}

async function openForm(text: string): Promise<Form> {
  const file = path.join(folders.prompts, 'x.ai-prompt');
  writeFileSync(file, text);
  const document = await openDocument(uriOf(file));
  registerPromptEditor({
    subscriptions: [],
    extensionUri: uriOf(folders.root),
    workspaceState: state,
  } as never);
  const provider = host.progress.providers.get(PROMPT_FORM_VIEW_TYPE) as {
    resolveCustomTextEditor: (document: unknown, panel: unknown) => void;
  };
  const messages = new FakeEmitter();
  const closed = new FakeEmitter();
  const states: PromptState[] = [];
  provider.resolveCustomTextEditor(document, {
    visible: true,
    viewColumn: 1,
    webview: {
      cspSource: 'test:',
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: messages.event,
      postMessage: (message: PromptToWebview) => {
        states.push(message.state);
        events.push(`state: ${message.state.fields.map(fieldText).join(', ')}`);
        return Promise.resolve(true);
      },
    },
    onDidChangeViewState: new FakeEmitter().event,
    onDidDispose: closed.event,
  });
  const close = (): void => {
    closed.fire();
  };
  closers.push(close);
  return {
    document,
    states,
    send: (message) => {
      messages.fire(message);
    },
    close,
  };
}

/** Waits until nothing left the form for longer than its delay of 200 ms. */
async function quiet(): Promise<void> {
  let count: number;
  do {
    count = events.length;
    await new Promise((resolve) => setTimeout(resolve, 350));
  } while (count !== events.length);
}

/**
 * A run that waits and a run that is going are the same step here: how many states show it depends
 * on the speed of the machine.
 */
const stepsOf = (): string[] =>
  events
    .map((event) => event.replace(' Waits for the other scripts.', ''))
    .filter((event, index, all) => event !== all[index - 1]);

const valuesOf = (): unknown => Object.values(state.get('aitoolbelt.promptValues') ?? {})[0];

it('stores typed text and shows it', async () => {
  const form = await openForm('Hello ${Name}');
  form.send({ type: 'ready' });
  await quiet();
  form.send({ type: 'setValue', name: 'Name', value: 'Ada' });
  form.send({ type: 'setValue', name: 'Other', value: 'x' });
  form.send({ type: 'setValue', name: 'Name', value: 'x'.repeat(1_000_001) });
  await quiet();
  expect(events).toEqual(['state: Name empty', 'state: Name ok Ada']);
  expect(form.states.at(-1)?.preview).toBe('Hello Ada');
  expect(valuesOf()).toEqual({ Name: 'Ada' });
});

it('asks before scripts run on their own', async () => {
  writeScript(script);
  const form = await openForm("${S:script:'./s.ts'}");
  form.send({ type: 'ready' });
  await quiet();
  form.send({ type: 'approveScripts' });
  await quiet();
  expect(wasRun(script)).toBe(false);
  expect(events).toEqual(['state: S needsApproval']);

  host.progress.message.mockResolvedValue('Always Run');
  form.send({ type: 'approveScripts' });
  await quiet();
  expect(host.progress.message.mock.calls).toEqual(
    Array(2).fill([
      'warning',
      'Scripts in this file run on this computer with your rights. An AI agent in the container can change files in the workspace folder. Run scripts in this file always?',
      { modal: true },
      'Always Run',
    ]),
  );
  expect(stepsOf().slice(1)).toEqual(['state: S running', 'state: S ok run 1']);
  expect(Object.values(state.get('aitoolbelt.promptScriptsApproved') as object)).toEqual([true]);
});

it('runs one script by hand, without an approval for all', async () => {
  writeScript(script, true);
  const form = await openForm("${S:script:'./s.ts'}");
  form.send({ type: 'ready' });
  await quiet();
  form.send({ type: 'runScript', name: 'S' });
  await quiet();
  form.send({ type: 'cancelScript', name: 'S' });
  await quiet();
  letRunEnd(script, 1);
  await vi.waitFor(() => {
    expect(existsSync(`${script}.ended`)).toBe(true);
  });
  await quiet();
  expect(stepsOf()).toEqual([
    'state: S needsApproval',
    'state: S running',
    'state: S error The script was cancelled.',
  ]);
  expect(state.get('aitoolbelt.promptScriptsApproved')).toBeUndefined();
});

it('runs nothing in a folder without trust', async () => {
  writeScript(script);
  host.progress.trusted = false;
  const form = await openForm("${S:script:'./s.ts'}");
  form.send({ type: 'ready' });
  await quiet();
  form.send({ type: 'runScript', name: 'S' });
  form.send({ type: 'send', submit: false });
  await quiet();
  expect(wasRun(script)).toBe(false);
  expect(events).toEqual(Array(2).fill('state: S needsApproval Trust this folder to run scripts.'));
  expect(host.progress.message.mock.calls).toEqual([
    ['warning', 'Trust this folder to run the scripts of this file.'],
  ]);
});

it('chooses a file with the dialog', async () => {
  const notes = path.join(folders.prompts, 'notes.txt');
  writeFileSync(notes, 'My notes');
  const form = await openForm('${F:file}');
  form.send({ type: 'ready' });
  await quiet();
  form.send({ type: 'choosePath', name: 'F' });
  await quiet();
  expect(events).toEqual(['state: F empty']);

  ui.openDialog.mockResolvedValue([uriOf(notes)]);
  form.send({ type: 'choosePath', name: 'F' });
  await quiet();
  expect(ui.openDialog.mock.calls).toEqual(
    Array(2).fill([
      {
        defaultUri: uriOf(folders.prompts),
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        title: 'Choose a File for "F"',
        openLabel: 'Choose',
      },
    ]),
  );
  expect(events).toEqual(['state: F empty', 'state: F ok']);
  expect(form.states.at(-1)?.preview).toBe('My notes');
  // Like VS Code, `fsPath` has a small drive letter on Windows.
  expect(valuesOf()).toEqual({ F: uriOf(notes).fsPath });
});

it('refuses a file of another machine', async () => {
  ui.openDialog.mockResolvedValue([uriOf(script).with({ scheme: 'vscode-local' })]);
  const form = await openForm('${F:file}');
  form.send({ type: 'ready' });
  await quiet();
  form.send({ type: 'choosePath', name: 'F' });
  await quiet();
  expect(host.progress.message).toHaveBeenCalledExactlyOnceWith(
    'warning',
    expect.stringMatching(/^Choose a file on the same machine as the coding environment\./),
  );
  expect(events).toEqual(['state: F empty']);
  expect(valuesOf()).toBeUndefined();
});

it('runs approved scripts again before it sends', async () => {
  writeScript(script);
  host.progress.message.mockResolvedValue('Always Run');
  const form = await openForm("${S:script:'./s.ts'}");
  form.send({ type: 'ready' });
  form.send({ type: 'approveScripts' });
  await quiet();
  events = [];
  form.document.type("New: ${S:script:'./s.ts'}");
  form.send({ type: 'send', submit: true });
  await quiet();
  expect(stepsOf()).toEqual([
    'state: S running',
    'state: S ok run 2',
    'pick',
    'send true: New: run 2',
    'state: S ok run 2',
  ]);
});

it('runs a script again when its argument changes', async () => {
  const other = path.join(folders.prompts, 'other.ts');
  writeScript(script);
  writeScript(other);
  host.progress.message.mockResolvedValue('Always Run');
  const form = await openForm("${S:script:'./s.ts'}");
  form.send({ type: 'ready' });
  form.send({ type: 'approveScripts' });
  await quiet();
  expect(wasRun(other)).toBe(false);
  events = [];
  form.document.type("${S:script:'./other.ts'}");
  await quiet();
  expect(stepsOf()).toEqual(['state: S running', 'state: S ok run 1']);
  expect(wasRun(other)).toBe(true);
});

it('ends the scripts and stays silent after the form is closed', async () => {
  writeScript(script, true);
  const form = await openForm("${S:script:'./s.ts'}");
  form.send({ type: 'ready' });
  form.send({ type: 'runScript', name: 'S' });
  await quiet();
  form.send({ type: 'runScript', name: 'S' });
  await quiet();
  const count = events.length;
  form.close();
  letRunEnd(script, 1);
  letRunEnd(script, 2);
  await quiet();
  expect(events).toHaveLength(count);
});
