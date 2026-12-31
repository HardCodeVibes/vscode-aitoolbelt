// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** One terminal of this window: what the phone sees of it, and the input for it. */

import { randomUUID } from 'node:crypto';

import * as vscode from 'vscode';

import { findAgentByCommand } from '../environment/agents';
import { decodeImage } from '../images/base64';
import { saveImage } from '../images/saveImage';
import { cleanForPaste, SUBMIT_DELAY_MS, toPasteSequence } from '../prompts/send';
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_INPUT_LENGTH,
  type RemoteError,
  type Result,
  type TerminalKey,
  type TerminalScreenView,
  type TerminalView,
} from '../remote/types';
import { agentOfLine, keyCode, textCodes } from './input';
import { LOOK_MS, Recording } from './recorded';
import { containerTerminal, savedAgent, savedRecording, type SavedRecording } from './remember';
import { ShellOutput } from './shells';
import { Throttle } from './throttle';
import { isKnownShell, isTask, runningCommand } from './watch';

/** Docker needs a moment until the recording of a new terminal exists. */
const NEW_MS = 30_000;
/** VS Code tells a moment later that a terminal closed. */
const CLOSE_WAIT_MS = 2000;
/** Names and commands are only one line on the phone. */
const MAX_LABEL_LENGTH = 200;

/** Random, so an id of an earlier session never names a terminal of this one. */
const ids = new WeakMap<vscode.Terminal, string>();

function idOf(terminal: vscode.Terminal): string {
  const id = ids.get(terminal) ?? randomUUID();
  ids.set(terminal, id);
  return id;
}

export const failed = (error: RemoteError): { ok: false; error: RemoteError } => ({
  ok: false,
  error,
});
const DONE = { ok: true, value: undefined } as const;

function label(text: string): string {
  return (
    text
      .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
      .trim()
      .slice(0, MAX_LABEL_LENGTH)
      // The cut can split a character.
      .replace(/\p{Cs}$/u, '')
  );
}

export interface OpenTerminalOptions {
  context: vscode.ExtensionContext;
  /** Asked again before each input. An error means no. */
  isInputAllowed(): Promise<boolean>;
  /** The text of dist/follower.js. */
  script(): Promise<string>;
  viewChanged(): void;
  /** At most 5 times per second, and only while somebody looks. */
  screenChanged(): void;
}

export class OpenTerminal {
  readonly id: string;
  /** When this window opened it. Known limit: only when the remote control was on then. */
  openedAt: number | undefined;
  /** AI ToolBelt opened it in the container. Missing also when VS Code lost the options. */
  private readonly container: ReturnType<typeof containerTerminal>;
  private agent: string | undefined;
  private recording: Recording | undefined;
  /** Folder of the coding environment. */
  private folder: string | undefined;
  private shell: ShellOutput | undefined;
  private hasIntegration: boolean;
  /** The last request for the screen. */
  private lookedAt: number | undefined;
  /** The input, one after the other. Never rejects. */
  private input: Promise<unknown> = Promise.resolve();
  private readonly screenEvents: Throttle;
  private isDisposed = false;
  private setClosed = (): void => undefined;
  private readonly closed = new Promise<void>((resolve) => {
    this.setClosed = resolve;
  });

  constructor(
    private readonly terminal: vscode.Terminal,
    private readonly options: OpenTerminalOptions,
  ) {
    this.id = idOf(terminal);
    this.container = containerTerminal(terminal);
    this.agent = findAgentByCommand(this.container?.command[0] ?? '')?.label;
    this.hasIntegration = terminal.shellIntegration !== undefined;
    this.screenEvents = new Throttle(() => {
      options.screenChanged();
    });
    if (this.container?.recording) {
      this.recording = this.makeRecording(this.container.recording);
    } else if (!this.container) {
      // Without a process, there is no recording.
      this.findSaved().catch(() => undefined);
    }
  }

  /** VS Code does not have it any more, or the remote control is off. */
  get isGone(): boolean {
    return this.isDisposed || this.isClosed;
  }

  view(): TerminalView {
    const { container, id, show, terminal } = this;
    const command = container?.command.join(' ') ?? runningCommand(terminal)?.commandLine.value;
    const isRecording = show === 'screen' && this.recording?.state === 'open';
    const isShell = show === 'commands';
    // An agent in a shell counts only while it runs. How a text is typed does not depend on it.
    const agent = this.agent ?? (isShell ? agentOfLine(command ?? '')?.label : undefined);
    return {
      id,
      name: label(terminal.name),
      ...(agent !== undefined && { agent }),
      ...(agent === undefined && command !== undefined && { command: label(command) }),
      isRunning: isRecording || (isShell && command !== undefined),
      show,
      canType: vscode.workspace.isTrusted && (isRecording || (isShell && this.isShellShown)),
      canAttach: isRecording && this.agent !== undefined,
    };
  }

