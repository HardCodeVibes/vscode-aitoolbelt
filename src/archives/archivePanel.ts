// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The WebView of one archive tab: sends the view, and does what the user clicks. The decisions are
// in ArchiveDocument and in the pure modules (archiveView, texts).

import { randomBytes } from 'node:crypto';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { collectSources } from './addSources';
import type { ArchiveDocument } from './archiveDocument';
import { entryUri } from './archivePlaces';
import { buildReadyView, nearestFolder, readOnlyText } from './archiveView';
import {
  type AutoSaveConsent,
  allowAutoSave,
  ask,
  runWithProgress,
  showError,
  withPassword,
} from './dialogs';
import type { ExtractResult } from './extract';
import { isOtherZip } from './formats';
import { followLinks } from './links';
import {
  ARCHIVE_STRINGS,
  isArchiveMessage,
  type ArchiveFromWebview,
  type ArchiveToWebview,
  type ArchiveView,
} from './protocol';
import { ArchiveError } from './reader';
import {
  addLabel,
  errorText,
  extractReport,
  extractSummary,
  itemLabel,
  largeFileQuestion,
  otherZipQuestion,
  viewNote,
} from './texts';
import { messageText } from './visibleText';

/** VS Code loads a file as a whole, so ask before it opens a larger one. */
const MAX_OPEN_SIZE = 52_428_800;

/** Names in one question. */
const MAX_NAMES = 10;

function nameList(entries: readonly string[]): string {
  const names = entries.slice(0, MAX_NAMES);
  return [...names, ...(entries.length > names.length ? ['...'] : [])].join('\n');
}

export interface ArchivePanelOptions {
  extensionUri: vscode.Uri;
  document: ArchiveDocument;
  /** The address of the tab. For an archive from another place, "document.file" is only a copy. */
  uri: vscode.Uri;
  autoSave: AutoSaveConsent;
  /** Runs for each message, before the work. */
  onMessage: () => void;
  /** Tries again after an error. */
  onRetry: () => Promise<void>;
  /** Runs when the user sees the tab again. */
  onVisible: () => Promise<void>;
}

