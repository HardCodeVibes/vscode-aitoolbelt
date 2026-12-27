// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The custom editor of .ai-board files. It shows the board and sends every change of the view to
// the BoardService. The messages of the view are not trusted.

import * as path from 'node:path';

import * as vscode from 'vscode';

import { isInsideFolder } from '../bridge/tools';
import { findAgentTargets, pickAgentTarget, sendToTarget } from '../prompts/targets';
import { isOnDisk } from '../utils/folders';
import { webviewHtml } from '../utils/webviewHtml';
import { userName } from './author';
import {
  copyNextToBoard,
  imageType,
  isReallyInside,
  placeOfBoard,
  resolveLink,
} from './boardFiles';
import { BoardImages } from './boardImages';
import type { BoardService, BoardState } from './boardService';
import { readBoard } from './format';
import { linkKind } from './linkKind';
import { relativeLink } from './links';
import {
  BOARD_STRINGS,
  isBoardMessage,
  isViewState,
  sendText,
  type BoardFromWebview,
  type BoardToWebview,
  type BoardViewState,
} from './protocol';
import { boardRevision, cardRevision } from './revision';
import { UNCERTAIN } from './saveOutcome';
import { BOARD_VIEW_TYPE, LIMITS, type Actor, type Board, type BoardOperation } from './types';
import { userText } from './userText';

/** A burst of changes sends one message. */
const SEND_DELAY_MS = 50;
const VIEW_KEY = 'aitoolbelt.boardView:';
const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i;

type Message<T extends BoardFromWebview['type']> = Extract<BoardFromWebview, { type: T }>;

const emptyView = (): BoardViewState => ({
  filter: { text: '', types: [], priorities: [], blocked: false },
  collapsed: [],
  withoutEpicCollapsed: false,
});

function readOnlyText(reason: 'typing' | 'untrusted' | 'missing'): string {
  switch (reason) {
    case 'typing':
      return vscode.l10n.t(
        'The board has unsaved changes. Save the file to change the board here.',
      );
    case 'untrusted':
      return vscode.l10n.t('You did not trust this folder, so the board is read-only.');
    case 'missing':
      return vscode.l10n.t('The file of this board does not exist. The board is read-only.');
  }
}

function markdownLink(name: string, link: string): string {
  const label = name.replace(/\p{Cc}/gu, ' ').replace(/[\\[\]]/g, '\\$&');
  return `${IMAGE_NAME.test(name) ? '!' : ''}[${label}](${link})`;
}

const unreadable = (): Error => new Error(vscode.l10n.t('The file could not be read.'));

async function fileSize(uri: vscode.Uri): Promise<number> {
  try {
    return (await vscode.workspace.fs.stat(uri)).size;
  } catch {
    throw unreadable();
  }
}

/** The link to a file that the user picked. A file that the board cannot use is copied first. */
async function linkToFile(board: vscode.Uri, source: vscode.Uri): Promise<string | undefined> {
  const name = path.posix.basename(source.path);
  const place = await placeOfBoard(board);
  if (
    place &&
    isOnDisk(source) &&
    isInsideFolder(place.root.fsPath, source.fsPath) &&
    (await isReallyInside(place.root, source))
  ) {
    return markdownLink(name, relativeLink(board.fsPath, source.fsPath));
  }
  // Before the file is read, because it goes into memory as a whole.
  if ((await fileSize(source)) > LIMITS.attachBytes) {
    throw new Error(
      vscode.l10n.t(
        '"{0}" was not copied. Only files up to {1} MB are copied next to a board.',
        name,
        LIMITS.attachBytes / 1024 / 1024,
      ),
    );
  }
  const copy = vscode.l10n.t('Copy');
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t(
      '"{0}" is outside of the folder that this board can use. Copy it next to the board?',
      name,
    ),
    { modal: true },
    copy,
  );
  if (answer !== copy) {
    return undefined;
  }
  let content: Uint8Array;
  try {
    content = await vscode.workspace.fs.readFile(source);
  } catch {
    throw unreadable();
  }
  return markdownLink(name, await copyNextToBoard(board, name, content));
}

async function pickFile(board: vscode.Uri): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    title: vscode.l10n.t('Attach File'),
    openLabel: vscode.l10n.t('Attach'),
    defaultUri: vscode.Uri.joinPath(board, '..'),
  });
  const source = picked?.[0];
  return source && linkToFile(board, source);
}

async function copyImage(board: vscode.Uri, data: string): Promise<string | undefined> {
  const content = Buffer.from(data, 'base64');
  const type = content.length <= LIMITS.imageBytes ? imageType(content) : undefined;
  if (type === undefined) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('Only PNG, JPEG, GIF and WebP images up to 5 MB can be pasted.'),
    );
    return undefined;
  }
  const name = `image.${type === 'image/jpeg' ? 'jpg' : type.slice('image/'.length)}`;
  return markdownLink(name, await copyNextToBoard(board, name, content));
}

