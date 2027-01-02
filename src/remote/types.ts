// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Types and limits of the remote control. Pure: imports nothing that needs Node.js. */

export { MAX_ALL_IMAGES_BYTES, MAX_IMAGE_BYTES, MAX_IMAGES } from '../images/format';

/** The same times as the bridge uses for its windows. */
export const HEARTBEAT_MS = 30_000;
export const MAX_AGE_MS = 90_000;
/** A window that crashed with a lock must not block the others for ever. */
export const LOCK_MAX_AGE_MS = 10_000;

export type Access = 'computer' | 'network';

export interface RemoteState {
  version: 1;
  port: number;
  access: Access;
  /** Chosen address of the local network. */
  address?: string | undefined;
  /** Internet address without a path, when forwarding was asked for. */
  tunnel?: string | undefined;
  /** The host asks VS Code for the internet address, or got none. */
  forward?: 'waiting' | 'failed' | undefined;
  hostId?: string;
  startedAt: number;
}

export interface WindowEntry {
  id: string;
  port: number;
  token: string;
  updatedAt: number;
  focusedAt: number;
}

/** The header with the key of the page. */
export const KEY_HEADER = 'X-Remote-Key';

export interface SessionEntry {
  /** Of the session key in the cookie. */
  hash: string;
  /** Of the key that the page sends in KEY_HEADER. */
  keyHash: string;
  device: string;
  createdAt: number;
  usedAt: number;
}

/** What the page "Remote Control" shows. */
export interface RemoteStatus {
  isOn: boolean;
  isHost: boolean;
  state?: RemoteState;
  windowCount: number;
  hasPassword: boolean;
  devices: { hash: string; device: string; usedAt: number }[];
  certificate?: { validUntil: number; fingerprint: string };
  userName: string;
  /** The user allowed devices to type in terminals. For all windows. */
  isInputAllowed: boolean;
}

export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
export const MAX_FOUND = 100;

/**
 * What a close would do. The phone sends back the kind that its warning was for.
 * `terminal`: only windows with an older version still have terminals in their tabs.
 */
export type CloseKind = 'saved' | 'unsaved' | 'untitled' | 'terminal' | 'other';

export interface TabView {
  id: string;
  label: string;
  /** Folder inside the workspace, or the path of a file outside. */
  description?: string;
  icon: 'code' | 'text' | 'terminal' | 'other';
  hasText: boolean;
  isUnsaved: boolean;
  /** The visible tab of its group. A group has none while it shows a terminal. */
  isActive: boolean;
  close: CloseKind;
}

export interface WindowView {
  id: string;
  name?: string;
  isFocused: boolean;
  focusedAt: number;
  folders: { name: string; path: string }[];
  /** Without the terminals. */
  groups: TabView[][];
  terminals: TerminalView[];
}

export interface TabText {
  label: string;
  /** Language ID of VS Code. Empty when VS Code did not load the file yet: use the file name then. */
  language: string;
  fileName: string;
  text: string;
  isCut: boolean;
}

/** A picture that a Markdown file shows. The window decides the type from the bytes. */
export interface RemotePicture {
  type: string;
  /** Base64. */
  data: string;
}

export interface FolderView {
  entries: { name: string; isFolder: boolean; isOpen: boolean }[];
}

export interface FoundFile {
  /** Index in the folders of the window. */
  folder: number;
  /** Below the folder, with "/" between the parts. */
  path: string;
}

/** Text with one look in a line of a terminal. */
export interface ScreenPart {
  text: string;
  /** 0 to 255 of the palette, or `#rrggbb`. Without it: the normal color. */
  fg?: number | string;
  bg?: number | string;
  /** Letters in this order: `b` bold, `d` dim, `i` italic, `u` underline, `v` inverse. */
  style?: string;
}

/** The screen of a terminal, or what changed since an older version of it. */
export interface ScreenUpdate {
  version: string;
  cols: number;
  /** Lines have numbers that never change while they exist. This is the oldest one. */
  first: number;
  /** One after the last line. */
  end: number;
  lines: { index: number; parts: ScreenPart[] }[];
  /** `lines` has all lines, and older lines are not valid any more. */
  isWhole: boolean;
}

/** A screen as the phone shows it. */
export interface TerminalScreenView extends ScreenUpdate {
  /** The start of the output is gone. */
  isCut: boolean;
  /** The size is only a guess, and the program that runs now needs the right one. */
  canBeWrong: boolean;
}

export interface TerminalView {
  /** Belongs to the terminal, also when it gets a new name. */
  id: string;
  name: string;
  /** Name of the AI agent, for example "Claude Code". */
  agent?: string;
  /** What runs now, in one line. */
  command?: string;
  isRunning: boolean;
  /**
   * `screen`: all of it. `commands`: only the output of commands.
   * `old`: opened by an older version, without a recording. `none`: cannot be shown.
   */
  show: 'screen' | 'commands' | 'old' | 'none';
  /** Without the switch of the user, which is the same for all terminals. */
  canType: boolean;
  /** It takes pictures: AI ToolBelt opened an agent in the container in it. */
  canAttach: boolean;
}

/** The only keys that the phone can press. It can never send its own codes. */
export type TerminalKey = 'escape' | 'tab' | 'up' | 'down' | 'enter' | 'interrupt';

/** Characters of one text for a terminal. */
export const MAX_INPUT_LENGTH = 10_000;

/**
 * - `input-off`: the user did not allow input, or does not trust the folder.
 * - `not-shown`: the output of this terminal cannot be shown, so it gets no input too.
 * - `no-image`: a picture is wrong or cannot be saved, or this terminal takes none. Nothing was typed.
 */
export type RemoteError =
  | 'gone'
  | 'changed'
  | 'no-text'
  | 'not-saved'
  | 'not-found'
  | 'ask-on-computer'
  | 'input-off'
  | 'not-shown'
  | 'no-image';

export type Result<T> = { ok: true; value: T } | { ok: false; error: RemoteError };
