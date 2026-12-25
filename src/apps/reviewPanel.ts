// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The review of apps that agents submitted (vscode_submit_app): the notification, the review
// panel (React WebView), Try It, Approve and Save, and the result for the agent.
//
// No endless loops (CLAUDE.md): the result goes into the agent terminal only here, right after a
// click of the user on Request Changes, Reject or Approve, once per click. A new submit only
// shows a notification; it never sends anything to the agent.
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';

import * as vscode from 'vscode';

import { findEnvironmentFolders } from '../environment/detection';
import { pickAgentTarget, sendToTarget } from '../prompts/targets';
import {
  getReviews,
  onDidCloseReview,
  onDidSubmitApp,
  reviewRoundUri,
  updateReviews,
} from './agentTools';
import { installSavedApp } from './agentWritable';
import { AppFilesError, readAppFiles, type AppFile } from './appFiles';
import { ensureSafeFolder, sourceLabel } from './appRegistry';
import { APPROVALS_KEY, readApprovals, withApproval } from './approval';
import { contentHash } from './contentHash';
import { PACKAGE_JSON, lockFileNames } from './dependencies';
import { baseFolders, safeFolderParts, type BaseFolder } from './discovery';
import { feedbackText } from './feedback';
import { APP_MANIFEST, parseManifest, type AppManifest } from './manifest';
import { InstallFailedError, NoPackageManagerError, installPackages } from './packageInstall';
import { needsInstall } from './packageManager';
import {
  REVIEW_STRINGS,
  fileChanges,
  isReviewMessage,
  type ReviewFromWebview,
  type ReviewToWebview,
  type ReviewView,
} from './reviewProtocol';
import { MAX_REVIEW_ROUNDS, decide, openReviews, unblock, type Review } from './reviewStore';
import { appOutput, runApp } from './runFlow';
import {
  SaveAppError,
  agentSaveLocation,
  saveApp,
  saveTargetPath,
  type SaveForm,
  type SavedApp,
} from './saveApp';

const VIEW_TYPE = 'aitoolbelt.appReview';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function showError(error: unknown): void {
  void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', errorText(error)));
}

/** Shows the notifications of new submits and of reviews that the round limit closed. */
export function registerReviewUi(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    onDidSubmitApp((review, environment) => {
      ReviewPanel.refresh(review.id);
      void notifySubmit(context, review, environment).catch(showError);
    }),
    onDidCloseReview((review) => {
      ReviewPanel.refresh(review.id);
      void notifyClosed(context, review).catch(showError);
    }),
    {
      dispose: () => {
        ReviewPanel.disposeAll();
      },
    },
  );
}

async function notifySubmit(
  context: vscode.ExtensionContext,
  review: Review,
  environment: vscode.Uri,
): Promise<void> {
  const open = vscode.l10n.t('Review');
  const answer = await vscode.window.showInformationMessage(
    vscode.l10n.t('An agent submitted the app {0} (round {1}).', review.appName, review.round),
    open,
  );
  if (answer === open) {
    ReviewPanel.show(context, review.id, environment);
  }
}

async function notifyClosed(context: vscode.ExtensionContext, review: Review): Promise<void> {
  await offerUnblock(context, review, false);
}

/** Asks the user to allow new submissions of a blocked app, and allows them on a yes. */
async function offerUnblock(
  context: vscode.ExtensionContext,
  review: Review,
  modal: boolean,
): Promise<void> {
  const allow = vscode.l10n.t('Allow New Submissions');
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t(
      'The agent submitted the app {0} too often. The review is closed.',
      review.appName,
    ),
    { modal },
    allow,
  );
  if (answer !== allow) {
    return;
  }
  await updateReviews(context, (reviews) => unblock(reviews, review.id, Date.now()));
  ReviewPanel.refresh(review.id);
  void vscode.window.showInformationMessage(
    vscode.l10n.t('The agent can submit the app {0} again.', review.appName),
  );
}

/** A review in the Quick Pick of "AI Tools: Show app reviews". */
interface ReviewItem extends vscode.QuickPickItem {
  review: Review;
  environment: vscode.Uri;
}

/**
 * AI Tools: Show app reviews. Lists the reviews of this window that need the user (pending or
 * blocked). A missed notification is not a dead end: the user opens the review from here.
 */
