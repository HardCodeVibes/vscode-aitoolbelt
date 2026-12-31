// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The typed texts, the pictures and the requests of all terminals. They live longer than the page of a terminal:
 * an answer can come after the user left it. Only in memory, never in the storage or the history.
 */

import {
  MAX_ALL_IMAGES_BYTES,
  MAX_IMAGES,
  type TerminalKey,
  type WindowView,
} from '../../remote/types';
import { SignedOutError, type RemoteClient } from './client';
import { isRefused, terminalProblem } from './problems';
import { shrinkPicture, toBase64 } from './shrinkPicture';
import { t } from './strings';
import { isSameTerminal, type OpenTerminal } from './usePlace';

/** So many keys can wait for the running request. */
const MAX_WAITING = 10;

export interface Picture {
  id: number;
  /** Missing while the page still makes it smaller. */
  ready?: {
    /** "blob:" address of the preview. */
    url: string;
    /** Base64. */
    data: string;
    /** Bytes, before Base64. */
    size: number;
  };
}

/** Photos need much memory, so there is only one at a time, for all terminals. */
let lastPicture: Promise<void> = Promise.resolve();
let pictureCount = 0;

export interface InputView {
  text: string;
  pictures: readonly Picture[];
  /** Why a file is not in `pictures`. */
  pictureProblem?: string | undefined;
  isSendingPictures: boolean;
  problem?: string | undefined;
  isRunning: boolean;
  /** No more keys can wait. */
  isFull: boolean;
}

/** The parts of the sent text that are still at the start and at the end of `now`. */
function kept(now: string, sent: string): { start: number; end: number } {
  let start = 0;
  while (start < sent.length && now[start] === sent[start]) {
    start++;
  }
  return { start, end: sent.length - start };
}

/** All of the sent text is there, and at most one piece of new text around it or in it. */
function holds(now: string, sent: string): boolean {
  return now.length >= sent.length && now.endsWith(sent.slice(kept(now, sent).start));
}

function withoutSent(now: string, sent: string): string {
  const { start, end } = kept(now, sent);
  return now.slice(start, now.length - end);
}

interface Page {
  /** The state of the page is old, or the session ended. */
  changed: () => void;
  /** Something failed that the user does not see any more. */
  failed: (text: string) => void;
}

/** The input of one terminal. Each request needs a tap: nothing is ever sent again by itself. */
export class TerminalInputState {
  private view: InputView = {
    text: '',
    pictures: [],
    isSendingPictures: false,
    isRunning: false,
    isFull: false,
  };
  private readonly listeners = new Set<() => void>();
  private waiting: TerminalKey[] = [];
  /** The text on its way, as long as the field still has it. */
  private sent: string | undefined;
  private shown = 0;
  /** The problem is one where nothing arrived. */
  private isRefusal = false;

  constructor(
    private readonly client: RemoteClient,
    readonly terminal: OpenTerminal,
    private readonly page: Page,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly current = (): InputView => this.view;

  get isShown(): boolean {
    return this.shown > 0;
  }

  /** While the user sees this terminal. Returns how to end it. */
  readonly show = (): (() => void) => {
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') {
        this.dropKeys(); // They would arrive when the phone wakes up.
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.shown++;
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      this.shown--;
      this.dropKeys();
    };
  };

  setText(text: string): void {
    if (this.sent !== undefined && !holds(text, this.sent)) {
      this.sent = undefined; // From here on, all of it is new.
    }
    this.change({ text });
  }

  /** As many as there is room for. */
  addPictures(files: readonly Blob[]): void {
    const { pictures } = this.view;
    const room = MAX_IMAGES - pictures.length;
    const added = files.slice(0, room).map((file) => ({ file, id: ++pictureCount }));
    this.change({
      pictures: [...pictures, ...added.map(({ id }) => ({ id }))],
      pictureProblem: files.length > room ? t('At most {0} pictures.', MAX_IMAGES) : undefined,
    });
    for (const { file, id } of added) {
      lastPicture = lastPicture.then(() => this.prepare(id, file));
    }
  }

  /** The user wants to add more than there is room for. */
  refusePicture(): void {
    this.change({ pictureProblem: t('At most {0} pictures.', MAX_IMAGES) });
  }

  removePicture(id: number): void {
    this.dropPictures(this.view.pictures.filter((picture) => picture.id === id));
    this.change({ pictureProblem: undefined });
  }

  /** Nobody sees this terminal again. */
  dispose(): void {
    this.dropPictures(this.view.pictures);
  }

  private hasPicture(id: number): boolean {
    return this.view.pictures.some((picture) => picture.id === id);
  }

  /** Never fails. The user can remove the picture meanwhile. */
  private async prepare(id: number, file: Blob): Promise<void> {
    if (!this.hasPicture(id)) {
      return;
    }
    try {
      const blob = await shrinkPicture(file);
      const data = await toBase64(blob);
      if (this.hasPicture(id)) {
        const { size } = blob;
        const all = this.view.pictures.reduce((sum, { ready }) => sum + (ready?.size ?? 0), size);
        if (all > MAX_ALL_IMAGES_BYTES) {
          this.removePicture(id);
          this.change({ pictureProblem: t('The pictures are too large.') });
          return;
        }
        const ready = { url: URL.createObjectURL(blob), data, size };
        this.change({
          pictures: this.view.pictures.map((other) => (other.id === id ? { id, ready } : other)),
        });
      }
    } catch {
      if (this.hasPicture(id)) {
        this.removePicture(id);
        this.change({
          pictureProblem: t('This file is not a picture that the browser can read.'),
        });
      }
    }
  }

