// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { hasHiddenCharacters } from '../bridge/checks';
import { openFileTool } from '../bridge/openFile';
import { findEnvironmentFolders } from '../environment/detection';
import { findAgentTargets, pickAgentTarget, sendToTarget } from '../prompts/targets';
import { openWebUrl } from '../utils/openUrl';
import { webviewHtml } from '../utils/webviewHtml';
import {
  HANDOVERS_CONTAINER_FOLDER,
  HANDOVERS_FOLDER,
  HANDOVER_VIEW_TYPE,
  parseHandoverFile,
} from './format';
import type { HandoverFile } from './types';
import {
  HANDOVER_STRINGS,
  continueText,
  isHandoverMessage,
  type HandoverFromWebview,
  type HandoverToWebview,
} from './protocol';

interface Place {
  folder: vscode.WorkspaceFolder;
  /** Path in the container, when the file is in the handovers folder. */
  containerPath?: string;
}

/** The coding environment of this window that holds the file. */
async function placeOf(uri: vscode.Uri): Promise<Place | undefined> {
  const folder = (await findEnvironmentFolders()).find((f) =>
    uri.toString().startsWith(f.uri.toString() + '/'),
  );
  if (!folder) {
    return undefined;
  }
  const handovers = vscode.Uri.joinPath(folder.uri, ...HANDOVERS_FOLDER).path + '/';
  const name = uri.path.startsWith(handovers) ? uri.path.slice(handovers.length) : '';
  // The name goes into the terminal of an agent.
  const isPlain = name !== '' && !name.includes('/') && !hasHiddenCharacters(name);
  return {
    folder,
    ...(isPlain ? { containerPath: `${HANDOVERS_CONTAINER_FOLDER}/${name}` } : {}),
  };
}

function readFile(document: vscode.TextDocument): HandoverFile | undefined {
  const parsed = parseHandoverFile(document.getText());
  return parsed.ok ? parsed.value : undefined;
}

async function stateOf(document: vscode.TextDocument): Promise<HandoverToWebview> {
  const place = await placeOf(document.uri);
  const parsed = parseHandoverFile(document.getText());
  if (!parsed.ok) {
    return { type: 'error', reason: parsed.reason };
  }
  return {
    type: 'handover',
    file: parsed.value,
    canContinue: place?.containerPath !== undefined,
    openable: parsed.value.files.map((file) => place !== undefined && file.change !== 'removed'),
  };
}

async function openChangedFile(document: vscode.TextDocument, index: number): Promise<void> {
  const file = readFile(document)?.files[index];
  const place = await placeOf(document.uri);
  if (!file || file.change === 'removed' || !place) {
    return;
  }
  const { isError, text } = await openFileTool(place.folder.uri, { path: file.path });
  if (isError) {
    void vscode.window.showWarningMessage(vscode.l10n.t('AI ToolBelt: {0}', text));
  }
}

/** The only text that a handover sends to an agent. It needs a click each time. */
async function continueWithAgent(document: vscode.TextDocument): Promise<void> {
  const place = await placeOf(document.uri);
  if (place?.containerPath === undefined || !readFile(document)) {
    return;
  }
  if (findAgentTargets(place.folder).length === 0) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t(
        'No AI agent is open. Run "AI Tools: Open coding environment", then try it again.',
      ),
    );
    return;
  }
  const target = await pickAgentTarget([place.folder], {
    title: vscode.l10n.t('Continue with Agent'),
    placeHolder: vscode.l10n.t('Pick the AI agent that reads the handover'),
  });
  if (target) {
    await sendToTarget(target, continueText(place.containerPath), true);
  }
}

async function handleMessage(
  message: Exclude<HandoverFromWebview, { type: 'ready' }>,
  document: vscode.TextDocument,
  panel: vscode.WebviewPanel,
): Promise<void> {
  switch (message.type) {
    case 'openJson':
      await vscode.commands.executeCommand(
        'vscode.openWith',
        document.uri,
        'default',
        panel.viewColumn,
      );
      return;
    case 'continue':
      await continueWithAgent(document);
      return;
    case 'openFile':
      await openChangedFile(document, message.index);
      return;
    case 'openUrl':
      await openWebUrl(readFile(document)?.url);
      return;
    case 'openTaskUrl':
      await openWebUrl(readFile(document)?.tasks.find((task) => task.id === message.taskId)?.url);
      return;
    case 'openSummaryLink':
      if (readFile(document)?.summary.includes(message.url) === true) {
        await openWebUrl(message.url);
      }
      return;
  }
}

/** Shows an .ai-handover file. It never changes the file. */
class HandoverEditor implements vscode.CustomTextEditorProvider {
  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    const { webview } = panel;
    let disposed = false;
    const update = async (): Promise<void> => {
      const state = await stateOf(document);
      if (!disposed) {
        await webview.postMessage(state);
      }
    };
    const run = (action: Promise<void>): void => {
      void action.catch((error: unknown) => {
        if (!disposed) {
          void vscode.window.showErrorMessage(
            vscode.l10n.t(
              'AI ToolBelt: {0}',
              error instanceof Error ? error.message : String(error),
            ),
          );
        }
      });
    };
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    };
    const disposables = [
      webview.onDidReceiveMessage((message: unknown) => {
        if (isHandoverMessage(message)) {
          run(message.type === 'ready' ? update() : handleMessage(message, document, panel));
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.toString() === document.uri.toString()) {
          run(update());
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        run(update());
      }),
    ];
    panel.onDidDispose(() => {
      disposed = true;
      disposables.forEach((d) => {
        d.dispose();
      });
    });
    webview.html = webviewHtml(
      this.extensionUri,
      webview,
      'handover',
      vscode.l10n.t('Handover'),
      HANDOVER_STRINGS,
    );
  }
}

export function registerHandoverEditor(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      HANDOVER_VIEW_TYPE,
      new HandoverEditor(context.extensionUri),
    ),
  );
}
