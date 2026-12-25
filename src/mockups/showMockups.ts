// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The MCP tool vscode_show_design_mockups: opens the designs, keeps their state and sends the
// feedback of the user.
//
// No endless loops (CLAUDE.md): text goes into the agent terminal only right after a click of the
// user, and the agent can call the tool only a few times in a row (callLimit.ts).
import { randomUUID } from 'node:crypto';

import * as vscode from 'vscode';

import type { CallResponse } from '../bridge/protocol';
import { parseShowMockupsArgs, toWorkspaceParts } from '../bridge/tools';
import { findAgentTargets, pickAgentTarget, sendToTarget } from '../prompts/targets';
import { ensureEnvironmentFolder } from '../utils/folders';
import { checkCall, countAccepted, type CallCount } from './callLimit';
import { MAX_FIGMA_AGENT_BYTES, figmaPath } from './exportFiles';
import { MOCKUPS_FOLDER, checkMockupPath } from './files';
import { externalAddresses, prepareMockup } from './html';
import { MockupPanel } from './mockupPanels';
import type { MockupFromWebview, MockupView } from './protocol';
import { saveExport, saveHtml, saveZip, showExportFailed } from './saveExports';
import {
  applyCall,
  canSend,
  closeDesign,
  markSent,
  setFeedback,
  type LoadedMockup,
  type MockupDesign,
  type MockupSet,
} from './sets';
import { feedbackText, figmaAgentText, limitText, noticeText, shownText } from './texts';

const MAX_FILE_BYTES = 5 * 1024 * 1024;

// The state of this window. The tabs do not come back after a reload, so nothing is stored.
let sets: MockupSet[] = [];
const panels = new Map<string, MockupPanel>();
const calls = new Map<string, CallCount>();
/** The number of the last feedback message per design with a tab. */
const feedbackSeqs = new Map<string, number>();
/** Environments with a shown warning that the folder is not trusted. */
const trustWarnings = new Set<string>();
let queue: Promise<unknown> = Promise.resolve();
/** Two overlapping sends would mix their pastes and Enter keys. */
let sending = false;

/** Only for tests. */
export function resetMockups(): void {
  sets = [];
  panels.clear();
  calls.clear();
  feedbackSeqs.clear();
  trustWarnings.clear();
  sending = false;
}

function fail(text: string): CallResponse {
  return { isError: true, text };
}

function showError(error: unknown): void {
  const text = error instanceof Error ? error.message : String(error);
  void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', noticeText(text)));
}

/** Calls run one after the other, so they cannot pass the limit or open a design twice. */
export function showMockupsTool(
  context: vscode.ExtensionContext,
  environment: vscode.Uri,
  rawArgs: Record<string, unknown>,
): Promise<CallResponse> {
  const next = queue.then(() => showMockups(context, environment, rawArgs));
  queue = next.catch(() => undefined);
  return next;
}

async function showMockups(
  context: vscode.ExtensionContext,
  environment: vscode.Uri,
  rawArgs: Record<string, unknown>,
): Promise<CallResponse> {
  const parsed = parseShowMockupsArgs(rawArgs);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  const key = environment.toString();
  if (!vscode.workspace.isTrusted) {
    // Once is enough: an agent can call the tool again and again.
    if (!trustWarnings.has(key)) {
      trustWarnings.add(key);
      void vscode.window.showWarningMessage(
        vscode.l10n.t('An AI agent wants to show design mockups. Trust this folder to see them.'),
      );
    }
    return fail(
      'The user did not trust this folder in VS Code, so no design was opened. Do not call this tool again. Ask the user to trust the folder.',
    );
  }
  if (!['file', 'vscode-remote'].includes(environment.scheme)) {
    return fail('This window does not support files from the container.');
  }
  const check = checkCall(calls.get(key), Date.now());
  setCalls(key, check.state);
  if (!check.allowed) {
    if (check.notify) {
      void askToAllowMore(key).catch(showError);
    }
    return fail(limitText());
  }

  const designs: LoadedMockup[] = [];
  for (const design of parsed.value.designs) {
    const loaded = await readMockup(environment, design.path);
    if (!loaded.ok) {
      return fail(`No design was opened. ${loaded.error}`);
    }
    designs.push({ ...design, html: loaded.html });
  }
  // Read it before the state changes: an error must not leave a half opened call.
  await loadAsset(context, 'mockup-runtime.js');

  const { message } = parsed.value;
  const result = applyCall(
    sets,
    key,
    { ...(message === undefined ? {} : { message }), designs },
    randomUUID,
  );
  if (!result.ok) {
    return fail(`No design was opened. ${result.error}`);
  }
  sets = result.sets;
  setCalls(key, countAccepted(check.state, Date.now()));
  for (const id of result.designIds) {
    showDesign(context, environment, id);
  }
  // The other designs of the set show the new number of designs.
  updateSet(result.designIds[0]);
  panels.get(result.designIds[0] ?? '')?.reveal();
  return {
    isError: false,
    text: shownText(
      designs.map(({ title, path, html }) => ({ title, path, external: externalAddresses(html) })),
    ),
  };
}

