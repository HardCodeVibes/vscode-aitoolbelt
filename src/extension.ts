// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { COMMAND_ID, createCodingEnvironment } from './commands/createCodingEnvironment';
import { OPEN_COMMAND_ID, openCodingEnvironmentCommand } from './commands/openCodingEnvironment';
import { SESSIONS_COMMAND_ID, openCodingSessionsCommand } from './commands/openCodingSessions';
import {
  UPDATE_COMMAND_ID,
  updateCodingEnvironmentCommand,
} from './commands/updateCodingEnvironment';
import { showChangelogAfterUpdate } from './changelog/onStart';
import { SHOW_CHANGELOG_COMMAND_ID, showChangelogCommand } from './commands/showChangelog';
import { registerApiEditor } from './api/apiEditor';
import { registerOpenApiContext } from './api/openApiContext';
import { registerBoardEditor } from './boards/boardEditor';
import { BoardService } from './boards/boardService';
import { bridgeOnOpen } from './bridge/agentSetup';
import { BridgeManager } from './bridge/bridgeManager';
import {
  OPEN_API_CLIENT_COMMAND_ID,
  OPEN_API_FILE_AS_TEXT_COMMAND_ID,
  openApiClient,
  openApiFileAsText,
} from './commands/apiCommands';
import {
  CREATE_BOARD_COMMAND_ID,
  OPEN_BOARD_AS_JSON_COMMAND_ID,
  OPEN_BOARD_COMMAND_ID,
  createBoard,
  openBoard,
  openBoardAsJson,
} from './commands/boardCommands';
import {
  REMOVE_BRIDGE_COMMAND_ID,
  SET_UP_BRIDGE_COMMAND_ID,
  removeBridgeCommand,
  setUpBridgeCommand,
} from './commands/bridgeCommands';
import {
  OPEN_PROMPT_FORM_COMMAND_ID,
  OPEN_PROMPT_TEXT_COMMAND_ID,
  openPromptForm,
  openPromptText,
} from './commands/promptCommands';
import {
  OPEN_AS_TABLE_COMMAND_ID,
  OPEN_TABLE_AS_TEXT_COMMAND_ID,
  openAsTable,
  openTableAsText,
} from './commands/tableCommands';
import { PASTE_IMAGE_COMMAND_ID, pasteImageCommand } from './commands/pasteImage';
import { SEND_TEXT_COMMAND_ID, SUBMIT_TEXT_COMMAND_ID, sendTextCommand } from './commands/sendText';
import {
  CREATE_WORKFLOWS_FILE_COMMAND_ID,
  OPEN_WORKFLOWS_AS_JSON_COMMAND_ID,
  SHOW_WORKFLOW_REVIEWS_COMMAND_ID,
  createWorkflowsFile,
  openWorkflowsAsJson,
} from './commands/workflowCommands';
import { pruneReviewStore } from './apps/agentTools';
import { pruneCache } from './apps/appCache';
import { registerAppFoldersContext } from './apps/appRegistry';
import { registerReviewUi } from './apps/reviewPanel';
import { disposeBundler } from './apps/bundler/client';
import { appOutput } from './apps/runFlow';
import { type ArchiveRegistry, registerArchiveEditor } from './archives/archiveEditor';
import { registerArchiveFileSystem } from './archives/archiveFileSystem';
import {
  CREATE_APP_COMMAND_ID,
  RUN_AI_APP_COMMAND_ID,
  RUN_APP_COMMAND_ID,
  SHOW_APP_REVIEWS_COMMAND_ID,
  createAppCommand,
  runAppCommand,
  showAppReviewsCommand,
} from './commands/appCommands';
import {
  COLLAPSE_PROGRESS_COMMAND_ID,
  REMOVE_FINISHED_PROGRESS_COMMAND_ID,
  SHOW_PROGRESS_COMMAND_ID,
  removeFinishedProgress,
  showProgress,
} from './commands/progressCommands';
import { registerHandoverEditor } from './handovers/handoverEditor';
import {
  OPEN_HANDOVER_AS_JSON_COMMAND_ID,
  OPEN_HANDOVER_COMMAND_ID,
  openHandover,
  openHandoverAsJson,
} from './commands/handoverCommands';
import {
  OPEN_REMOTE_CONTROL_COMMAND_ID,
  STOP_REMOTE_CONTROL_COMMAND_ID,
  openRemoteControl,
  stopRemoteControl,
} from './commands/remoteCommands';
import { registerEnvironmentContext } from './environment/detection';
import { setBeforeAgentStarts } from './environment/openFlow';
import { resumePendingSetup } from './environment/setupFlow';
import { registerCloseWarning } from './openTabs/closeWarning';
import { setSharedFiles, SharedFiles } from './openTabs/sharedFiles';
import { registerProgressView } from './progress/progressView';
import { ProgressStore } from './progress/store';
import { registerPromptLanguageFeatures } from './prompts/languageFeatures';
import { registerPromptEditor } from './prompts/promptEditor';
import { RemoteManager } from './remote/remoteManager';
import { registerTableEditors } from './tables/tableEditor';
import { rememberRecordings } from './terminals/remember';
import { watchShells } from './terminals/watch';
import { registerAgentUi, showAgentReviews } from './workflows/agent/agentUi';
import { getRunRequests, getSuggestions } from './workflows/agent/workflowTools';
import { createShowReview } from './workflows/reviewPanel';
import { registerWorkflowEditor } from './workflows/workflowEditor';
import { createWorkflowParts } from './workflows/workflowParts';

