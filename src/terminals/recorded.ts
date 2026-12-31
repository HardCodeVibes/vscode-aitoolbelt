// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The screen of one recorded terminal. It has no `vscode` import. */

import { follow, type Follower, type FollowMessage } from './follow';
import { TerminalScreen } from './screen';

/** The follower ends this long after the last request. */
export const LOOK_MS = 60_000;
/** After a failure, the next try comes at the earliest after this time. */
const RETRY_MS = 5000;
/** A request waits at most this long for the first output. */
const OUTPUT_WAIT_MS = 1500;
/**
 * And so long in all without any message: the container looks 2 s for a recording before it says
 * that there is none. With the time for the emulator, this MUST be below the 5 s of a call.
 */
const START_WAIT_MS = 3500;
const EMULATOR_WAIT_MS = 1000;
/** Until the recording tells the size. */
const COLS = 120;
const ROWS = 30;

export interface RecordingOptions {
  /** Id of the recording. */
  id: string;
  /** Folder of the coding environment. */
  cwd: string;
  /** Gives the text of dist/follower.js. */
  script(): Promise<string>;
  /** The terminal was opened just now: the container may not have the recording yet. */
  isNew(): boolean;
  /** The picture is different, or cannot be read any more. */
  changed(): void;
  /** `state` is different. */
  ended(): void;
}

/** One start of the follower. */
interface Session {
  follower?: Follower;
  /** Ends with the first output, with the session, or after a short time. */
  ready: Promise<void>;
  setReady(): void;
}

async function atMost(work: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const end = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work, end]);
  clearTimeout(timer);
}

export class Recording {
  readonly screen = new TerminalScreen(COLS, ROWS);
  /**
   * - `closed`: it ended. The last screen stays readable.
   * - `missing`: there is none, for example because the container has no `script`.
   */
  state: 'open' | 'closed' | 'missing' = 'open';
  /** The start of the output is gone. Then nobody knows the modes that the program set there. */
  isCut = false;
  /** The recording exists, so this terminal is the one that the phone shows. */
  hasStarted = false;
  private session: Session | undefined;
  private failedAt: number | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  /** Sizes and data go to the screen one after the other. */
  private work: Promise<void> = Promise.resolve();

  constructor(private readonly options: RecordingOptions) {}

  /**
   * Somebody looks: brings the screen up to date. `false`: the output cannot be read now.
   * Known limit: with very much output, the first answer can be an older picture. The rest comes
   * a moment later, with events.
   */
  async look(): Promise<boolean> {
    if (this.state === 'open') {
      if (!this.session) {
        if (this.failedAt !== undefined && Date.now() - this.failedAt < RETRY_MS) {
          return false;
        }
        this.session = this.begin();
      }
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        this.stop();
      }, LOOK_MS);
      this.session.follower?.keep();
      await this.session.ready;
    }
    await atMost(this.work, EMULATOR_WAIT_MS);
    return this.session !== undefined || this.state !== 'open';
  }

  /** The screen stays as it is. */
  stop(): void {
    clearTimeout(this.idleTimer);
    const { session } = this;
    this.session = undefined;
    session?.follower?.stop();
    session?.setReady();
  }

  dispose(): void {
    this.stop();
    this.screen.dispose();
  }

  private begin(): Session {
    let setReady = (): void => undefined;
    const first = new Promise<void>((resolve) => {
      setReady = resolve;
    });
    const session: Session = { ready: this.waitFor(first), setReady };
    this.start(session).catch(() => {
      this.end(session, 'failed');
    });
    return session;
  }

  private async waitFor(first: Promise<void>): Promise<void> {
    await atMost(first, OUTPUT_WAIT_MS);
    if (!this.hasStarted) {
      await atMost(first, START_WAIT_MS - OUTPUT_WAIT_MS);
    }
  }

  private async start(session: Session): Promise<void> {
    const script = await this.options.script();
    if (this.session !== session) {
      return;
    }
    session.follower = follow({
      id: this.options.id,
      cwd: this.options.cwd,
      script,
      on: (message) => {
        if (this.session === session) {
          this.take(message);
          if (message.kind === 'data') {
            session.setReady();
          }
        }
      },
      onEnd: (reason) => {
        this.end(session, reason);
      },
    });
    session.follower.keep();
  }

  private take(message: FollowMessage): void {
    this.hasStarted ||= message.kind === 'start';
    this.work = this.work.then(() => this.apply(message)).catch(() => undefined);
  }

  private async apply(message: FollowMessage): Promise<void> {
    switch (message.kind) {
      case 'start':
        this.screen.reset();
        this.isCut = message.isCut;
        break;
      case 'size':
        this.screen.resize(message.cols, message.rows);
        break;
      case 'data':
        await this.screen.write(Buffer.from(message.data, 'base64'));
        // A new size and an empty screen come with data directly after them.
        this.options.changed();
        break;
      case 'end':
        break;
    }
  }

  private end(session: Session, reason: 'closed' | 'failed'): void {
    if (this.session !== session) {
      return;
    }
    this.stop();
    if (reason === 'failed' || (!this.hasStarted && this.options.isNew())) {
      this.failedAt = Date.now();
      this.options.changed();
    } else {
      this.state = this.hasStarted ? 'closed' : 'missing';
      this.options.ended();
    }
  }
}