function setCalls(key: string, state: CallCount | undefined): void {
  if (state) {
    calls.set(key, state);
  } else {
    calls.delete(key);
  }
}

async function askToAllowMore(key: string): Promise<void> {
  const allow = vscode.l10n.t('Allow More Mockups');
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t(
      'An AI agent showed design mockups several times without your feedback. More mockups are blocked until you send feedback in a design tab or allow them here.',
    ),
    allow,
  );
  if (answer === allow) {
    calls.delete(key);
  }
}

async function readMockup(
  environment: vscode.Uri,
  containerPath: string,
): Promise<{ ok: true; html: string } | { ok: false; error: string }> {
  const error = await checkMockupPath(environment.fsPath, containerPath);
  if (error !== undefined) {
    return { ok: false, error };
  }
  const tooBig = { ok: false, error: `${containerPath} is bigger than 5 MB.` } as const;
  const uri = workspaceUri(environment, containerPath);
  let bytes: Uint8Array;
  try {
    if ((await vscode.workspace.fs.stat(uri)).size > MAX_FILE_BYTES) {
      return tooBig;
    }
    bytes = await vscode.workspace.fs.readFile(uri);
  } catch {
    // The error text has the path on the host. The agent must not get it.
    return { ok: false, error: `${containerPath} could not be read.` };
  }
  if (bytes.length > MAX_FILE_BYTES) {
    return tooBig;
  }
  // The BOM stays, so the HTML export is the original file.
  return { ok: true, html: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) };
}

/** The host URI of a container path that parseShowMockupsArgs already checked. */
function workspaceUri(environment: vscode.Uri, containerPath: string): vscode.Uri {
  const mapped = toWorkspaceParts(containerPath);
  if (!mapped.ok) {
    throw new Error(mapped.error);
  }
  return vscode.Uri.joinPath(environment, 'workspace', ...mapped.parts);
}

const assets = new Map<string, string>();

/** A script of dist/webview that runs inside the mockup frame. */
async function loadAsset(context: vscode.ExtensionContext, name: string): Promise<string> {
  let text = assets.get(name);
  if (text === undefined) {
    const uri = vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', name);
    text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    assets.set(name, text);
  }
  return text;
}

async function srcdocOf(context: vscode.ExtensionContext, design: MockupDesign): Promise<string> {
  return prepareMockup(design.html, await loadAsset(context, 'mockup-runtime.js'));
}

function find(designId: string): { set: MockupSet; design: MockupDesign } | undefined {
  for (const set of sets) {
    const design = set.designs.find((candidate) => candidate.id === designId);
    if (design) {
      return { set, design };
    }
  }
  return undefined;
}

function viewOf(set: MockupSet, design: MockupDesign): MockupView {
  return {
    id: design.id,
    title: design.title,
    ...(design.description === undefined ? {} : { description: design.description }),
    ...(design.message === undefined ? {} : { message: design.message }),
    device: design.device,
    size: design.size,
    revision: design.revision,
    chosen: design.chosen,
    comment: design.comment,
    feedbackSeq: feedbackSeqs.get(design.id) ?? 0,
    designCount: set.designs.length,
    canSend: canSend(set),
  };
}

/** Sends the state of all designs of a set to their tabs. */
function updateSet(designId: string | undefined): void {
  const set = designId === undefined ? undefined : find(designId)?.set;
  for (const design of set?.designs ?? []) {
    if (set) {
      panels.get(design.id)?.post({ type: 'state', view: viewOf(set, design) });
    }
  }
}

async function postContent(context: vscode.ExtensionContext, designId: string): Promise<void> {
  const design = find(designId)?.design;
  if (design) {
    const srcdoc = await srcdocOf(context, design);
    panels.get(designId)?.post({ type: 'content', revision: design.revision, srcdoc });
  }
}

function showDesign(
  context: vscode.ExtensionContext,
  environment: vscode.Uri,
  designId: string,
): void {
  const design = find(designId)?.design;
  if (!design) {
    return;
  }
  const open = panels.get(designId);
  if (open) {
    open.setTitle(design.title);
    void postContent(context, designId).catch(showError);
    return;
  }
  const panel = new MockupPanel(
    context,
    design.title,
    (message) => {
      void handle(context, environment, designId, message).catch(showError);
    },
    () => {
      const others = find(designId)?.set.designs.find((other) => other.id !== designId);
      panels.delete(designId);
      feedbackSeqs.delete(designId);
      sets = closeDesign(sets, designId);
      updateSet(others?.id);
    },
  );
  panels.set(designId, panel);
}

