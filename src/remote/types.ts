// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Types and limits of the remote control. Pure: imports nothing. */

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
}

export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
export const MAX_FOUND = 100;

/** What a close would do. The phone sends back the kind that its warning was for. */
export type CloseKind = 'saved' | 'unsaved' | 'untitled' | 'terminal' | 'other';

export interface TabView {
  id: string;
  label: string;
  /** Folder inside the workspace, or the path of a file outside. */
  description?: string;
  icon: 'code' | 'text' | 'terminal' | 'other';
  hasText: boolean;
  isUnsaved: boolean;
  /** The visible tab of its group. So each group has one. */
  isActive: boolean;
  close: CloseKind;
}

export interface WindowView {
  id: string;
  name?: string;
  isFocused: boolean;
  focusedAt: number;
  folders: { name: string; path: string }[];
  groups: TabView[][];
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

export type RemoteError =
  'gone' | 'changed' | 'no-text' | 'not-saved' | 'not-found' | 'ask-on-computer';

export type Result<T> = { ok: true; value: T } | { ok: false; error: RemoteError };
