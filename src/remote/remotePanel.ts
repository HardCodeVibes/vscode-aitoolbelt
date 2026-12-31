// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { webviewHtml } from '../utils/webviewHtml';
import { CODE_MS } from './access';
import { localUrl } from './addresses';
import { errorText } from './errorText';
import {
  isRemoteMessage,
  REMOTE_STRINGS,
  type RemoteExtra,
  type RemoteFromWebview,
  type RemoteToWebview,
} from './protocol';
import { qrPath } from './qrCode';
import { askAccess, askInput, askNetwork } from './questions';
import type { RemoteManager } from './remoteManager';
import { qrAddress } from './tunnel';
import type { RemoteStatus } from './types';

const VIEW_TYPE = 'aitoolbelt.remoteControl';

/** Not official, so a new VS Code can miss them. */
const EXTRA_COMMANDS: Record<RemoteExtra, string> = {
  forwardByHand: 'remote.tunnel.forwardCommandPalette',
  openPorts: '~remote.forwardedPorts.focus',
};
const EXTRAS = Object.keys(EXTRA_COMMANDS) as RemoteExtra[];

/** A code that ends in this time is not worth a scan. */
const CODE_REST_MS = 1_000;
const COPIED_MS = 3_000;

/** The page "Remote Control". One tab per window. It shows the status of the manager and calls it. */
export class RemotePanel {
  private static current: RemotePanel | undefined;
  private readonly disposables: vscode.Disposable[];
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;
  private extras: RemoteExtra[] = [];
  /** For both QR pictures. */
  private code: { value: string; endsAt: number } | undefined;
  private codeTimer: NodeJS.Timeout | undefined;
  private forwarding: { step: 'waiting' | 'failed' } | undefined;
  /** The start of the run that `forwarding` and `isByHand` belong to. */
  private startedAt: number | undefined;
  /** We cannot see what the user does in the dialog of VS Code. */
  private isByHand = false;
  /** VS Code cannot tell us if a forward ended. */
  private forwardedPort: number | undefined;