  /** Rejects when the output cannot be read now, for example without Docker. */
  async screen(since?: string): Promise<Result<TerminalScreenView>> {
    const { recording, show } = this;
    this.lookedAt = Date.now();
    if (show === 'commands') {
      const shell = this.shellOutput();
      await shell.settle();
      return this.isGone
        ? failed('gone')
        : {
            ok: true,
            value: { ...shell.screen.update(since), isCut: false, canBeWrong: shell.canBeWrong },
          };
    }
    if (show !== 'screen' || !recording) {
      return failed('not-shown');
    }
    const canRead = await recording.look();
    if (this.isGone) {
      return failed('gone');
    }
    if (recording.state === 'missing') {
      return failed('not-shown');
    }
    if (!canRead) {
      throw new Error('The output cannot be read now.');
    }
    return {
      ok: true,
      value: { ...recording.screen.update(since), isCut: recording.isCut, canBeWrong: false },
    };
  }

  /**
   * Types the text and presses Enter. Rejects when there is nothing to type, or too much. The
   * pictures are Base64. The agent gets the path of each one, before the text.
   */
  async text(text: string, images: readonly string[] = []): Promise<Result<void>> {
    const hasText = cleanForPaste(text).trim() !== '';
    if (text.length > MAX_INPUT_LENGTH || (!hasText && images.length === 0)) {
      throw new Error('This text cannot be typed into a terminal.');
    }
    return this.type(async () => {
      const inputs: string[] = [];
      if (images.length > 0) {
        const paths = await this.saveImages(images);
        if (!paths) {
          return failed('no-image');
        }
        // The save took time.
        const problem = await this.inputProblem();
        if (problem) {
          return failed(problem);
        }
        // The space keeps the path apart from what comes next.
        inputs.push(...paths.map((path) => toPasteSequence(`${path} `)));
      }
      if (hasText) {
        inputs.push(textCodes(text, this.isPaste));
      }
      // From the first one on nothing stops the Enter, also not the switch: else a half message
      // stays in the terminal.
      for (const input of inputs) {
        this.terminal.sendText(input, false);
        // A program needs a moment to finish the paste.
        await new Promise((resolve) => setTimeout(resolve, SUBMIT_DELAY_MS));
        if (this.isClosed) {
          return failed('gone');
        }
      }
      this.terminal.sendText('\r', false);
      return DONE;
    });
  }

  key(key: TerminalKey): Promise<Result<void>> {
    return this.type(() => {
      // Known limit: after a cut, the mode of the arrow keys is unknown until the program sets it.
      const usesCursorKeys =
        this.show === 'screen' ? this.recording?.screen.usesCursorKeys : this.shell?.usesCursorKeys;
      this.terminal.sendText(keyCode(key, usesCursorKeys ?? false), false);
      return DONE;
    });
  }

