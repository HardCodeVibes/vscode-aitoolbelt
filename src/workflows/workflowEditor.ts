// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The custom editor of .http-workflows files: the workflows of the API client without its requests.

import * as vscode from 'vscode';

import { showError } from '../api/dialogs';
import { API_STRINGS } from '../api/protocol';
import { isActiveCustomTab, UndoSteps } from '../utils/undoSteps';
import { webviewHtml } from '../utils/webviewHtml';
import { OpenApiFinder } from './openApiSource';
import {
  type GoToRun,
  isWorkflowsMessage,
  WORKFLOW_STRINGS,
  WORKFLOWS_VIEW_TYPE,
} from './protocol';
import type { WorkflowParts } from './workflowParts';
import { WorkflowSession } from './workflowSession';

function openTab(
  parts: WorkflowParts,
  document: vscode.TextDocument,
  panel: vscode.WebviewPanel,
): void {
  const { context, service } = parts;
  const { webview } = panel;
  let isDisposed = false;
  const run = (work: Promise<void>): void => {
    void work.catch((error: unknown) => {
      if (!isDisposed) {
        showError(error);
      }
    });
  };
  const steps = new UndoSteps<true>({
    document,
    service,
    isActiveTab: () => isActiveCustomTab(panel, WORKFLOWS_VIEW_TYPE, document.uri),
    changeOf: (older, newer) => parts.changes.find(older, newer),
    run,
  });
  const finder = new OpenApiFinder(context.workspaceState);
  const session = new WorkflowSession(parts, {
    uri: document.uri,
    post: (message) => {
      // No answer: the page was closed or hidden in the meantime.
      void Promise.resolve(webview.postMessage(message)).catch(() => undefined);
    },
    openApi: (link, root) => finder.find(document.uri, link, root),
    viewColumn: () => panel.viewColumn,
  });
  /** The page has the workflows, and VS Code did not remove it. */
  let isPageReady = false;
  const goToRun = (): void => {
    const wanted = isPageReady ? parts.runOpener.take(document.uri) : undefined;
    if (wanted) {
      const { workflow, run: id } = wanted;
      const message: GoToRun = { type: 'goToRun', workflow, ...(id === '' ? {} : { id }) };
      void Promise.resolve(webview.postMessage(message)).catch(() => undefined);
    }
  };
  webview.options = {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
  };
  const disposables = [
    webview.onDidReceiveMessage((message: unknown) => {
      // Messages from the WebView are not trusted: check the shape first.
      if (isWorkflowsMessage(message)) {
        run(
          session.receive(message).then(() => {
            if (message.type === 'ready') {
              isPageReady = true;
              goToRun();
            }
          }),
        );
      }
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document === document && event.contentChanges.length > 0) {
        steps.changed(event.reason);
      }
    }),
    panel.onDidChangeViewState(() => {
      if (panel.visible) {
        // The server can be another one: the client of the OpenAPI file has no event for it.
        session.refresh();
      } else {
        isPageReady = false;
      }
    }),
    parts.runOpener.onOpened(goToRun),
  ];
  panel.onDidDispose(() => {
    isDisposed = true;
    session.dispose();
    disposables.forEach((item) => {
      item.dispose();
    });
  });
  webview.html = webviewHtml(
    context.extensionUri,
    webview,
    'api',
    vscode.l10n.t('API Workflows'),
    [...API_STRINGS, ...WORKFLOW_STRINGS],
    { mode: 'workflows' },
  );
}

export function registerWorkflowEditor(parts: WorkflowParts): void {
  parts.context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(WORKFLOWS_VIEW_TYPE, {
      resolveCustomTextEditor: (document, panel) => {
        openTab(parts, document, panel);
      },
    }),
  );
}