export async function showAppReviews(context: vscode.ExtensionContext): Promise<void> {
  const environments = await findEnvironmentFolders();
  if (environments.length === 0) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t(
        'No coding environment found. App reviews belong to a coding environment that is open in this window.',
      ),
    );
    return;
  }
  const byUri = new Map(environments.map((folder) => [folder.uri.toString(), folder]));
  const items: ReviewItem[] = [];
  for (const review of openReviews(getReviews(context), [...byUri.keys()])) {
    const folder = byUri.get(review.environment);
    if (!folder) {
      continue;
    }
    const blocked = review.blocked === true;
    items.push({
      label: `${blocked ? '$(circle-slash)' : '$(eye)'} ${review.appName}`,
      description: vscode.l10n.t('Round {0}', review.round),
      detail: `${folder.name} - ${
        blocked
          ? vscode.l10n.t('Closed: too many rounds. New submissions are not allowed.')
          : vscode.l10n.t('Waiting for your review')
      }`,
      review,
      environment: folder.uri,
    });
  }
  if (items.length === 0) {
    void vscode.window.showInformationMessage(vscode.l10n.t('No app review waits for you.'));
    return;
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('App Reviews'),
    placeHolder: vscode.l10n.t('Select a review'),
    matchOnDetail: true,
  });
  if (!picked) {
    return;
  }
  if (picked.review.blocked === true) {
    await offerUnblock(context, picked.review, true);
    return;
  }
  ReviewPanel.show(context, picked.review.id, picked.environment);
}

function readManifest(files: readonly AppFile[]): AppManifest {
  const file = files.find((entry) => entry.path === APP_MANIFEST);
  if (!file) {
    return {};
  }
  const parsed = parseManifest(new TextDecoder().decode(file.bytes));
  return parsed.ok ? parsed.value : {};
}

/** The Quick Pick of a base folder or "Other Folder...". */
interface PlaceItem extends vscode.QuickPickItem {
  base?: BaseFolder;
}

/** One panel per review id. */
class ReviewPanel {
  private static readonly panels = new Map<string, ReviewPanel>();

  /** Opens the panel of a review, or brings it to the front. */
  static show(context: vscode.ExtensionContext, id: string, environment: vscode.Uri): void {
    const open = ReviewPanel.panels.get(id);
    if (open) {
      open.panel.reveal();
      open.update();
      return;
    }
    ReviewPanel.panels.set(id, new ReviewPanel(context, id, environment));
  }

  /** Shows the newest state in an open panel of this review. */
  static refresh(id: string): void {
    ReviewPanel.panels.get(id)?.update();
  }

  static disposeAll(): void {
    for (const open of [...ReviewPanel.panels.values()]) {
      open.panel.dispose();
    }
  }