/** Opens a link of a board after a click. It never runs anything. */
async function openLink(board: vscode.Uri, href: string): Promise<void> {
  const link = linkKind(href);
  if (link.kind === 'web') {
    // As a string, VS Code opens the address as it is (see utils/openUrl.ts).
    await vscode.env.openExternal(link.url as unknown as vscode.Uri);
    return;
  }
  if (link.kind === 'refused') {
    void vscode.window.showInformationMessage(
      vscode.l10n.t(
        'This link cannot be opened. A board opens only links to files, http, https and mailto.',
      ),
    );
    return;
  }
  const target = await resolveLink(board, href, true);
  if (!target.ok) {
    void vscode.window.showWarningMessage(target.error);
    return;
  }
  const { type } = await vscode.workspace.fs.stat(target.value);
  const isFolder = (type & vscode.FileType.Directory) !== 0;
  await vscode.commands.executeCommand(isFolder ? 'revealInExplorer' : 'vscode.open', target.value);
}

/** One open tab of a board. */
class BoardTab {
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The states go out one after the other, so an old one never follows a newer one. */
  private sending: Promise<void> = Promise.resolve();
  /** The text of the document before the next change. "authorOfUndo" needs it. */
  private text: string;
  /** The board that the view shows. */
  private shown: Board | undefined;
  private name: Promise<string> | undefined;
  /** What the page has. VS Code makes a new page when a hidden tab is shown again. */
  private images = new BoardImages();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly service: BoardService,
    private readonly document: vscode.TextDocument,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.text = document.getText();
    const { webview } = panel;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
    };
    const disposables = [
      webview.onDidReceiveMessage((message: unknown) => {
        if (isBoardMessage(message)) {
          this.run(this.handle(message));
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        this.changed(event);
      }),
      // A save ends the unsaved typing without a change of the text.
      vscode.workspace.onDidSaveTextDocument((saved) => {
        if (saved.uri.toString() === document.uri.toString()) {
          this.refresh();
        }
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        this.refresh();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.refresh();
      }),
      ...this.watchFile(),
    ];
    panel.onDidDispose(() => {
      this.disposed = true;
      clearTimeout(this.timer);
      disposables.forEach((disposable) => {
        disposable.dispose();
      });
    });
    webview.html = webviewHtml(
      context.extensionUri,
      webview,
      'board',
      vscode.l10n.t('Board'),
      BOARD_STRINGS,
      { dataImages: true },
    );
  }

  /** Changes of the file that VS Code does not load into the document. */
  private watchFile(): vscode.Disposable[] {
    const { uri } = this.document;
    if (!isOnDisk(uri)) {
      return [];
    }
    // Not the file name as pattern: it can have characters like "[".
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.joinPath(uri, '..'), '*'),
    );
    const name = path.posix.basename(uri.path).toLowerCase();
    const onFile = (changed: vscode.Uri): void => {
      if (path.posix.basename(changed.path).toLowerCase() === name) {
        this.refresh();
      }
    };
    return [
      watcher,
      watcher.onDidCreate(onFile),
      watcher.onDidChange(onFile),
      watcher.onDidDelete(onFile),
    ];
  }

  private run(action: Promise<unknown>): void {
    void action.catch((error: unknown) => {
      if (!this.disposed) {
        void vscode.window.showErrorMessage(
          vscode.l10n.t('AI ToolBelt: {0}', error instanceof Error ? error.message : String(error)),
        );
      }
    });
  }

  private async post(message: BoardToWebview): Promise<void> {
    if (!this.disposed) {
      await this.panel.webview.postMessage(message);
    }
  }

  private refresh(): void {
    this.timer ??= setTimeout(() => {
      this.run(this.sendNow());
    }, SEND_DELAY_MS);
  }

  /** Sends the state now, also a waiting one. */
  private sendNow(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const sent = this.sending.then(() => this.sendState());
    this.sending = sent.catch(() => undefined);
    return sent;
  }

  private async sendState(): Promise<void> {
    // Every time, also for the undo: the service must know the text of the file.
    const state = await this.service.read(this.document.uri);
    await this.post(await this.messageOf(state));
  }

  private async messageOf(state: BoardState): Promise<BoardToWebview> {
    let board: Board;
    let readOnly: string | undefined;
    if (state.ok) {
      board = state.board;
    } else if (
      state.reason === 'typing' ||
      state.reason === 'untrusted' ||
      state.reason === 'missing'
    ) {
      const current = readBoard(this.document.getText());
      const known = current.ok ? current.board : this.shown;
      if (!known) {
        // Then "current" is not ok.
        const failure = current as Extract<typeof current, { ok: false }>;
        return { type: 'error', reason: failure.reason, detail: userText(failure) };
      }
      board = known;
      readOnly = readOnlyText(state.reason);
    } else {
      return { type: 'error', reason: state.reason, detail: userText(state) };
    }
    this.shown = board;
    if (!isOnDisk(this.document.uri)) {
      readOnly = vscode.l10n.t(
        'This board is not a file on a disk, so it is read-only. Open the file itself to change it.',
      );
    }
    const place = await placeOfBoard(this.document.uri);
    const access =
      place?.containerPath === undefined ? 'outside' : board.agentAccess ? 'on' : 'off';
    const view = this.context.workspaceState.get(this.viewKey());
    return {
      type: 'board',
      uri: this.document.uri.toString(),
      board,
      revisions: Object.fromEntries(board.cards.map((card) => [card.id, cardRevision(card)])),
      boardRevision: boardRevision(board),
      ...(readOnly === undefined ? {} : { readOnly }),
      access,
      canSend: access === 'on',
      view: isViewState(view) ? view : emptyView(),
    };
  }

  private viewKey(): string {
    return VIEW_KEY + this.document.uri.toString();
  }

  private isActiveTab(): boolean {
    const { activeTab, viewColumn } = vscode.window.tabGroups.activeTabGroup;
    const input = activeTab?.input;
    // The same board can be open in two groups. Only one of the tabs is the active one.
    return (
      viewColumn === this.panel.viewColumn &&
      input instanceof vscode.TabInputCustom &&
      input.viewType === BOARD_VIEW_TYPE &&
      input.uri.toString() === this.document.uri.toString()
    );
  }

  private changed({ document, contentChanges, reason }: vscode.TextDocumentChangeEvent): void {
    // Without changes, only the unsaved state is another one.
    if (document.uri.toString() !== this.document.uri.toString() || contentChanges.length === 0) {
      return;
    }
    const before = this.text;
    this.text = document.getText();
    // A reason is there only for Undo and Redo. "isDirty" can still be false now.
    if (reason !== undefined && this.isActiveTab()) {
      this.saveStep(reason, before, this.text);
    }
    this.refresh();
  }

  /**
   * Saves an undo or a redo only if the step is a change of the service. Every other step can give a
   * text that the user typed and never saved.
   */
  private saveStep(reason: vscode.TextDocumentChangeReason, before: string, after: string): void {
    const isUndo = reason === vscode.TextDocumentChangeReason.Undo;
    // A redo does again the change from "before" to "after".
    const author = isUndo
      ? this.service.authorOfUndo(before, after)
      : this.service.authorOfUndo(after, before);
    if (author !== undefined && isUndo) {
      // The old text never went through the formatter. A new step for it would end the redo of all
      // changes, so this text is saved as it is.
      this.run(this.saveUndo(after, author, true));
    } else if (author !== undefined) {
      this.run(this.finishRedo(after));
    } else {
      this.run(this.saveFormatStep(isUndo, before, after));
    }
  }

  /** A formatter can change the text in the save of a change. The redo needs this step too. */
  private async finishRedo(text: string): Promise<void> {
    if (await this.service.hasFormatStep(this.document.uri, text)) {
      await this.goOn('redo', text);
    } else {
      await this.saveUndo(text, undefined);
    }
  }

  /** The step of a formatter is no change of the board, so an undo goes on to the change itself. */
  private async saveFormatStep(isUndo: boolean, before: string, after: string): Promise<void> {
    const [text, formatted] = isUndo ? [after, before] : [before, after];
    if (!(await this.service.hasFormatStep(this.document.uri, text, formatted))) {
      return;
    }
    if (isUndo) {
      await this.goOn('undo', text);
    } else {
      await this.saveUndo(formatted, undefined);
    }
  }

  /** One more step, not more: "changed" handles it. "text" is the text that it starts from. */
  private async goOn(command: 'undo' | 'redo', text: string): Promise<void> {
    if (this.document.getText() !== text) {
      return;
    }
    // The command is for the active tab.
    if (this.isActiveTab()) {
      await vscode.commands.executeCommand(command);
    }
    // Without a step, the same board stays in another layout. Saved, it is not read-only.
    if (this.document.getText() === text) {
      await this.saveUndo(text, undefined);
    }
  }

  private async saveUndo(
    step: string,
    author: Actor | undefined,
    withoutFormatter = false,
  ): Promise<void> {
    const { document } = this;
    const isSaved = await this.service.saveUndo(document, step, async () => {
      // The command saves the active tab, so it must be this one.
      if (withoutFormatter && this.isActiveTab()) {
        await vscode.commands.executeCommand('workbench.action.files.saveWithoutFormatting');
        // Unsaved with the same text: the tab changed just then. Another text is a later step.
        if (!document.isDirty || document.getText() !== step) {
          return;
        }
      }
      await document.save();
    });
    if (isSaved && author?.kind === 'agent') {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('Undid a change of {0}. Use Redo to bring it back.', author.name),
      );
    }
  }

  private async handle(message: BoardFromWebview): Promise<void> {
    const { uri } = this.document;
    switch (message.type) {
      case 'ready':
        this.images = new BoardImages();
        this.refresh();
        return;
      case 'openJson':
        await vscode.commands.executeCommand(
          'vscode.openWith',
          uri,
          'default',
          this.panel.viewColumn,
        );
        return;
      case 'apply':
        await this.apply(message.request, message.operations);
        return;
      case 'openLink':
        await openLink(uri, message.href);
        return;
      case 'image':
        await this.sendImage(message);
        return;
      case 'attachFile':
        await this.attach(message.request, () => pickFile(uri));
        return;
      case 'pasteImage':
        await this.attach(message.request, () => copyImage(uri, message.data));
        return;
      case 'sendToAgent':
        await this.sendToAgent(message.id);
        return;
      case 'view':
        await this.context.workspaceState.update(this.viewKey(), message.view);
        return;
    }
  }

  /** The name for the cards, asked once per tab. */
  private authorName(): Promise<string> {
    this.name ??= placeOfBoard(this.document.uri).then((place) =>
      // The folder of the environment, never "workspace": a container can write there.
      userName(place?.environment?.uri.fsPath),
    );
    return this.name;
  }

  private async apply(request: number, operations: BoardOperation[]): Promise<void> {
    let answer: Extract<BoardToWebview, { type: 'applied' }> = {
      type: 'applied',
      request,
      ok: false,
      error: vscode.l10n.t('The change failed. Look at the board and try again.'),
      // An error that nobody expects can also come after the write.
      mayBeSaved: true,
    };
    try {
      if (!vscode.workspace.isTrusted) {
        // Before the name: it runs Git.
        answer = { type: 'applied', request, ok: false, error: userText({ code: 'untrusted' }) };
        return;
      }
      const actor = { kind: 'user', name: await this.authorName() } as const;
      const result = await this.service.apply(this.document.uri, operations, actor);
      answer = result.ok
        ? { type: 'applied', request, ok: true, added: result.added.map(({ id }) => id) }
        : {
            type: 'applied',
            request,
            ok: false,
            error: userText(result),
            ...(result.stale === undefined ? {} : { stale: result.stale }),
            ...(UNCERTAIN.includes(result.code) ? { mayBeSaved: true } : {}),
          };
      if (result.ok) {
        // The view must have the new board before the answer. Without a change, none waits.
        await (this.timer === undefined ? this.sending : this.sendNow());
      }
    } finally {
      // The view waits for an answer.
      await this.post(answer);
      if (!answer.ok) {
        // A closed tab cannot show it.
        if (this.disposed) {
          void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', answer.error));
        }
        this.refresh();
      }
    }
  }

  private async sendImage({ src }: Message<'image'>): Promise<void> {
    const { images } = this;
    const answer = await images.read(this.document.uri, src);
    // An answer for the page before would mix up the numbers of the files.
    if (images === this.images) {
      await this.post({ type: 'image', src, ...answer });
    }
  }

  /** Answers also without a link, so the view does not wait. */
  private async attach(request: number, link: () => Promise<string | undefined>): Promise<void> {
    let markdown: string | undefined;
    try {
      markdown = await link();
    } catch (error) {
      // These errors are texts for the user.
      void vscode.window.showWarningMessage(error instanceof Error ? error.message : String(error));
    }
    await this.post({ type: 'attached', request, ...(markdown === undefined ? {} : { markdown }) });
  }

  /** The only text that a board sends to an agent. It needs a click each time. */
  private async sendToAgent(id: number): Promise<void> {
    const place = await placeOfBoard(this.document.uri);
    if (
      place?.containerPath === undefined ||
      !place.environment ||
      this.shown?.agentAccess !== true ||
      !this.shown.cards.some((card) => card.id === id)
    ) {
      return;
    }
    if (findAgentTargets(place.environment).length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          'No AI agent is open. Run "AI Tools: Open coding environment", then try it again.',
        ),
      );
      return;
    }
    const target = await pickAgentTarget([place.environment], {
      title: vscode.l10n.t('Send to Agent'),
      placeHolder: vscode.l10n.t('Pick the AI agent that gets the card'),
    });
    if (target) {
      await sendToTarget(target, sendText(place.containerPath, id), true);
    }
  }
}

export function registerBoardEditor(context: vscode.ExtensionContext, service: BoardService): void {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(BOARD_VIEW_TYPE, {
      resolveCustomTextEditor: (document, panel) => {
        new BoardTab(context, service, document, panel);
      },
    }),
  );
}