  static show(context: vscode.ExtensionContext, manager: RemoteManager): void {
    if (RemotePanel.current) {
      RemotePanel.current.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      vscode.l10n.t('Remote Control'),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
      },
    );
    RemotePanel.current = new RemotePanel(context, panel, manager);
  }

  private constructor(
    context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private readonly manager: RemoteManager,
  ) {
    panel.iconPath = new vscode.ThemeIcon('broadcast');
    this.disposables = [
      panel.webview.onDidReceiveMessage((message: unknown) => {
        if (isRemoteMessage(message)) {
          void this.answer(message);
        }
      }),
      // This also comes for codes and heartbeats.
      manager.onDidChange(() => {
        this.refreshLater();
      }),
      panel.onDidChangeViewState(() => {
        this.refreshLater();
      }),
      panel.onDidDispose(() => {
        this.dispose();
      }),
    ];
    panel.webview.html = webviewHtml(
      context.extensionUri,
      panel.webview,
      'remote',
      vscode.l10n.t('Remote Control'),
      REMOTE_STRINGS,
    );
  }

  private dispose(): void {
    this.disposed = true;
    RemotePanel.current = undefined;
    clearTimeout(this.codeTimer);
    this.disposables.forEach((disposable) => {
      disposable.dispose();
    });
  }

  private async answer(message: RemoteFromWebview): Promise<void> {
    try {
      await this.handle(message);
      await this.refresh();
    } catch (error) {
      void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', errorText(error)));
      this.refreshLater();
    }
  }

  private async handle(message: RemoteFromWebview): Promise<void> {
    const { manager } = this;
    switch (message.type) {
      case 'ready':
        await this.findExtras();
        return;
      case 'start':
        await manager.start();
        return;
      case 'stop':
        await manager.stop();
        return;
      case 'newCode':
        await this.endCode();
        return;
      case 'changeAccess':
        await this.changeAccess();
        return;
      case 'changeNetwork':
        await this.changeNetwork();
        return;
      case 'changePassword':
        await manager.changePassword();
        return;
      case 'newCertificate':
        await manager.newCertificate();
        return;
      case 'forward':
      case 'checkAgain':
        await this.forward();
        return;
      case 'forwardByHand':
        this.isByHand = true;
        await vscode.commands.executeCommand(EXTRA_COMMANDS.forwardByHand);
        return;
      case 'openPorts':
        await vscode.commands.executeCommand(EXTRA_COMMANDS.openPorts);
        return;
      case 'copy':
        await this.copyAddress(message.what);
        return;
      case 'signOut':
        await manager.signOut(message.hash);
        return;
      case 'setInput':
        // Always here: the page only sends what the user clicked.
        if (!message.isAllowed || (await askInput())) {
          await manager.setInputAllowed(message.isAllowed);
        }
        return;
    }
  }

  private async findExtras(): Promise<void> {
    const commands = new Set(await vscode.commands.getCommands(true));
    this.extras = EXTRAS.filter((extra) => commands.has(EXTRA_COMMANDS[extra]));
  }

  /** The user asks for a new code, for example because somebody saw this one. */
  private async endCode(): Promise<void> {
    const { code } = this;
    this.code = undefined;
    if (code) {
      await this.manager.endCode(code.value);
    }
  }

  private async changeAccess(): Promise<void> {
    const access = await askAccess();
    // The same access again would forget the network that the user chose.
    if (access !== undefined && access !== (await this.manager.status()).state?.access) {
      await this.manager.setAccess(access);
    }
  }

  private async changeNetwork(): Promise<void> {
    const { state } = await this.manager.status();
    const address = await askNetwork(this.manager.networks(), state?.address);
    if (address !== undefined) {
      await this.manager.setAccess('network', address);
    }
  }

  /** Can take minutes: VS Code can ask for the GitHub login, also in another window. */
  private async forward(): Promise<void> {
    if (this.forwarding?.step === 'waiting') {
      return;
    }
    const own = { step: 'waiting' } as const;
    this.forwarding = own;
    this.refreshLater();
    const tunnel = await this.manager.forward().catch(() => undefined);
    // After a stop, the answer does not belong to the new run.
    if (this.forwarding === own) {
      this.forwarding = tunnel === undefined ? { step: 'failed' } : undefined;
    }
  }

  private async copyAddress(what: 'local' | 'internet'): Promise<void> {
    const { state, certificate } = await this.manager.status();
    const address =
      what === 'internet' ? state?.tunnel : state && localUrl(state, certificate !== undefined);
    if (address !== undefined) {
      await vscode.env.clipboard.writeText(address);
      vscode.window.setStatusBarMessage(vscode.l10n.t('The address was copied.'), COPIED_MS);
    }
  }

  /** One after the other: two at the same time would make two codes. */
  private refresh(): Promise<void> {
    this.queue = this.queue.catch(() => undefined).then(() => this.postState());
    return this.queue;
  }

  private refreshLater(): void {
    // For example a busy file. The next change comes soon.
    this.refresh().catch(() => undefined);
  }

  private async postState(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const status = await this.manager.status();
    // Also while the page is hidden: the user can stop the server then.
    this.follow(status);
    if (!this.isVisible()) {
      return;
    }
    const { state, certificate } = status;
    const tunnel = state?.tunnel;
    // The state also knows it when another window or a takeover asks.
    const forwarding =
      state?.forward === 'waiting' ? 'waiting' : (this.forwarding?.step ?? state?.forward);
    const local = state && localUrl(state, certificate !== undefined);
    // Without a network address, the local one is only for this computer.
    const hasLocalQr = state?.address !== undefined;
    const code = hasLocalQr || tunnel !== undefined ? await this.openCode() : undefined;
    const message: RemoteToWebview = {
      type: 'state',
      status,
      isRemoteWindow: vscode.env.remoteName !== undefined,
      extras: this.extras,
      ...(local !== undefined && { localUrl: local }),
      ...(tunnel !== undefined && { tunnelUrl: tunnel }),
      ...(code && {
        codeEndsAt: code.endsAt,
        ...(hasLocalQr && local !== undefined && { localQr: qrPath(qrAddress(local, code.value)) }),
        ...(tunnel !== undefined && { tunnelQr: qrPath(qrAddress(tunnel, code.value)) }),
      }),
      ...(forwarding && { forwarding }),
      ...(!state && this.forwardedPort !== undefined && { forwardedPort: this.forwardedPort }),
    };
    if (this.isVisible()) {
      await this.panel.webview.postMessage(message);
    }
  }

  /** A method, so TypeScript does not keep a narrowed value across `await`. */
  private isVisible(): boolean {
    return !this.disposed && this.panel.visible;
  }

  private follow({ state }: RemoteStatus): void {
    if (state?.startedAt !== this.startedAt) {
      this.startedAt = state?.startedAt;
      this.forwarding = undefined;
      this.isByHand = false;
    }
    if (state) {
      // VS Code can also go on after our time limit.
      const isMaybeForwarded =
        state.tunnel !== undefined ||
        state.forward !== undefined ||
        this.forwarding !== undefined ||
        this.isByHand;
      this.forwardedPort = isMaybeForwarded ? state.port : undefined;
    }
    if (this.forwarding?.step === 'failed' && state?.tunnel !== undefined) {
      this.forwarding = undefined;
    }
  }

  /** The same code as long as a phone can use it. None is made while nobody can see it. */
  private async openCode(): Promise<{ value: string; endsAt: number } | undefined> {
    const { code } = this;
    if (
      code &&
      code.endsAt - Date.now() > CODE_REST_MS &&
      (await this.manager.isCodeOpen(code.value))
    ) {
      return code;
    }
    if (!this.isVisible()) {
      return undefined;
    }
    // Before the call, so the page never shows a code that is too old.
    const endsAt = Date.now() + CODE_MS;
    const next = { value: await this.manager.newCode(), endsAt };
    this.code = next;
    clearTimeout(this.codeTimer);
    this.codeTimer = setTimeout(() => {
      this.refreshLater();
    }, CODE_MS);
    if (this.disposed) {
      clearTimeout(this.codeTimer);
    }
    return next;
  }
}