  private readonly panel: vscode.WebviewPanel;
  /** The snapshots never change: read each round once. */
  private readonly roundFiles = new Map<number, Promise<AppFile[]>>();
  private busy = false;
  private ready = false;
  /** Where the user saved the app in this panel (host path). */
  private savedHostPath: string | undefined;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly id: string,
    private readonly environment: vscode.Uri,
  ) {
    const review = getReviews(context)[id];
    this.panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      vscode.l10n.t('Review: {0}', review?.appName ?? id),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
      },
    );
    this.panel.webview.html = this.renderHtml();
    this.panel.webview.onDidReceiveMessage((message: unknown) => {
      // Messages from the WebView are not trusted: check the shape first.
      if (isReviewMessage(message)) {
        void this.handle(message).catch(showError);
      }
    });
    this.panel.onDidDispose(() => {
      ReviewPanel.panels.delete(id);
    });
  }

  private review(): Review | undefined {
    const review = getReviews(this.context)[this.id];
    return review?.environment === this.environment.toString() ? review : undefined;
  }

  private roundUri(round: number): vscode.Uri {
    return reviewRoundUri(this.context, this.id, round);
  }

  private files(round: number): Promise<AppFile[]> {
    let files = this.roundFiles.get(round);
    if (!files) {
      files = readAppFiles(this.roundUri(round).fsPath, { allowLinks: false });
      // A failed read is tried again next time.
      void files.catch(() => this.roundFiles.delete(round));
      this.roundFiles.set(round, files);
    }
    return files;
  }

  private update(): void {
    if (this.ready) {
      void this.post().catch(showError);
    }
  }

  private async view(review: Review): Promise<ReviewView> {
    let files: AppFile[];
    try {
      files = await this.files(review.round);
    } catch (error) {
      throw new Error(
        vscode.l10n.t(
          'The files of round {0} of the app {1} cannot be read: {2}',
          review.round,
          review.appName,
          error instanceof AppFilesError ? error.message : errorText(error),
        ),
        { cause: error },
      );
    }
    const previous =
      review.round > 1 ? await this.files(review.round - 1).catch(() => undefined) : undefined;
    const manifest = readManifest(files);
    // The user sees the host path of this save; the agent only gets a container path.
    const savedAs = this.savedHostPath ?? review.savedAs;
    return {
      id: review.id,
      appName: review.appName,
      ...(manifest.displayName === undefined ? {} : { displayName: manifest.displayName }),
      ...(manifest.version === undefined ? {} : { version: manifest.version }),
      ...(manifest.author === undefined ? {} : { author: manifest.author }),
      ...(manifest.description === undefined ? {} : { description: manifest.description }),
      round: review.round,
      maxRounds: MAX_REVIEW_ROUNDS,
      ...(review.message === undefined ? {} : { message: review.message }),
      state: review.state,
      ...(review.comment === undefined ? {} : { comment: review.comment }),
      ...(savedAs === undefined ? {} : { savedAs }),
      ...(review.blocked === true ? { blocked: true } : {}),
      busy: this.busy,
      files: fileChanges(files, previous),
    };
  }

  private async post(): Promise<void> {
    if (this.disposed()) {
      return;
    }
    const review = this.review();
    if (!review) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('This review is not there anymore. Reviews are removed after 7 days.'),
      );
      this.panel.dispose();
      return;
    }
    const view = await this.view(review);
    this.panel.title = vscode.l10n.t('Review: {0}', view.displayName ?? view.appName);
    const message: ReviewToWebview = { type: 'show', review: view };
    await this.panel.webview.postMessage(message);
  }

  private async handle(message: ReviewFromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.ready = true;
        await this.post();
        return;
      case 'openFile':
        await this.openFile(message.path);
        return;
      case 'tryIt':
        await this.whileBusy(() => this.tryIt());
        return;
      case 'requestChanges':
        await this.whileBusy(() =>
          this.decideAndTell('changesRequested', message.comment, message.round),
        );
        return;
      case 'reject':
        await this.whileBusy(() => this.decideAndTell('rejected', message.reason, message.round));
        return;
      case 'approve':
        await this.whileBusy(() => this.approve(message.round));
        return;
    }
  }

  /** One decision at a time: clicks while a decision runs are ignored. */
  private async whileBusy(work: () => Promise<void>): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      await this.post();
      await work();
    } finally {
      this.busy = false;
      if (!this.disposed()) {
        await this.post();
      }
    }
  }

  private disposed(): boolean {
    return ReviewPanel.panels.get(this.id) !== this;
  }

  // ----- files -----

  private async openFile(file: string): Promise<void> {
    const review = this.review();
    if (!review) {
      return;
    }
    // Only paths of the list: the WebView is not trusted.
    const entry = (await this.view(review)).files.find((item) => item.path === file);
    if (!entry) {
      return;
    }
    const parts = entry.path.split('/');
    const current = vscode.Uri.joinPath(this.roundUri(review.round), ...parts);
    const before = vscode.Uri.joinPath(this.roundUri(review.round - 1), ...parts);
    if (entry.change === 'changed') {
      await vscode.commands.executeCommand(
        'vscode.diff',
        before,
        current,
        vscode.l10n.t('{0} (Round {1} and {2})', entry.path, review.round - 1, review.round),
        { viewColumn: vscode.ViewColumn.Beside },
      );
    } else {
      await vscode.commands.executeCommand(
        'vscode.open',
        entry.change === 'removed' ? before : current,
        { viewColumn: vscode.ViewColumn.Beside },
      );
    }
    // The snapshot is what the user reviews: it must not be changed by accident.
    await vscode.commands.executeCommand('workbench.action.files.setActiveEditorReadonlyInSession');
  }

  // ----- Try It -----

  private async tryIt(): Promise<void> {
    const review = this.review();
    if (!review) {
      return;
    }
    const view = await this.view(review);
    const name = view.displayName ?? view.appName;
    const run = vscode.l10n.t('Run Anyway');
    const answer = await vscode.window.showWarningMessage(
      vscode.l10n.t('Try the App "{0}"?', name),
      {
        modal: true,
        detail: vscode.l10n.t(
          'This app comes from an AI agent and is not approved. It runs code on this computer with your rights (editor.ts), and its npm packages are installed. Run it only if you checked the files.',
        ),
      },
      run,
    );
    if (answer !== run) {
      return;
    }
    const root = this.roundUri(review.round);
    await runApp(this.context, root, {
      review: { title: name, root: root.fsPath, appName: view.appName },
    });
  }

  // ----- decisions -----

  /** Tells the user that the decision was not stored (the review moved on, ended or expired). */
  private warnNotOpen(round: number): void {
    void vscode.window.showWarningMessage(
      vscode.l10n.t(
        'The review of round {0} is not open anymore. Nothing was sent to the agent.',
        round,
      ),
    );
  }

  /** True when the review waits for a decision about exactly this round. */
  private isPending(round: number): boolean {
    const review = this.review();
    return review?.state === 'pending' && review.round === round;
  }

  /**
   * Stores the decision for the round that the user saw. Returns undefined when the review is no
   * longer pending for that round (decided in another way, expired, or a new round) and tells
   * the user.
   */
  private async decideRound(
    state: 'changesRequested' | 'rejected' | 'approved',
    comment: string | undefined,
    round: number,
    savedAs?: string,
  ): Promise<Review | undefined> {
    let decided: Review | undefined;
    await updateReviews(this.context, (reviews) => {
      const current = reviews[this.id];
      if (current?.state !== 'pending' || current.round !== round) {
        return reviews;
      }
      const next = decide(reviews, this.id, state, comment, Date.now(), savedAs);
      decided = next[this.id];
      return next;
    });
    if (!decided) {
      this.warnNotOpen(round);
    }
    return decided;
  }

  private async decideAndTell(
    state: 'changesRequested' | 'rejected',
    comment: string | undefined,
    round: number,
  ): Promise<void> {
    const decided = await this.decideRound(state, comment, round);
    if (decided) {
      await this.post();
      await tellAgent(decided, this.environment);
    }
  }

  private async approve(round: number): Promise<void> {
    const review = this.review();
    if (!review || !this.isPending(round)) {
      this.warnNotOpen(round);
      return;
    }
    const files = await this.files(round);
    const form = await pickForm(files);
    if (!form) {
      return;
    }
    const place = await pickPlace(this.environment);
    if (place === undefined) {
      return;
    }
    const target = { form, dir: place.dir, root: place.root, name: review.appName };
    let replace = false;
    if (await pathExists(saveTargetPath(target))) {
      const replaceText = vscode.l10n.t('Replace');
      const answer = await vscode.window.showWarningMessage(
        vscode.l10n.t('{0} exists already. Replace it?', saveTargetPath(target)),
        { modal: true },
        replaceText,
      );
      if (answer !== replaceText) {
        return;
      }
      replace = true;
    }
    // The pickers can take long: check again before anything is written.
    if (!this.isPending(round)) {
      this.warnNotOpen(round);
      return;
    }
    let saved: SavedApp;
    try {
      saved = await saveApp(files, target, { replace });
    } catch (error) {
      if (error instanceof SaveAppError) {
        throw new Error(saveErrorText(error), { cause: error });
      }
      throw error;
    }
    this.savedHostPath = saved.path;
    const savedUri = vscode.Uri.file(saved.path);
    // The saved files (plus a minimal package.json in an .ai-app file) run later without a
    // second question.
    await approveSaved(this.context, savedUri, contentHash(saved.files));
    void vscode.window.showInformationMessage(
      saved.addedPackageJson
        ? vscode.l10n.t(
            'The app {0} was saved as {1}. A minimal package.json was added, because an .ai-app file needs one.',
            review.appName,
            saved.path,
          )
        : vscode.l10n.t('The app {0} was saved as {1}.', review.appName, saved.path),
    );
    const decided = await this.decideRound(
      'approved',
      undefined,
      round,
      agentSaveLocation(saved.path, this.environment.fsPath),
    );
    if (decided) {
      await this.post();
      await tellAgent(decided, this.environment);
    }
    if (form === 'folder') {
      await offerInstall(this.context, review.appName, savedUri, saved.files);
    }
  }

  // ----- HTML -----

  private renderHtml(): string {
    const webview = this.panel.webview;
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist');
    const asset = (...parts: string[]): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts)).toString();
    const nonce = randomBytes(16).toString('base64');
    const strings = Object.fromEntries(REVIEW_STRINGS.map((text) => [text, vscode.l10n.t(text)]));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset('codicons', 'codicon.css')}" id="vscode-codicon-stylesheet" nonce="${nonce}">
  <link rel="stylesheet" href="${asset('webview', 'review-style.css')}" nonce="${nonce}">
  <title>${escapeHtml(vscode.l10n.t('App Review'))}</title>