let archives: ArchiveRegistry | undefined;

export function activate(context: vscode.ExtensionContext): void {
  // The VS Code bridge (MCP) of this window: agents in the container can open files here.
  const progress = new ProgressStore(context);
  void progress.prune(Date.now()).catch(() => undefined);
  // The only writer of .ai-board files.
  const boards = new BoardService();
  // Its service is the only writer of .http-workflows files.
  const workflows = createWorkflowParts(context, createShowReview(context));
  // Files of open tabs that agents can use. The tools of the bridge need it.
  const shared = new SharedFiles(context.workspaceState, () =>
    [...Object.values(getSuggestions(context)), ...Object.values(getRunRequests(context))].map(
      ({ path }) => path,
    ),
  );
  setSharedFiles(shared);
  context.subscriptions.push(shared, {
    dispose: () => {
      setSharedFiles(undefined);
    },
  });
  // Tells the user when agents lose a file because its tab is closed.
  registerCloseWarning(context, shared);
  const bridge = new BridgeManager(context, progress, boards, workflows);
  context.subscriptions.push(progress, bridge, boards, workflows.service);
  const progressView = registerProgressView(context, progress);
  // Always, and before the remote control: it must know what ran in the shells before its start.
  context.subscriptions.push(watchShells());
  // The page for phones: this window shows its tabs there while the remote control is on.
  const remote = new RemoteManager(context, progress);
  context.subscriptions.push(remote);
  // Always, also while the remote control is off: it can start after a reload of the window.
  context.subscriptions.push(rememberRecordings(context));
  setBeforeAgentStarts((folder) => bridgeOnOpen(context, bridge, folder));

  context.subscriptions.push(
    vscode.commands.registerCommand(SET_UP_BRIDGE_COMMAND_ID, () =>
      runSafely(() => setUpBridgeCommand(context, bridge)),
    ),
    vscode.commands.registerCommand(REMOVE_BRIDGE_COMMAND_ID, () =>
      runSafely(() => removeBridgeCommand(context, bridge)),
    ),
    vscode.commands.registerCommand(COMMAND_ID, () =>
      runSafely(() => createCodingEnvironment(context)),
    ),
    vscode.commands.registerCommand(OPEN_COMMAND_ID, () =>
      runSafely(() => openCodingEnvironmentCommand(context)),
    ),
    vscode.commands.registerCommand(SESSIONS_COMMAND_ID, () =>
      runSafely(() => openCodingSessionsCommand(context)),
    ),
    vscode.commands.registerCommand(UPDATE_COMMAND_ID, () =>
      runSafely(() => updateCodingEnvironmentCommand(context)),
    ),
    vscode.commands.registerCommand(SHOW_CHANGELOG_COMMAND_ID, () =>
      runSafely(() => showChangelogCommand(context)),
    ),
    // The editor title menu gives the file as argument.
    vscode.commands.registerCommand(OPEN_PROMPT_FORM_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openPromptForm(uri)),
    ),
    vscode.commands.registerCommand(OPEN_PROMPT_TEXT_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openPromptText(uri)),
    ),
    vscode.commands.registerCommand(OPEN_AS_TABLE_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openAsTable(uri)),
    ),
    vscode.commands.registerCommand(OPEN_TABLE_AS_TEXT_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openTableAsText(uri)),
    ),
    // The editor menu gives the document as argument.
    vscode.commands.registerCommand(SUBMIT_TEXT_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => sendTextCommand(true, uri)),
    ),
    vscode.commands.registerCommand(SEND_TEXT_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => sendTextCommand(false, uri)),
    ),
    vscode.commands.registerCommand(PASTE_IMAGE_COMMAND_ID, () => runSafely(pasteImageCommand)),
    // The Explorer menu gives the selected file or folder as argument.
    vscode.commands.registerCommand(RUN_APP_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => runAppCommand(context, uri)),
    ),
    vscode.commands.registerCommand(RUN_AI_APP_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => runAppCommand(context, uri)),
    ),
    vscode.commands.registerCommand(CREATE_APP_COMMAND_ID, () =>
      runSafely(() => createAppCommand()),
    ),
    vscode.commands.registerCommand(SHOW_APP_REVIEWS_COMMAND_ID, () =>
      runSafely(() => showAppReviewsCommand(context)),
    ),
    vscode.commands.registerCommand(SHOW_PROGRESS_COMMAND_ID, () => runSafely(showProgress)),
    vscode.commands.registerCommand(REMOVE_FINISHED_PROGRESS_COMMAND_ID, () =>
      runSafely(() => removeFinishedProgress(progress)),
    ),
    vscode.commands.registerCommand(COLLAPSE_PROGRESS_COMMAND_ID, () => {
      progressView.collapseAll();
    }),
    vscode.commands.registerCommand(OPEN_HANDOVER_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openHandover(uri)),
    ),
    vscode.commands.registerCommand(OPEN_HANDOVER_AS_JSON_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openHandoverAsJson(uri)),
    ),
    vscode.commands.registerCommand(CREATE_BOARD_COMMAND_ID, () =>
      runSafely(() => createBoard(boards)),
    ),
    // The editor title menu gives the file as argument.
    vscode.commands.registerCommand(OPEN_BOARD_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openBoard(boards, uri)),
    ),
    vscode.commands.registerCommand(OPEN_BOARD_AS_JSON_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openBoardAsJson(uri)),
    ),
    vscode.commands.registerCommand(OPEN_API_CLIENT_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openApiClient(uri)),
    ),
    vscode.commands.registerCommand(OPEN_API_FILE_AS_TEXT_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openApiFileAsText(uri)),
    ),
    vscode.commands.registerCommand(OPEN_WORKFLOWS_AS_JSON_COMMAND_ID, (uri?: unknown) =>
      runSafely(() => openWorkflowsAsJson(uri)),
    ),
    vscode.commands.registerCommand(CREATE_WORKFLOWS_FILE_COMMAND_ID, () =>
      runSafely(createWorkflowsFile),
    ),
    vscode.commands.registerCommand(SHOW_WORKFLOW_REVIEWS_COMMAND_ID, () =>
      runSafely(showAgentReviews),
    ),
    vscode.commands.registerCommand(OPEN_REMOTE_CONTROL_COMMAND_ID, () =>
      runSafely(() => openRemoteControl(context, remote)),
    ),
    vscode.commands.registerCommand(STOP_REMOTE_CONTROL_COMMAND_ID, () =>
      runSafely(() => stopRemoteControl(remote)),
    ),
    // The bundler Worker of AI apps stops with the extension.
    { dispose: disposeBundler },
  );

  // AI apps: the Explorer entry "Run app" for folders with a view.tsx.
  registerAppFoldersContext(context);
  // Removes cache entries (apps, deps, bundles) that were not used for 30 days. No waiting; errors are logged.
  void pruneCache(context.globalStorageUri.fsPath, Date.now()).catch((error: unknown) => {
    appOutput(context).error(
      `Could not clean the app cache: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  // Reviews of apps from agents: removed 7 days after their last change, with their snapshots.
  void pruneReviewStore(context).catch((error: unknown) => {
    appOutput(context).error(
      `Could not clean the app reviews: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  // Apps from agents: the notification of a new submit and the review panel.
  registerReviewUi(context);

  // .ai-prompt files: text editor features and the form view.
  registerPromptLanguageFeatures(context);
  registerPromptEditor(context);

  // .ai-handover files: the read-only view.
  registerHandoverEditor(context);

  // .ai-board files: the Kanban board.
  registerBoardEditor(context, boards);

  // .http-workflows files: requests and scripts that run one after the other.
  registerWorkflowEditor(workflows);
  // Workflows that agents suggest: the notification and the page.
  registerAgentUi(workflows);

  // OpenAPI files (.json, .yaml): the API client, and its button in the text editor.
  registerApiEditor(context, workflows);
  registerOpenApiContext(context);

  // Archives (.zip, .7z, .tar.gz, ...): the editor, and the files in them.
  archives = registerArchiveEditor(context);
  registerArchiveFileSystem(context, archives);

  // Tables (.xlsx, .ods, .parquet, .csv, ...).
  registerTableEditors(context);

  // Shows the environment commands only in windows with a coding environment.
  // The bridge runs only for workspace folders that are coding environments.
  registerEnvironmentContext(context, (folders) => {
    bridge.update(folders.map((f) => f.uri));
  });

  // A new window may have been opened by "Create coding environment": continue the setup there.
  void runSafely(() => resumePendingSetup(context));
  // After an update of the extension: show what is new (once, if the setting is on).
  void runSafely(() => showChangelogAfterUpdate(context));
}

/** Stops 7-Zip. Unsaved changes in archives stay for the next start. */
export async function deactivate(): Promise<void> {
  await archives?.shutdown();
}

async function runSafely(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    void vscode.window.showErrorMessage(
      vscode.l10n.t('AI ToolBelt: {0}', error instanceof Error ? error.message : String(error)),
    );
  }
}