export class ArchivePanel {
  private readonly document: ArchiveDocument;
  private folder = '';
  private search = '';
  private select: { id: number; paths: string[] } | undefined;
  private isReady = false;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly options: ArchivePanelOptions,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.document = options.document;
    const dist = vscode.Uri.joinPath(options.extensionUri, 'dist');
    panel.webview.options = { enableScripts: true, localResourceRoots: [dist] };
    panel.webview.html = this.renderHtml(dist);
    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: unknown) => {
        // Messages from the WebView are not trusted: check the shape first.
        if (isArchiveMessage(message)) {
          options.onMessage();
          void this.handle(message).catch(showError);
        }
      }),
      panel.onDidChangeViewState(() => {
        if (panel.visible) {
          // Some drives send no file events.
          void options.onVisible().catch(showError);
        }
      }),
      new vscode.Disposable(
        this.document.onDidUpdate(() => {
          this.post();
        }),
      ),
      panel.onDidDispose(() => {
        this.dispose();
      }),
    );
  }

  /** The panel stays: another ArchivePanel can use it. */
  dispose(): void {
    this.isReady = false;
    this.disposables.forEach((item) => {
      item.dispose();
    });
  }

  private async handle(message: ArchiveFromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.isReady = true;
        this.post();
        return;
      case 'retry':
        // The view shows the error.
        await this.options.onRetry().catch(() => undefined);
        return;
      case 'password':
        await this.document.open(message.value).catch(() => undefined);
        return;
      case 'openFolder':
        this.folder = message.path;
        this.search = '';
        this.post();
        return;
      case 'openFile':
        await this.openFile(message.path);
        return;
      case 'search':
        this.search = message.text;
        this.post();
        return;
      case 'extract':
        await this.extract(message.paths);
        return;
      case 'addFiles':
        await this.add('files');
        return;
      case 'addFolder':
        await this.add('folders');
        return;
      case 'delete':
        await this.document.change(itemLabel(vscode.l10n, 'delete', message.paths), (model) =>
          model.remove(message.paths),
        );
        return;
      case 'restore':
        await this.document.change(itemLabel(vscode.l10n, 'restore', message.paths), (model) =>
          model.restore(message.paths),
        );
        return;
      case 'setWrite':
        await this.setWrite(message.write);
        return;
    }
  }

  private post(): void {
    if (this.isReady) {
      const message: ArchiveToWebview = { type: 'view', view: this.view() };
      void this.panel.webview.postMessage(message);
    }
  }

  private view(): ArchiveView {
    const { state, archive, model } = this.document;
    if (state.kind === 'error') {
      return { kind: 'error', message: errorText(vscode.l10n, state.error) };
    }
    if (state.kind !== 'ready') {
      return state;
    }
    if (archive === undefined || model === undefined) {
      return { kind: 'loading' };
    }
    this.folder = nearestFolder(model, this.folder);
    const { write, readOnlyReason, diskChange, isRestoreFailed } = this.document;
    const note = viewNote(vscode.l10n, {
      ...{ warning: archive.warning, diskChange, isRestoreFailed, hasChanges: model.dirty },
    });
    const { folder, search, select, fileName } = this;
    return buildReadyView({
      ...{ fileName, archive, model, write, readOnlyReason, note, folder, search, select },
    });
  }

  private get fileName(): string {
    return path.basename(this.document.file);
  }

  /** The folder of the archive on the disk, when it has one. */
  private get diskFolder(): { defaultUri?: vscode.Uri } {
    return this.options.uri.scheme === 'file'
      ? { defaultUri: vscode.Uri.file(path.dirname(this.document.file)) }
      : {};
  }

  private async openFile(entry: string): Promise<void> {
    const { document } = this;
    const { model } = document;
    // The target of a link gets the changes, so open the target.
    const target = model === undefined ? undefined : followLinks(model, entry);
    const node = target === undefined ? undefined : model?.node(target);
    if (target === undefined || node === undefined) {
      const text = vscode.l10n.t('"{0}" does not lead to a file in the archive.', entry);
      void vscode.window.showWarningMessage(messageText(text));
      return;
    }
    if (node.kind === 'folder') {
      this.folder = target;
      this.search = '';
      this.post();
      return;
    }
    const uri = entryUri(this.options.uri, target);
    if (uri === undefined) {
      const text = vscode.l10n.t('VS Code cannot open a file with this name: "{0}"', target);
      void vscode.window.showWarningMessage(messageText(text));
      return;
    }
    if (node.size > MAX_OPEN_SIZE && !(await ask(largeFileQuestion(vscode.l10n, target)))) {
      return;
    }
    if (node.encrypted) {
      // The file system cannot ask for the password.
      await withPassword(document, () => document.readContent(target));
    }
    await vscode.commands.executeCommand('vscode.open', uri);
  }

  private async setWrite(write: boolean): Promise<void> {
    const { document, fileName } = this;
    if (write && !document.write) {
      const reason = document.readOnlyReason;
      if (reason !== undefined) {
        const text = readOnlyText(vscode.l10n, reason, document.archive);
        void vscode.window.showWarningMessage(messageText(text));
        this.post();
        return;
      }
      if (
        isOtherZip(document.archive?.type ?? '', fileName) &&
        !(await ask(otherZipQuestion(vscode.l10n, fileName)))
      ) {
        return;
      }
      if (!(await allowAutoSave(this.options.autoSave, this.options.uri))) {
        return;
      }
    }
    if (!document.setWrite(write)) {
      void vscode.window.showWarningMessage(
        write
          ? vscode.l10n.t('The archive cannot be changed now.')
          : vscode.l10n.t('Save or discard your changes first.'),
      );
      this.post();
    }
  }

  private async add(kind: 'files' | 'folders'): Promise<void> {
    const { document, folder } = this;
    if (!document.write) {
      return;
    }
    const uris = await vscode.window.showOpenDialog({
      ...{ canSelectFiles: kind === 'files', canSelectFolders: kind === 'folders' },
      ...{ canSelectMany: true, openLabel: vscode.l10n.t('Add') },
      ...this.diskFolder,
    });
    if (uris === undefined || uris.length === 0) {
      return;
    }
    const title = vscode.l10n.t('Adding files...');
    const sources = await runWithProgress(title, undefined, (signal) =>
      collectSources(
        uris.map((uri) => uri.fsPath),
        folder,
        signal,
      ),
    );
    if (sources.skipped.length > 0) {
      void vscode.window.showWarningMessage(
        sources.skipped.length === 1
          ? vscode.l10n.t('1 symbolic link or special file was not added.')
          : vscode.l10n.t(
              '{0} symbolic links or special files were not added.',
              sources.skipped.length,
            ),
      );
    }
    const existing = sources.files.filter(
      (file) => document.model?.node(file.path)?.kind === 'file',
    );
    let { files, picked } = sources;
    if (existing.length > 0) {
      const replace = vscode.l10n.t('Replace');
      const skip = vscode.l10n.t('Skip');
      const names = existing.map((file) => file.path);
      const answer = await vscode.window.showWarningMessage(
        existing.length === 1
          ? vscode.l10n.t('1 file is already in the archive.')
          : vscode.l10n.t('{0} files are already in the archive.', existing.length),
        { modal: true, detail: messageText(nameList(names)) },
        replace,
        skip,
      );
      if (answer === undefined) {
        return;
      }
      if (answer === skip) {
        const skipped = new Set(names);
        files = files.filter((file) => !skipped.has(file.path));
        picked = picked.filter((entry) => !skipped.has(entry));
      }
    }
    if (files.length + sources.emptyFolders.length === 0) {
      return;
    }
    const label = addLabel(vscode.l10n, kind, picked);
    // Not earlier: the view looks for the entries as soon as the id is new.
    const onAdded = (): void => {
      this.select = { id: (this.select?.id ?? 0) + 1, paths: picked };
    };
    await runWithProgress(title, undefined, (signal, report) =>
      document.addFiles(label, files, sources.emptyFolders, signal, report, onAdded),
    );
  }

  private async extract(paths: readonly string[]): Promise<void> {
    // The full path for search results: two files with the same name must not collide.
    const base = this.search === '' && paths.length > 0 ? this.folder : '';
    const [target] =
      (await vscode.window.showOpenDialog({
        ...{ canSelectFiles: false, canSelectFolders: true, canSelectMany: false },
        ...{ openLabel: vscode.l10n.t('Extract Here'), ...this.diskFolder },
      })) ?? [];
    if (target === undefined) {
      return;
    }
    const run = (ignoreSpace: boolean): Promise<ExtractResult> =>
      withPassword(this.document, () =>
        runWithProgress(vscode.l10n.t('Extracting files...'), undefined, (signal, onProgress) =>
          this.document.extract({
            ...{ paths: paths.length === 0 ? 'all' : paths, base, targetDir: target.fsPath },
            ...{ ignoreSpace, signal, onProgress, onConflict: askForConflicts },
          }),
        ),
      );
    let result: ExtractResult;
    try {
      result = await run(false);
    } catch (error) {
      if (!(error instanceof ArchiveError && error.code === 'noSpace')) {
        throw error;
      }
      const goOn = await ask({
        message: vscode.l10n.t('There is not enough free space in this folder.'),
        detail: vscode.l10n.t(
          'Nothing was extracted. The archive can also have a wrong size in its list. Then the files still fit.',
        ),
        button: vscode.l10n.t('Extract Anyway'),
      });
      if (!goOn) {
        return;
      }
      result = await run(true);
    }
    // Without waiting: the user can close the message at any time.
    void showExtractResult(target, result).catch(showError);
  }

  private renderHtml(dist: vscode.Uri): string {
    const { webview } = this.panel;
    const asset = (...parts: string[]): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts)).toString();
    const nonce = randomBytes(16).toString('base64');
    const strings = Object.fromEntries(ARCHIVE_STRINGS.map((text) => [text, vscode.l10n.t(text)]));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset('codicons', 'codicon.css')}" id="vscode-codicon-stylesheet" nonce="${nonce}">
  <link rel="stylesheet" href="${asset('webview', 'archive-style.css')}" nonce="${nonce}">
  <title>${vscode.l10n.t('Archive Editor')}</title>