  /** Also for terminals that cannot be shown. */
  async close(): Promise<Result<void>> {
    this.terminal.dispose();
    let timer: NodeJS.Timeout | undefined;
    const end = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_WAIT_MS);
    });
    await Promise.race([this.closed, end]);
    clearTimeout(timer);
    return this.isClosed ? DONE : failed('changed');
  }

  integrationChanged(): void {
    // It also comes for each new folder of the shell.
    if (!this.hasIntegration) {
      this.hasIntegration = true;
      this.options.viewChanged();
    }
  }

  commandStarted(execution: vscode.TerminalShellExecution): void {
    if (this.show === 'commands') {
      this.shellOutput().start(execution);
      this.options.viewChanged();
    }
  }

  /** Also for a command that started before the remote control. */
  commandEnded(execution: vscode.TerminalShellExecution): void {
    if (this.show === 'commands') {
      this.shell?.end(execution);
      this.options.viewChanged();
      // The warning of a wrong picture goes away.
      this.screenChanged();
    }
  }

  dispose(): void {
    this.isDisposed = true;
    this.recording?.dispose();
    this.shell?.dispose();
    this.screenEvents.stop();
    this.setClosed();
  }

  private get isClosed(): boolean {
    return (
      this.terminal.exitStatus !== undefined || !vscode.window.terminals.includes(this.terminal)
    );
  }

  private get show(): TerminalView['show'] {
    const { container, recording, terminal } = this;
    if ('pty' in terminal.creationOptions) {
      return 'none';
    }
    if (container && !recording) {
      return 'old';
    }
    // VS Code gives tasks shell integration too.
    if (!container && isTask(terminal)) {
      return 'none';
    }
    // A shell with integration runs on this computer, so an old process ID cannot be right.
    if (!container && terminal.shellIntegration) {
      return 'commands';
    }
    // Reading a recording runs Docker in the folder.
    return recording && recording.state !== 'missing' && vscode.workspace.isTrusted
      ? 'screen'
      : 'none';
  }

  /** One message for a program that knows pasted text, else each line is one command. */
  private get isPaste(): boolean {
    if (this.show !== 'screen' || !this.recording) {
      return this.shell?.usesPaste ?? false;
    }
    // After a cut, the modes of the program are unknown. Without its options, the terminal is most
    // likely an agent of an older version: there, each line would be an own message.
    return (
      this.agent !== undefined ||
      this.recording.screen.usesPaste ||
      (this.container === undefined && this.recording.isCut)
    );
  }

  /** Runs after all input that came before, and only when input is allowed at that moment. */
  private type(send: () => Result<void> | Promise<Result<void>>): Promise<Result<void>> {
    const result = this.input.then(async () => {
      const problem = await this.inputProblem();
      if (problem) {
        return failed(problem);
      }
      try {
        return await send();
      } catch {
        // VS Code does not know this terminal any more.
        return failed('gone');
      }
    });
    this.input = result.catch(() => undefined);
    return result;
  }

  /** After this, nothing may wait before the first `sendText`: else it can be wrong there. */
  private async inputProblem(): Promise<RemoteError | undefined> {
    const isAllowed = await this.options.isInputAllowed().catch(() => false);
    if (this.isGone) {
      return 'gone';
    }
    if (!isAllowed || !vscode.workspace.isTrusted) {
      return 'input-off';
    }
    return this.isShown ? undefined : 'not-shown';
  }

  /** Paths in the container. `undefined`: a picture is wrong, or this terminal takes none. */
  private async saveImages(images: readonly string[]): Promise<string[] | undefined> {
    const { folder } = this;
    if (!this.view().canAttach || folder === undefined || images.length > MAX_IMAGES) {
      return undefined;
    }
    const files = images.map((image) => decodeImage(image, MAX_IMAGE_BYTES));
    if (!files.every((file) => file !== undefined)) {
      return undefined;
    }
    const paths: string[] = [];
    try {
      for (const file of files) {
        paths.push(await saveImage(folder, file, MAX_IMAGE_BYTES));
      }
    } catch {
      return undefined;
    }
    return paths;
  }

  /**
   * Nobody types into a terminal that they cannot see. The start of a recording also proves that
   * a terminal after a reload is the right one.
   */
  private get isShown(): boolean {
    const { recording, show } = this;
    return (
      (show === 'commands' && this.isShellShown) ||
      (show === 'screen' && recording?.state === 'open' && recording.hasStarted)
    );
  }

  /** The shell is idle, or the phone has the output of its program from the start on. */
  private get isShellShown(): boolean {
    const running = runningCommand(this.terminal);
    return (
      isKnownShell(this.terminal) && (running === undefined || this.shell?.reads(running) === true)
    );
  }

  /**
   * After a reload of the window, the options of a terminal can be missing. VS Code can also have
   * put the path of the default shell into them, so a path does not say that this is a shell.
   */
  private async findSaved(): Promise<void> {
    if ('pty' in this.terminal.creationOptions) {
      return;
    }
    const saved = savedRecording(this.options.context, await this.terminal.processId);
    if (saved && !this.isGone) {
      this.recording = this.makeRecording(saved);
      this.agent = savedAgent(saved)?.label;
      this.options.viewChanged();
    }
  }

  private makeRecording({ id, folder }: SavedRecording): Recording {
    this.folder = folder;
    return new Recording({
      id,
      cwd: folder,
      script: () => this.options.script(),
      isNew: () =>
        this.container !== undefined &&
        this.openedAt !== undefined &&
        Date.now() - this.openedAt < NEW_MS,
      changed: () => {
        this.screenChanged();
      },
      ended: () => {
        this.options.viewChanged();
      },
    });
  }

  private shellOutput(): ShellOutput {
    this.shell ??= new ShellOutput(() => {
      this.screenChanged();
    });
    return this.shell;
  }

  /** Quiet while nobody looks: an open page asks every 20 s. */
  private screenChanged(): void {
    if (!this.isDisposed && this.lookedAt !== undefined && Date.now() - this.lookedAt < LOOK_MS) {
      this.screenEvents.call();
    }
  }
}