  private dropPictures(dropped: readonly Picture[]): void {
    const ids = dropped.map(({ id }) => id);
    const { pictures } = this.view;
    this.change({ pictures: pictures.filter(({ id }) => !ids.includes(id)) });
    for (const { id, ready } of pictures) {
      if (ready && ids.includes(id)) {
        URL.revokeObjectURL(ready.url);
      }
    }
  }

  /** Without `withPictures`, they stay here. */
  sendText(withPictures: boolean): void {
    const { text, isRunning } = this.view;
    const pictures = withPictures ? this.view.pictures : [];
    const images = pictures.flatMap(({ ready }) => ready?.data ?? []);
    if (isRunning || images.length < pictures.length) {
      return;
    }
    const { windowId, terminalId } = this.terminal;
    this.sent = text;
    const hasImages = images.length > 0;
    this.change({ isSendingPictures: hasImages, pictureProblem: undefined });
    void this.run(
      () => this.client.sendText(windowId, terminalId, text, ...(hasImages ? [images] : [])),
      t('Not sure if the text arrived. Look at the terminal first.'),
      () => {
        if (this.sent !== undefined) {
          this.change({ text: withoutSent(this.view.text, this.sent) });
        }
        this.dropPictures(pictures);
      },
    );
  }

  /** Quick taps wait for each other, so they arrive in their order. */
  sendKey(key: TerminalKey): void {
    if (!this.view.isRunning) {
      this.runKey(key);
    } else if (this.waiting.length < MAX_WAITING) {
      this.waiting.push(key);
      this.change({ isFull: this.waiting.length === MAX_WAITING });
    }
  }

  /** Never later: the screen is another one then. */
  dropKeys(): void {
    this.waiting = [];
    this.change({ isFull: false });
  }

  /** The hint of a terminal without input says it better. "Not sure" stays with its text. */
  forgetRefusal(): void {
    if (this.isRefusal) {
      this.change({ problem: undefined });
    }
  }

  private runKey(key: TerminalKey): void {
    const { windowId, terminalId } = this.terminal;
    void this.run(
      () => this.client.sendKey(windowId, terminalId, key),
      t('Not sure if the key arrived. Look at the terminal first.'),
    );
  }

  private async run(
    request: () => Promise<void>,
    notSure: string,
    done?: () => void,
  ): Promise<void> {
    this.change({ isRunning: true, problem: undefined });
    let failure: { error: unknown } | undefined;
    try {
      await request();
      done?.();
    } catch (error) {
      failure = { error };
    }
    this.sent = undefined;
    this.change({ isRunning: false, isSendingPictures: false });
    if (failure) {
      this.dropKeys();
      this.fail(failure.error, notSure);
      return;
    }
    const next = this.waiting.shift();
    if (next !== undefined) {
      this.change({ isFull: false });
      this.runKey(next);
    }
  }

  private fail(error: unknown, notSure: string): void {
    if (error instanceof SignedOutError) {
      this.page.changed();
      return;
    }
    this.isRefusal = isRefused(error);
    const problem = this.isRefusal ? terminalProblem(error) : notSure;
    this.change({ problem });
    if (!this.isShown) {
      this.page.failed(t('{0}: {1}', this.terminal.label, problem));
    }
    if (this.isRefusal) {
      this.page.changed();
    }
  }

  private change(more: Partial<InputView>): void {
    const old = this.view;
    const next = { ...old, ...more };
    if ((Object.keys(more) as (keyof InputView)[]).some((key) => next[key] !== old[key])) {
      this.view = next;
      this.listeners.forEach((listener) => {
        listener();
      });
    }
  }
}

export class TerminalInputs {
  private states: TerminalInputState[] = [];

  constructor(
    private readonly client: RemoteClient,
    private readonly page: Page,
  ) {}

  of(terminal: OpenTerminal): TerminalInputState {
    let state = this.states.find((other) => isSameTerminal(other.terminal, terminal));
    if (!state) {
      state = new TerminalInputState(this.client, terminal, this.page);
      this.states.push(state);
    }
    return state;
  }

  /** A window that is not there can come back, and the open terminal can be missing for a moment. */
  forgetClosed(windows: WindowView[]): void {
    this.keep(({ terminal, isShown }) => {
      const window = windows.find(({ id }) => id === terminal.windowId);
      return isShown || !window || window.terminals.some(({ id }) => id === terminal.terminalId);
    });
  }

  /** Another user can sign in now. */
  clear(): void {
    this.keep(() => false);
  }

  private keep(isKept: (state: TerminalInputState) => boolean): void {
    const old = this.states;
    this.states = old.filter(isKept);
    for (const state of old) {
      if (!this.states.includes(state)) {
        state.dispose();
      }
    }
  }
}