</head>
<body>
  <div id="root" data-strings="${escapeHtml(JSON.stringify(strings))}"></div>
  <script nonce="${nonce}" src="${asset('webview', 'archive.js')}"></script>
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

async function askForConflicts(
  entries: readonly string[],
): Promise<'overwrite' | 'skip' | 'cancel'> {
  const overwrite = vscode.l10n.t('Overwrite');
  const skip = vscode.l10n.t('Skip Existing');
  const answer = await vscode.window.showWarningMessage(
    entries.length === 1
      ? vscode.l10n.t('1 file already exists in this folder.')
      : vscode.l10n.t('{0} files already exist in this folder.', entries.length),
    { modal: true, detail: messageText(nameList(entries)) },
    overwrite,
    skip,
  );
  return answer === overwrite ? 'overwrite' : answer === skip ? 'skip' : 'cancel';
}

async function showExtractResult(folder: vscode.Uri, result: ExtractResult): Promise<void> {
  const { text, isProblem, hasDetails } = extractSummary(vscode.l10n, result);
  const openFolder = vscode.l10n.t('Open Folder');
  const showSkipped = vscode.l10n.t('Show Skipped');
  const show = isProblem ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  const answer = await show(
    messageText(text),
    ...[openFolder, ...(hasDetails ? [showSkipped] : [])],
  );
  if (answer === openFolder) {
    // The file manager of this computer cannot show a folder of a remote computer.
    await (vscode.env.remoteName === undefined
      ? vscode.commands.executeCommand('revealFileInOS', folder)
      : vscode.commands.executeCommand('vscode.openFolder', folder, { forceNewWindow: true }));
  } else if (answer === showSkipped) {
    const content = extractReport(vscode.l10n, result);
    const report = await vscode.workspace.openTextDocument({ content, language: 'plaintext' });
    await vscode.window.showTextDocument(report);
  }
}