</head>
<body>
  <div id="root" data-strings="${escapeHtml(JSON.stringify(strings))}"></div>
  <script nonce="${nonce}" src="${asset('webview', 'review.js')}"></script>
</body>
</html>`;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function pathExists(file: string): Promise<boolean> {
  try {
    await fs.lstat(file);
    return true;
  } catch {
    return false;
  }
}

/** Folder or .ai-app file. An .ai-app file without package.json gets a minimal one. */
async function pickForm(files: readonly AppFile[]): Promise<SaveForm | undefined> {
  const hasPackageJson = files.some((file) => file.path === PACKAGE_JSON);
  const items: (vscode.QuickPickItem & { form: SaveForm })[] = [
    {
      label: vscode.l10n.t('Folder'),
      detail: vscode.l10n.t('A folder with the files of the app.'),
      form: 'folder',
    },
    {
      label: vscode.l10n.t('.ai-app File'),
      detail: hasPackageJson
        ? vscode.l10n.t('One file that you can share.')
        : vscode.l10n.t('One file that you can share. A minimal package.json is added.'),
      form: 'aiApp',
    },
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('Approve and Save'),
    placeHolder: vscode.l10n.t('Save the app as'),
  });
  return picked?.form;
}

/**
 * User, Team, Local (of this window) or another folder. Creates the folder if needed. `root` is
 * where the link check of saveApp starts (see safeFolderParts); for another folder it is the
 * folder itself.
 */
async function pickPlace(
  environment: vscode.Uri,
): Promise<{ dir: string; root: string } | undefined> {
  const environments = new Set((await findEnvironmentFolders()).map((f) => f.uri.fsPath));
  const folders = (vscode.workspace.workspaceFolders ?? [])
    .filter((folder) => ['file', 'vscode-remote'].includes(folder.uri.scheme))
    .map((folder) => ({
      path: folder.uri.fsPath,
      isEnvironment: environments.has(folder.uri.fsPath),
    }));
  const items: PlaceItem[] = baseFolders(os.homedir(), folders).map((base) => ({
    label: sourceLabel(base.source),
    description: base.path,
    base,
  }));
  items.push({ label: vscode.l10n.t('Other Folder...') });
  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('Approve and Save'),
    placeHolder: vscode.l10n.t('Select where to save the app'),
    matchOnDescription: true,
  });
  if (!picked) {
    return undefined;
  }
  if (!picked.base) {
    const chosen = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri: environment,
      openLabel: vscode.l10n.t('Select Folder'),
      title: vscode.l10n.t('Approve and Save'),
    });
    const folder = chosen?.[0];
    if (!folder) {
      return undefined;
    }
    if (folder.scheme !== environment.scheme) {
      throw new Error(vscode.l10n.t('Select a folder on the machine of the coding environment.'));
    }
    return { dir: folder.fsPath, root: folder.fsPath };
  }
  // No symbolic links from the environment (or home) down to the base folder.
  await ensureSafeFolder(picked.base);
  return {
    dir: picked.base.path,
    root: safeFolderParts(picked.base)?.root ?? picked.base.path,
  };
}

/** Stores the approval of the content hash of a saved app, so it runs without a question. */
async function approveSaved(
  context: vscode.ExtensionContext,
  appUri: vscode.Uri,
  hash: string,
): Promise<void> {
  await context.globalState.update(
    APPROVALS_KEY,
    withApproval(
      readApprovals(context.globalState.get<unknown>(APPROVALS_KEY)),
      appUri.toString(),
      hash,
      Date.now(),
    ),
  );
}

/** The translated text of a refused save. */
function saveErrorText(error: SaveAppError): string {
  switch (error.code) {
    case 'exists':
      return vscode.l10n.t('{0} exists already. Nothing was saved.', error.target);
    case 'link':
      return vscode.l10n.t(
        '{0} is a symbolic link. AI apps are not saved there. Nothing was saved.',
        error.target,
      );
    case 'notFolder':
      return vscode.l10n.t('{0} is not a folder. Nothing was saved.', error.target);
    case 'outsideRoot':
      return vscode.l10n.t(
        '{0} is not inside the expected folder. Nothing was saved.',
        error.target,
      );
    case 'badName':
      return vscode.l10n.t('The app name {0} is not a valid folder name.', error.target);
    case 'badPath':
      return vscode.l10n.t('The app has a path outside of its folder: {0}', error.target);
    case 'restoreFailed':
      return vscode.l10n.t(
        'The app could not be replaced, and the old app could not be moved back. The old app is at {0}.',
        error.target,
      );
  }
}

/**
 * A saved folder with npm packages: offer the install. Never for a folder that an agent can
 * write (installSavedApp): the run flow installs those apps into its own cache.
 * The install can write a lock file, which changes the content hash. The user started the
 * install in an own folder, so the folder is hashed again and that hash is approved.
 */
async function offerInstall(
  context: vscode.ExtensionContext,
  name: string,
  folderUri: vscode.Uri,
  files: readonly AppFile[],
): Promise<void> {
  const folder = folderUri.fsPath;
  const packageJson = files.find((file) => file.path === PACKAGE_JSON);
  if (!packageJson || !needsInstall(new TextDecoder().decode(packageJson.bytes))) {
    return;
  }
  await installSavedApp(folder, {
    ask: async () => {
      const install = vscode.l10n.t('Install Packages');
      const answer = await vscode.window.showInformationMessage(
        vscode.l10n.t('The app {0} uses npm packages. Install them now?', name),
        install,
      );
      return answer === install;
    },
    install: async () => installWithProgress(context, name, folder, files),
    approve: async () => {
      // The same read as the run flow for apps of the user (links allowed, node_modules left out).
      const now = await readAppFiles(folder, { allowLinks: true });
      await approveSaved(context, folderUri, contentHash(now));
    },
  });
}

/** Installs the packages with a cancellable progress. False: the user canceled. */
function installWithProgress(
  context: vscode.ExtensionContext,
  name: string,
  folder: string,
  files: readonly AppFile[],
): Thenable<boolean> {
  const log = appOutput(context);
  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: vscode.l10n.t('Installing the packages of {0}', name),
      cancellable: true,
    },
    async (_progress, token) => {
      const abort = new AbortController();
      const subscription = token.onCancellationRequested(() => {
        abort.abort();
      });
      try {
        await installPackages(
          folder,
          lockFileNames(files),
          (line) => {
            log.info(`${name}: ${line}`);
          },
          abort.signal,
        );
        return true;
      } catch (error) {
        if (abort.signal.aborted) {
          return false;
        }
        if (error instanceof NoPackageManagerError) {
          throw new Error(
            vscode.l10n.t('Install Node.js (with npm), or pnpm, yarn or bun, then try again.'),
            { cause: error },
          );
        }
        if (error instanceof InstallFailedError) {
          log.error(error.message);
          log.show(true);
        }
        throw error;
      } finally {
        subscription.dispose();
      }
    },
  );
}

/**
 * Pastes the result into the agent terminal of the environment and presses Enter: the visible
 * one, else the user picks one, else a notification (the agent can call vscode_get_app_review).
 * Called only after a click of the user (see the top of this file).
 */
async function tellAgent(review: Review, environment: vscode.Uri): Promise<void> {
  const text = feedbackText(review);
  const folder = (vscode.workspace.workspaceFolders ?? []).find(
    (candidate) => candidate.uri.toString() === environment.toString(),
  );
  // The only (or the only visible) agent terminal is used directly; else the user picks one.
  const target =
    folder === undefined
      ? undefined
      : await pickAgentTarget([folder], {
          title: vscode.l10n.t('Send Review Result To'),
          placeHolder: vscode.l10n.t('Pick the AI agent that gets the review result'),
        });
  if (target) {
    await sendToTarget(target, text, true);
    return;
  }
  const copy = vscode.l10n.t('Copy Result');
  const answer = await vscode.window.showInformationMessage(
    vscode.l10n.t(
      'No AI agent terminal got the result. The agent can read it with the tool vscode_get_app_review (review id {0}).',
      review.id,
    ),
    copy,
  );
  if (answer === copy) {
    await vscode.env.clipboard.writeText(text);
  }
}
