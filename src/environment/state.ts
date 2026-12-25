// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { DEFAULT_AGENT_IDS, isAgentId, type AgentId } from './agents';

/**
 * Data that the extension keeps in `globalState`. It is shared by all VS Code windows,
 * so one window can hand work over to a new window.
 */

const KEY_PENDING_SETUPS = 'aitoolbelt.pendingSetups';
const KEY_LAST_AGENTS = 'aitoolbelt.lastAgents';
const KEY_LAST_OPEN_TARGET = 'aitoolbelt.lastOpenTarget';
const KEY_OLD_LAYOUT_NOTE = 'aitoolbelt.oldLayoutNoteShown';
const KEY_CONFIG_HASH_NOTE = 'aitoolbelt.configHashNoteShown';

/** A pending setup is ignored after this time. */
export const PENDING_SETUP_MAX_AGE_MS = 15 * 60 * 1000;

export interface PendingSetup {
  /** `Uri.toString()` of the environment folder. */
  folderUri: string;
  /** Time of creation, `Date.now()`. */
  createdAt: number;
}

function readPendingSetups(memento: vscode.Memento): PendingSetup[] {
  const value = memento.get<unknown>(KEY_PENDING_SETUPS);
  return Array.isArray(value) ? (value as PendingSetup[]) : [];
}

export async function addPendingSetup(memento: vscode.Memento, setup: PendingSetup): Promise<void> {
  const others = readPendingSetups(memento).filter((s) => s.folderUri !== setup.folderUri);
  await memento.update(KEY_PENDING_SETUPS, [...others, setup]);
}

/**
 * Finds and removes the pending setup for one of the given folders.
 * Old entries are removed too.
 */
export async function takePendingSetup(
  memento: vscode.Memento,
  folderUris: readonly string[],
  now = Date.now(),
): Promise<PendingSetup | undefined> {
  const fresh = readPendingSetups(memento).filter(
    (s) => now - s.createdAt <= PENDING_SETUP_MAX_AGE_MS,
  );
  const found = fresh.find((s) => folderUris.includes(s.folderUri));
  const rest = fresh.filter((s) => s !== found);
  await memento.update(KEY_PENDING_SETUPS, rest.length > 0 ? rest : undefined);
  return found;
}

export function getLastAgents(memento: vscode.Memento): AgentId[] {
  const value = memento.get<unknown>(KEY_LAST_AGENTS);
  if (Array.isArray(value)) {
    return value.filter(isAgentId);
  }
  return [...DEFAULT_AGENT_IDS];
}

export async function setLastAgents(memento: vscode.Memento, agents: AgentId[]): Promise<void> {
  await memento.update(KEY_LAST_AGENTS, agents);
}

/**
 * Values per environment folder, stored in `workspaceState` as `{ [folderUri]: value }`.
 */
function getForFolder(memento: vscode.Memento, key: string, folderUri: string): unknown {
  const map = memento.get<unknown>(key);
  return typeof map === 'object' && map !== null
    ? (map as Record<string, unknown>)[folderUri]
    : undefined;
}

async function setForFolder(
  memento: vscode.Memento,
  key: string,
  folderUri: string,
  value: unknown,
): Promise<void> {
  const map = memento.get<unknown>(key);
  const current = typeof map === 'object' && map !== null ? (map as Record<string, unknown>) : {};
  await memento.update(key, { ...current, [folderUri]: value });
}

/** The command that was opened last in this environment, for example "claude" or "zsh". */
export function getLastOpenTarget(memento: vscode.Memento, folderUri: string): string | undefined {
  const value = getForFolder(memento, KEY_LAST_OPEN_TARGET, folderUri);
  return typeof value === 'string' ? value : undefined;
}

export async function setLastOpenTarget(
  memento: vscode.Memento,
  folderUri: string,
  command: string,
): Promise<void> {
  await setForFolder(memento, KEY_LAST_OPEN_TARGET, folderUri, command);
}

/** True if the note about the old layout was already shown for this environment. */
export function wasOldLayoutNoteShown(memento: vscode.Memento, folderUri: string): boolean {
  return getForFolder(memento, KEY_OLD_LAYOUT_NOTE, folderUri) === true;
}

export async function setOldLayoutNoteShown(
  memento: vscode.Memento,
  folderUri: string,
): Promise<void> {
  await setForFolder(memento, KEY_OLD_LAYOUT_NOTE, folderUri, true);
}

/** The config hash for which the "configuration changed" note was shown last. */
export function getConfigHashNote(memento: vscode.Memento, folderUri: string): string | undefined {
  const value = getForFolder(memento, KEY_CONFIG_HASH_NOTE, folderUri);
  return typeof value === 'string' ? value : undefined;
}

export async function setConfigHashNote(
  memento: vscode.Memento,
  folderUri: string,
  hash: string,
): Promise<void> {
  await setForFolder(memento, KEY_CONFIG_HASH_NOTE, folderUri, hash);
}

const KEY_BRIDGE_CONSENT = 'aitoolbelt.bridgeConsent';

/** Answer to "Set up the VS Code bridge?" for this environment ('yes', 'no' or not asked yet). */
export function getBridgeConsent(
  memento: vscode.Memento,
  folderUri: string,
): 'yes' | 'no' | undefined {
  const value = getForFolder(memento, KEY_BRIDGE_CONSENT, folderUri);
  return value === 'yes' || value === 'no' ? value : undefined;
}

export async function setBridgeConsent(
  memento: vscode.Memento,
  folderUri: string,
  value: 'yes' | 'no',
): Promise<void> {
  await setForFolder(memento, KEY_BRIDGE_CONSENT, folderUri, value);
}

const KEY_BRIDGE_SETUP = 'aitoolbelt.bridgeSetupDone';

/** What the bridge setup last did for this environment (extension version and agents). */
export function getBridgeSetupDone(memento: vscode.Memento, folderUri: string): string | undefined {
  const value = getForFolder(memento, KEY_BRIDGE_SETUP, folderUri);
  return typeof value === 'string' ? value : undefined;
}

export async function setBridgeSetupDone(
  memento: vscode.Memento,
  folderUri: string,
  value: string | undefined,
): Promise<void> {
  await setForFolder(memento, KEY_BRIDGE_SETUP, folderUri, value);
}