async function handle(
  context: vscode.ExtensionContext,
  environment: vscode.Uri,
  designId: string,
  message: MockupFromWebview,
): Promise<void> {
  const found = find(designId);
  const panel = panels.get(designId);
  if (!found || !panel) {
    return;
  }
  const { set, design } = found;
  switch (message.type) {
    case 'ready':
      panel.post({ type: 'state', view: viewOf(set, design) });
      await postContent(context, designId);
      break;
    case 'setFeedback':
      feedbackSeqs.set(designId, message.seq);
      sets = setFeedback(sets, designId, message.chosen, message.comment);
      updateSet(designId);
      break;
    case 'sendFeedback':
      await sendFeedback(environment, set);
      break;
    case 'requestExportLibrary':
      panel.post({
        type: 'exportLibrary',
        source: await loadAsset(context, 'mockup-export.js'),
      });
      break;
    case 'requestZipDesigns':
      panel.post({
        type: 'zipDesigns',
        designs: await Promise.all(
          set.designs.map(async (other) => ({
            id: other.id,
            srcdoc: await srcdocOf(context, other),
            size: other.size,
          })),
        ),
      });
      break;
    case 'save':
      await saveExport(environment, design, message.format, message.data);
      break;
    case 'saveHtml':
      await saveHtml(environment, design);
      break;
    case 'saveZip':
      await saveZip(environment, set.designs, message.items);
      break;
    case 'sendToFigma':
      await sendToFigma(environment, design, message.html);
      break;
    case 'figmaCopied':
      void vscode.window.showInformationMessage(
        vscode.l10n.t('The design is on the clipboard. Paste it into a Figma file.'),
      );
      break;
    case 'exportFailed':
      showExportFailed(message.format, message.reason);
      break;
  }
}

/**
 * Submits text to an agent of this environment. `prepare` runs after the user picked the agent.
 * Returns "none" when no agent is open. Cancelling is not an error.
 */
async function submitToAgent(
  environment: vscode.Uri,
  title: string,
  text: string,
  prepare?: () => Promise<void>,
): Promise<'sent' | 'cancelled' | 'none'> {
  const folder = (vscode.workspace.workspaceFolders ?? []).find(
    (candidate) => candidate.uri.toString() === environment.toString(),
  );
  if (!folder || findAgentTargets(folder).length === 0) {
    return 'none';
  }
  if (sending) {
    return 'cancelled';
  }
  sending = true;
  try {
    const target = await pickAgentTarget([folder], {
      title,
      placeHolder: vscode.l10n.t('Pick the AI agent that gets the text'),
    });
    if (!target) {
      return 'cancelled';
    }
    await prepare?.();
    // The terminal can close while the question is open.
    if (target.terminal.exitStatus !== undefined) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t('The AI agent was closed. Nothing was sent.'),
      );
      return 'cancelled';
    }
    await sendToTarget(target, text, true);
    return 'sent';
  } finally {
    sending = false;
  }
}

async function sendFeedback(environment: vscode.Uri, set: MockupSet): Promise<void> {
  if (!canSend(set)) {
    return;
  }
  const text = feedbackText(set);
  const result = await submitToAgent(environment, vscode.l10n.t('Send Feedback To'), text);
  if (result === 'sent') {
    // `set` is what was sent. Newer changes of the user stay unsent.
    sets = markSent(sets, set);
    calls.delete(environment.toString());
    updateSet(set.designs[0]?.id);
    return;
  }
  if (result === 'none') {
    const copy = vscode.l10n.t('Copy Feedback');
    const answer = await vscode.window.showInformationMessage(
      vscode.l10n.t(
        'No AI agent of this coding environment is open. Open one and send the feedback again, or copy it.',
      ),
      copy,
    );
    if (answer === copy) {
      await vscode.env.clipboard.writeText(text);
    }
  }
}

async function sendToFigma(
  environment: vscode.Uri,
  design: MockupDesign,
  html: string,
): Promise<void> {
  const bytes = new TextEncoder().encode(html);
  if (bytes.length > MAX_FIGMA_AGENT_BYTES) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t(
        'This design is too big for the agent (more than 200 KB). Use "Copy for Figma" or "HTML for Figma".',
      ),
    );
    return;
  }
  const target = figmaPath(design.path, randomUUID());
  const result = await submitToAgent(
    environment,
    vscode.l10n.t('Send to Figma with Agent'),
    figmaAgentText(target),
    async () => {
      // The container can change the folder at any time, so check the path again.
      if ((await checkMockupPath(environment.fsPath, design.path)) !== undefined) {
        throw new Error(
          vscode.l10n.t('The mockup file is missing or was moved. Nothing was sent to the agent.'),
        );
      }
      await vscode.workspace.fs.writeFile(workspaceUri(environment, target), bytes);
    },
  );
  if (result === 'none') {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('Open an AI agent of this coding environment first, then try again.'),
    );
  }
}

/**
 * Creates the mockups folder if it is missing. No .gitignore: the user decides if the mockups go
 * into git.
 */
export async function ensureMockupsFolder(environment: vscode.Uri): Promise<void> {
  await ensureEnvironmentFolder(environment, MOCKUPS_FOLDER);
}
