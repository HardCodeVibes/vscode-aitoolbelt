// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';

import * as vscode from 'vscode';

import type { ProgressStore } from '../progress/store';
import { TerminalRegistry } from '../terminals/registry';
import { CODE_MS, hashSecret, newSecret, SESSION_MS, type KnownHosts } from './access';
import { localUrl, networkAddresses, type NetworkAddress } from './addresses';
import { remoteCards } from './cards';
import {
  fingerprint,
  makeCertificate,
  needsNewCertificate,
  validUntil,
  type Certificate,
} from './certificate';
import { HOST_CHECK_MS, isLongBreak, nextBreak, nextHostStep, type AddressBreak } from './election';
import { errorText } from './errorText';
import { findFiles, listFolder, openLink, openRemoteFile, readPicture } from './files';
import { createHostApi } from './hostApi';
import { listenPublic, type Listener } from './listener';
import { hashPassword } from './password';
import { REMOTE_STRINGS, type RemoteEvent } from './protocol';
import { askAccess, askNewPassword } from './questions';
import { RemoteProblem } from './remoteProblem';
import { RemoteStore } from './store';
import { closeTab, tabText, watchTabs, windowView } from './tabs';
import { forwardPort } from './tunnel';
import {
  HEARTBEAT_MS,
  LOCK_MAX_AGE_MS,
  MAX_AGE_MS,
  type Access,
  type RemoteState,
  type RemoteStatus,
  type Result,
} from './types';
import { connectWindow, serveWindow, type HostMessages, type WindowActions } from './windowApi';

export const OPEN_REMOTE_CONTROL_COMMAND_ID = 'aitoolbelt.openRemoteControl';

const SETTINGS = 'aitoolbelt.remoteControl';
const PASSWORD_KEY = 'aitoolbelt.remoteControl.password';
const CERTIFICATE_KEY = 'aitoolbelt.remoteControl.certificate';
/** The access of the last start or change, for the next start. */
const ACCESS_KEY = 'aitoolbelt.remoteControl.access';
const ON_CONTEXT = 'aitoolbelt.remoteControlOn';

const DEFAULT_PORT = 21_071;
const PORT_TRIES = 50;
const LOCK_PAUSE_MS = 50;

/** What the manager needs from outside. Tests use their own parts. */
export interface RemoteParts {
  now: () => number;
  checkMs: number;
  addresses: () => NetworkAddress[];
  /** Folder with the page for the browser. */
  pageFolder: string;
  /** Asks VS Code for an internet address of the port. undefined: there is none. */
  forwardPort: (port: number) => Promise<string | undefined>;
}

/** This window while the remote control is on. */
interface Joined {
  port: number;
  token: string;
  writtenAt: number;
  terminals: TerminalRegistry;
  close(): Promise<void>;
}

/** The public server, only in the host window. */
interface Hosting {
  listener: Listener;
  api: ReturnType<typeof createHostApi>;
  certificate: Certificate | undefined;
  /** The network address that the listener has got. */
  address: string | undefined;
  /** The windows and the switch for input that the phones know. undefined: no look yet. */
  told?: string;
  /** The user knows already that this address does not work. */
  reportedAddress?: string | undefined;
}

interface Forwarding {
  hosting: Hosting;
  result: Promise<string | undefined>;
}

interface SavedAccess {
  access: Access;
  address?: string | undefined;
}

/** For all calls while it is off. */
const noTerminal = (): Result<never> => ({ ok: false, error: 'gone' });

function setting<T>(name: string, fallback: T): T {
  return vscode.workspace.getConfiguration(SETTINGS).get<T>(name, fallback);
}

const isHttpsOn = (): boolean => setting('https', true);

function parseCertificate(text: string | undefined): Certificate | undefined {
  try {
    const { key, cert } = JSON.parse(text ?? '') as Partial<Certificate>;
    return typeof key === 'string' && typeof cert === 'string' ? { key, cert } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The remote control of this window. While it is on, each window serves its tabs to the others, and one
 * window is the host: it has the public port. When the host goes away, another window takes over.
 *
 * All changes of the state run one after the other in `queue`. Changes of the shared state also need
 * the lock of the store, because other windows do the same.
 */
export class RemoteManager implements vscode.Disposable {
  /** New for each window: a leftover state file must not count as our own. */
  private readonly id = randomUUID();
  private readonly parts: RemoteParts;
  private readonly store: RemoteStore;
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly statusItem: vscode.StatusBarItem;
  private readonly disposables: { dispose(): unknown }[];
  private readonly actions: WindowActions;
  private readonly timer: NodeJS.Timeout;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private focusedAt: number;
  private joined: Joined | undefined;
  private hosting: Hosting | undefined;
  /** A second question to VS Code would show a second GitHub login. */
  private forwarding: Forwarding | undefined;
  /** The host in another window. */
  private otherHost: HostMessages | undefined;
  /** The state of the last look. */
  private state: RemoteState | undefined;
  private portTakenSince: number | undefined;
  /** The certificate in the SecretStorage can be newer than the one in use. */
  private isCertificateOld = false;
  /** The chosen network address went away, and "used" is there instead. */
  private replaced: { address: string; used: string | undefined } | undefined;
  /** The network address is missing, but maybe only for a moment. */
  private addressBreak: AddressBreak | undefined;
  private isProblemShown = false;
  private isLookWaiting = false;

  /** Something can be different: ask for the status again. */
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly progress: ProgressStore,
    parts: Partial<RemoteParts> = {},
  ) {
    this.parts = {
      now: Date.now,
      checkMs: HOST_CHECK_MS,
      addresses: () => networkAddresses(os.networkInterfaces()),
      pageFolder: vscode.Uri.joinPath(context.extensionUri, 'dist', 'remote').fsPath,
      forwardPort,
      ...parts,
    };
    this.store = new RemoteStore(
      path.join(context.globalStorageUri.fsPath, 'remote'),
      this.parts.now,
    );
    this.focusedAt = vscode.window.state.focused ? this.parts.now() : 0;
    this.actions = {
      // "async": an error must reject and not be thrown.
      // eslint-disable-next-line @typescript-eslint/require-await
      view: async () => ({
        ...windowView(this.id, this.focusedAt),
        terminals: this.joined?.terminals.views() ?? [],
      }),
      text: tabText,
      close: closeTab,
      folder: listFolder,
      find: findFiles,
      open: openRemoteFile,
      image: readPicture,
      openLink,
      screen: async (id, since) => (await this.joined?.terminals.screen(id, since)) ?? noTerminal(),
      sendText: async (id, text, images) =>
        (await this.joined?.terminals.text(id, text, images)) ?? noTerminal(),
      sendKey: async (id, key) => (await this.joined?.terminals.key(id, key)) ?? noTerminal(),
      closeTerminal: async (id) => (await this.joined?.terminals.close(id)) ?? noTerminal(),
    };
    this.statusItem = vscode.window.createStatusBarItem(
      'aitoolbelt.remoteControl',
      vscode.StatusBarAlignment.Left,
    );
    this.statusItem.name = vscode.l10n.t('Remote Control');
    this.statusItem.text = `$(broadcast) ${vscode.l10n.t('Remote')}`;
    this.statusItem.tooltip = vscode.l10n.t(
      'The remote control is on: this window can be seen on other devices.',
    );
    this.statusItem.command = OPEN_REMOTE_CONTROL_COMMAND_ID;
    this.disposables = [
      this.statusItem,
      this.changed,
      this.store.watch(() => {
        this.look();
      }),
      vscode.window.onDidChangeWindowState(({ focused }) => {
        if (focused) {
          this.focusedAt = this.parts.now();
          this.run(() => this.writeWindow()).catch(() => undefined);
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(SETTINGS)) {
          this.look();
        }
      }),
      context.secrets.onDidChange(({ key }) => {
        if (key === CERTIFICATE_KEY) {
          this.isCertificateOld = true;
        }
        if (key === CERTIFICATE_KEY || key === PASSWORD_KEY) {
          this.look();
        }
      }),
      // Each window has its own store of the same files, so only the host sends this.
      progress.onDidChange(() => {
        this.hosting?.api.send({ kind: 'progress' });
      }),
    ];
    // Not every system can watch files, or it tells a change late. A host that crashes changes no file.
    this.timer = setInterval(() => {
      this.look();
    }, this.parts.checkMs);
    this.run(() => this.autoStart()).catch((error: unknown) => {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('AI ToolBelt: The remote control cannot start: {0}', errorText(error)),
      );
    });
  }

  async status(): Promise<RemoteStatus> {
    const [state, windows, password, sessions, certificate, isInputAllowed] = await Promise.all([
      this.joined && this.store.readState(),
      this.store.windows(),
      this.context.secrets.get(PASSWORD_KEY),
      this.store.sessions(),
      isHttpsOn() ? this.context.secrets.get(CERTIFICATE_KEY).then(parseCertificate) : undefined,
      this.store.isInputAllowed(),
    ]);
    const now = this.parts.now();
    return {
      isOn: state !== undefined,
      isHost: state !== undefined && this.isHostOf(state),
      ...(state && { state }),
      windowCount: state ? windows.length : 0,
      hasPassword: password !== undefined,
      devices: sessions
        .filter(({ usedAt }) => now - usedAt <= SESSION_MS)
        .sort((a, b) => b.usedAt - a.usedAt)
        .map(({ hash, device, usedAt }) => ({ hash, device, usedAt })),
      ...(certificate && {
        certificate: {
          validUntil: validUntil(certificate.cert).getTime(),
          fingerprint: fingerprint(certificate.cert),
        },
      }),
      userName: os.userInfo().username,
      isInputAllowed,
    };
  }

  /** Asks what is missing with native UI. false: the user cancelled. */
  async start(): Promise<boolean> {
    await this.run(() => this.sync());
    if (this.joined) {
      return true;
    }
    // All questions come first: nothing is saved and nothing waits while the user thinks.
    const saved = this.savedAccess();
    const access = saved?.access ?? (await askAccess());
    if (access === undefined) {
      return false;
    }
    if ((await this.context.secrets.get(PASSWORD_KEY)) === undefined) {
      const password = await askNewPassword();
      if (password === undefined) {
        return false;
      }
      await this.context.secrets.store(PASSWORD_KEY, await hashPassword(password));
    }
    const wanted = saved ?? { access };
    await this.saveAccess(wanted);
    await this.run(() => this.startNow(wanted));
    return true;
  }

  /** For all windows. */
  async stop(): Promise<void> {
    await this.run(async () => {
      await this.locked(async () => {
        await this.store.writeState(undefined);
        await this.store.writeStopped();
      });
      await this.sync();
    });
  }

  /** Without an address, the best one is used. */
  async setAccess(access: Access, address?: string): Promise<void> {
    const wanted = access === 'network' ? { access, address } : { access };
    await this.saveAccess(wanted);
    await this.run(async () => {
      this.replaced = undefined;
      await this.changeState((state) => ({
        ...state,
        access,
        address: this.chooseAddress(wanted),
      }));
      await this.sync();
    });
  }

  /** Signs out all devices, and their QR codes do not work any more. false: the user cancelled. */
  async changePassword(): Promise<boolean> {
    const password = await askNewPassword();
    if (password === undefined) {
      return false;
    }
    const hash = await hashPassword(password);
    // The password comes last: when a step before it fails, nobody believes that the devices are out.
    await this.store.removeCodes();
    await this.store.changeSessions(() => []);
    await this.context.secrets.store(PASSWORD_KEY, hash);
    try {
      // Until now, the old password was still good for a sign-in.
      await this.store.changeSessions(() => []);
    } catch {
      throw new Error(
        vscode.l10n.t(
          'The new password is saved, but a device that signed in just now can still be signed in. Check the list of devices.',
        ),
      );
    }
    return true;
  }

  async newCertificate(): Promise<void> {
    // The host hears of it from the SecretStorage, also when it is another window.
    await this.run(() => this.createCertificate(this.state?.address));
  }

  /** For the terminals of all windows. Ask the user before you allow it. */
  async setInputAllowed(isAllowed: boolean): Promise<void> {
    await this.store.writeInputAllowed(isAllowed);
    // The other windows see the file. This one does not wait for that.
    this.look();
  }

  async signOut(hash: string): Promise<void> {
    await this.store.changeSessions((all) => all.filter((session) => session.hash !== hash));
  }

  /** For one sign-in with the QR code. */
  async newCode(): Promise<string> {
    if (!this.joined) {
      throw new Error(vscode.l10n.t('The remote control is off.'));
    }
    const code = newSecret(16);
    await this.store.addCode(hashSecret(code), this.parts.now() + CODE_MS);
    return code;
  }

  /** Nobody can sign in with it any more. */
  async endCode(code: string): Promise<void> {
    await this.store.removeCode(hashSecret(code));
  }

  /** False: it was used, is too old, or a new password removed it. */
  async isCodeOpen(code: string): Promise<boolean> {
    return this.store.hasCode(hashSecret(code));
  }

  /** The addresses that the user can choose from. */
  networks(): NetworkAddress[] {
    return this.parts.addresses();
  }

  /** The internet address. The forward belongs to the host window, so that one asks VS Code. */
  async forward(): Promise<string | undefined> {
    if (!this.hosting && !this.otherHost) {
      // This window is new, or the host just changed: look for the host first.
      await this.run(() => this.sync());
    }
    return this.hosting ? this.forwardHere() : this.otherHost?.forward();
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
    this.disposables.forEach((disposable) => {
      disposable.dispose();
    });
    // VS Code does not wait for async work here. Without the file, another window takes over at once.
    this.closeHost().catch(() => undefined);
    this.joined?.close().catch(() => undefined);
    this.joined = undefined;
    this.store.removeWindowSync(this.id);
  }

  private run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** A method, so TypeScript does not keep a narrowed value of `disposed` across `await`. */
  private isDisposed(): boolean {
    return this.disposed;
  }

  private look(): void {
    if (this.isLookWaiting) {
      return; // A host that hangs makes each look slow, so they would pile up.
    }
    this.isLookWaiting = true;
    this.run(async () => {
      this.isLookWaiting = false;
      try {
        await this.sync();
      } finally {
        this.fireChange();
      }
      // For example a busy file. The next look comes soon.
    }).catch(() => undefined);
  }

  private fireChange(): void {
    if (!this.disposed) {
      this.changed.fire();
    }
  }

  private isHostOf(state: RemoteState): boolean {
    return this.hosting !== undefined && state.hostId === this.id;
  }

  private savedAccess(): SavedAccess | undefined {
    return this.context.globalState.get<SavedAccess>(ACCESS_KEY);
  }

  private async saveAccess(access: SavedAccess): Promise<void> {
    await this.context.globalState.update(ACCESS_KEY, access);
  }

  /** Waits for the lock: other windows have it only for a moment. */
  private async locked<T>(work: () => Promise<T>): Promise<T> {
    // The lock of a window that crashed ends in this time too. The real clock: the wait must end.
    const end = Date.now() + LOCK_MAX_AGE_MS + 1_000;
    for (;;) {
      const done = await this.store.withLock(async () => ({ result: await work() }));
      if (done) {
        return done.result;
      }
      if (Date.now() >= end) {
        throw new Error(
          vscode.l10n.t('Another window changes the remote control right now. Try again.'),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_PAUSE_MS));
    }
  }

  /** Never turns it on again after another window stopped it. undefined: no change. */
  private async changeState(
    change: (state: RemoteState) => RemoteState | undefined,
  ): Promise<void> {
    await this.locked(async () => {
      const state = await this.store.readState();
      const next = state && change(state);
      if (next) {
        await this.store.writeState(next);
      }
    });
  }

  /** Only with the first window: the next ones must not undo a stop by the user. */
  private async autoStart(): Promise<void> {
    const stoppedAt = await this.store.stoppedAt();
    if (stoppedAt !== undefined && !this.isFreshStop(stoppedAt)) {
      // An old stop: VS Code was closed completely since then. This window must not renew it.
      await this.store.removeStopped();
    }
    await this.sync();
    if (
      !this.joined &&
      setting<boolean>('autoStart', false) &&
      (await this.context.secrets.get(PASSWORD_KEY)) !== undefined
    ) {
      await this.startNow(this.savedAccess() ?? { access: 'computer' }, true);
    }
  }

  /** The user stopped it, and since then a window was always open. */
  private async isStopped(): Promise<boolean> {
    const stoppedAt = await this.store.stoppedAt();
    return stoppedAt !== undefined && this.isFreshStop(stoppedAt);
  }

  private isFreshStop(stoppedAt: number): boolean {
    return this.parts.now() - stoppedAt <= MAX_AGE_MS;
  }

  private async startNow(wanted: SavedAccess, isAuto = false): Promise<void> {
    await this.locked(async () => {
      if (this.isDisposed() || (await this.store.isOn(this.id))) {
        return; // Another window was faster.
      }
      // Inside the lock: the user can stop it while this window opens.
      if (isAuto && (await this.isStopped())) {
        return;
      }
      // Else a window could join the old state as soon as our own file is there.
      await this.store.writeState(undefined);
      await this.store.removeStopped();
      const state = {
        version: 1,
        port: setting('port', DEFAULT_PORT),
        access: wanted.access,
        address: this.chooseAddress(wanted),
        startedAt: this.parts.now(),
      } as const;
      try {
        await this.becomeHost(state, PORT_TRIES);
      } catch (error) {
        await this.leave();
        throw error;
      }
    });
    await this.sync();
  }

  /** Takes the public port and tells it to the other windows. Needs the lock of the store. */
  private async becomeHost(state: RemoteState, tries: number): Promise<RemoteState> {
    this.hosting = await this.openHost(state, tries);
    try {
      await this.join();
      const next = { ...state, port: this.hosting.listener.port, hostId: this.id };
      await this.store.writeState(next);
      this.state = next;
      return next;
    } catch (error) {
      await this.closeHost();
      throw error;
    }
  }

  private async openHost({ port, address }: RemoteState, tries: number): Promise<Hosting> {
    const certificate = isHttpsOn() ? await this.loadCertificate(address) : undefined;
    const { username } = os.userInfo();
    let api: Hosting['api'];
    try {
      api = this.createApi(username);
    } catch {
      throw new Error(
        vscode.l10n.t('The page of the remote control is missing. Install AI ToolBelt again.'),
      );
    }
    try {
      const listener = await listenPublic({
        port,
        tries,
        handler: api.handler,
        ...(address !== undefined && { address }),
        ...(certificate && { certificate }),
      });
      const hosting = { listener, api, certificate, address };
      if (this.isDisposed()) {
        await listener.close();
        throw new Error('The window is closed.');
      }
      return hosting;
    } catch (error) {
      api.close();
      throw error;
    }
  }

  private createApi(userName: string): Hosting['api'] {
    return createHostApi({
      store: this.store,
      userName,
      passwordHash: async () => this.context.secrets.get(PASSWORD_KEY),
      known: () => this.knownHosts(),
      windows: async () => {
        const others = (await this.store.windows()).filter(({ id }) => id !== this.id);
        return new Map<string, WindowActions>([
          [this.id, this.actions],
          ...others.map((entry) => [entry.id, connectWindow(entry)] as const),
        ]);
      },
      progress: () => remoteCards(this.progress.all(), this.parts.now()),
      strings: () => Object.fromEntries(REMOTE_STRINGS.map((text) => [text, vscode.l10n.t(text)])),
      language: vscode.env.language,
      pageFolder: this.parts.pageFolder,
      now: this.parts.now,
    });
  }

  private knownHosts(): KnownHosts {
    const { address, tunnel } = this.state ?? {};
    return {
      computerName: os.hostname(),
      ...(address !== undefined && { address }),
      ...(tunnel !== undefined && { tunnel }),
    };
  }

  /** Closes the public server at once, so the port is free for another window. */
  private async closeHost(): Promise<void> {
    const { hosting } = this;
    this.hosting = undefined;
    hosting?.api.close();
    await hosting?.listener.close();
  }

  /** Brings this window to the shared state. */
  private async sync(): Promise<void> {
    // A window that is not part of it asks before it writes its own file.
    if (this.isDisposed()) {
      return;
    }
    if (!this.joined && !(await this.store.isOn(this.id))) {
      await this.renewStopped();
      return;
    }
    const state = await this.store.readState();
    if (!state) {
      await this.leave();
      return;
    }
    await this.join();
    // Before the look at the others: after a sleep, all files are too old.
    if (Math.abs(this.parts.now() - (this.joined?.writtenAt ?? 0)) >= HEARTBEAT_MS) {
      await this.writeWindow();
    }
    this.state = state;
    if (state.hostId !== this.id) {
      // Another window took over, because this one did not answer for a while.
      await this.closeHost();
    }
    if (this.hosting) {
      await this.tellWindows(this.hosting);
      await this.updateHost(this.hosting, state);
    } else {
      await this.checkHost(state);
    }
  }

  /**
   * A window that opens, closes or crashes changes no tab, so the phones must hear of it here. Heartbeats
   * change the same files, but not the ids. The switch for input is only a file too.
   */
  private async tellWindows(hosting: Hosting): Promise<void> {
    const ids = (await this.store.windows()).map(({ id }) => id);
    const told = JSON.stringify([ids.sort(), await this.store.isInputAllowed()]);
    if (told !== hosting.told) {
      hosting.told = told;
      hosting.api.send({ kind: 'tabs' });
    }
  }

  /** While a window is open, a stop by the user stays fresh. */
  private async renewStopped(): Promise<void> {
    const isOld = async (): Promise<boolean> => {
      const stoppedAt = await this.store.stoppedAt();
      return stoppedAt !== undefined && Math.abs(this.parts.now() - stoppedAt) >= HEARTBEAT_MS;
    };
    if (await isOld()) {
      // With the lock and a second look: a start in another window can remove it right now.
      await this.store.withLock(async () => {
        if (await isOld()) {
          await this.store.writeStopped();
        }
      });
    }
  }

  /** Shows this window to the others. */
  private async join(): Promise<void> {
    if (this.joined || this.isDisposed()) {
      return;
    }
    const token = newSecret(32);
    const server = await serveWindow(this.actions, token, {
      event: (event) => {
        this.hosting?.api.send(event);
      },
      forward: () => this.forwardHere(),
    });
    const tabs = watchTabs((event) => {
      this.sendEvent(event.kind === 'text' ? { ...event, windowId: this.id } : event);
    });
    const terminals = new TerminalRegistry({
      context: this.context,
      isInputAllowed: () => this.store.isInputAllowed(),
      changed: (event) => {
        this.sendEvent(event.kind === 'screen' ? { ...event, windowId: this.id } : event);
      },
    });
    this.joined = {
      port: server.port,
      token,
      writtenAt: 0,
      terminals,
      close: async () => {
        tabs.dispose();
        terminals.dispose();
        await server.close();
      },
    };
    if (this.isDisposed()) {
      // The dispose came too early to close this.
      await this.joined.close();
      this.joined = undefined;
      return;
    }
    this.statusItem.show();
    void vscode.commands.executeCommand('setContext', ON_CONTEXT, true);
    await this.writeWindow();
  }

  private async leave(): Promise<void> {
    const { joined } = this;
    this.joined = undefined;
    this.otherHost = undefined;
    this.state = undefined;
    this.portTakenSince = undefined;
    this.replaced = undefined;
    this.addressBreak = undefined;
    this.store.removeWindowSync(this.id);
    if (joined) {
      this.statusItem.hide();
      void vscode.commands.executeCommand('setContext', ON_CONTEXT, false);
    }
    await Promise.all([this.closeHost(), joined?.close()]);
    this.fireChange();
  }

  private async writeWindow(): Promise<void> {
    const { joined, focusedAt, id } = this;
    if (!joined) {
      return;
    }
    const updatedAt = this.parts.now();
    await this.store.writeWindow({
      id,
      port: joined.port,
      token: joined.token,
      updatedAt,
      focusedAt,
    });
    joined.writtenAt = updatedAt;
    if (this.isDisposed()) {
      this.store.removeWindowSync(id);
    }
  }

  private sendEvent(event: RemoteEvent): void {
    if (this.hosting) {
      this.hosting.api.send(event);
    } else {
      this.otherHost?.event(event);
    }
  }

  private async checkHost(state: RemoteState): Promise<void> {
    const entry = (await this.store.windows()).find(({ id }) => id === state.hostId);
    const host = entry && entry.id !== this.id ? connectWindow(entry) : undefined;
    // An empty search is the smallest call: it finds nothing and needs no work.
    const hostAnswers =
      host !== undefined &&
      (await host.find('').then(
        () => true,
        () => false,
      ));
    this.otherHost = hostAnswers ? host : undefined;
    if (hostAnswers) {
      this.portTakenSince = undefined;
    }
    const step = nextHostStep({
      isHost: false,
      hostAnswers,
      now: this.parts.now(),
      ...(this.portTakenSince !== undefined && { portTakenSince: this.portTakenSince }),
    });
    if (step !== 'nothing' && !this.isDisposed()) {
      await this.takeOver(state, step === 'try-same-port' ? 1 : PORT_TRIES);
    }
  }

  private async takeOver(old: RemoteState, tries: number): Promise<void> {
    let next: RemoteState | undefined;
    try {
      // Without waiting: when another window has the lock, it is probably the next host.
      next = await this.store.withLock(async () => {
        const state = await this.store.readState();
        if (!state || state.hostId !== old.hostId) {
          return undefined;
        }
        // The tunnel of the old host is gone with its window.
        const { tunnel, forward, ...rest } = state;
        const isForwarded = tunnel !== undefined || forward === 'waiting';
        return this.becomeHost(isForwarded ? { ...rest, forward: 'waiting' } : rest, tries);
      });
    } catch (error) {
      if (error instanceof RemoteProblem && error.code === 'ports-taken' && tries === 1) {
        this.portTakenSince ??= this.parts.now();
      } else if (!this.isProblemShown && !this.isDisposed()) {
        this.isProblemShown = true;
        void vscode.window.showErrorMessage(
          vscode.l10n.t('AI ToolBelt: The remote control cannot go on: {0}', errorText(error)),
        );
      }
      return;
    }
    if (!next) {
      return;
    }
    this.isProblemShown = false;
    this.portTakenSince = undefined;
    this.otherHost = undefined;
    if (next.port !== old.port) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          'Another program uses the port {0}. The remote control has a new address: {1}',
          String(old.port),
          localUrl(next, isHttpsOn()),
        ),
      );
    }
    if (next.forward === 'waiting') {
      this.forwardAgain(old.tunnel !== undefined).catch(() => undefined);
    }
    this.fireChange();
  }

  /** After a takeover. */
  private async forwardAgain(hadAddress: boolean): Promise<void> {
    const button = vscode.l10n.t('Forward Port');
    let answer: string | undefined = button;
    while (answer === button && this.hosting) {
      const tunnel = await this.forwardHere().catch(() => undefined);
      if (tunnel !== undefined || !hadAddress) {
        return; // Without an old address, nothing stopped working. The page shows what to do.
      }
      answer = await vscode.window.showWarningMessage(
        vscode.l10n.t(
          'The remote control moved to another window, and its internet address does not work any more.',
        ),
        button,
      );
    }
  }

  /** All windows that ask at the same time get the same answer. */
  private async forwardHere(): Promise<string | undefined> {
    const { hosting } = this;
    if (!hosting) {
      return undefined;
    }
    if (this.forwarding?.hosting !== hosting) {
      const forwarding: Forwarding = {
        hosting,
        result: this.askForTunnel(hosting).finally(() => {
          if (this.forwarding === forwarding) {
            this.forwarding = undefined;
          }
        }),
      };
      this.forwarding = forwarding;
    }
    return this.forwarding.result;
  }

  /** Not in the queue: VS Code can ask the user to sign in first. */
  private async askForTunnel(hosting: Hosting): Promise<string | undefined> {
    const { port } = hosting.listener;
    const save = (change: Pick<RemoteState, 'tunnel' | 'forward'>): Promise<void> =>
      this.run(async () => {
        await this.changeState((state) =>
          // Not after a stop and a new start: that is another run with the same id and port.
          this.hosting === hosting && state.hostId === this.id
            ? { ...state, ...change }
            : undefined,
        );
        // The next look repairs an error here. It must not stop the question to VS Code.
        await this.sync().catch(() => undefined);
      });
    // Also after an error: a takeover has written "waiting" already, and the end of this removes it.
    await save({ forward: 'waiting' }).catch(() => undefined);
    // An error counts as "no address", so the pages stop waiting.
    const tunnel = await this.parts.forwardPort(port).catch(() => undefined);
    await save({ tunnel, forward: tunnel === undefined ? 'failed' : undefined });
    return tunnel;
  }

  /**
   * The network address for this access. When the chosen one goes away, the best other one is used until
   * it is back. Without this memory, a short break of the Wi-Fi would leave the address of Docker.
   */
  private chooseAddress({ access, address }: SavedAccess): string | undefined {
    if (access === 'computer') {
      return undefined;
    }
    const all = this.parts.addresses().map((item) => item.address);
    const { replaced } = this;
    const wanted = replaced && replaced.used === address ? replaced.address : address;
    if (wanted === undefined || all.includes(wanted)) {
      this.replaced = undefined;
      return wanted ?? all[0];
    }
    this.replaced = { address: wanted, used: all[0] };
    return all[0];
  }

  /**
   * A new address needs a new certificate, and then each phone shows its warning again. So a short break,
   * for example after a sleep, changes nothing.
   */
  private isShortBreak({ access, address }: RemoteState): boolean {
    const all = this.parts.addresses().map((item) => item.address);
    const isBack = this.replaced?.used === address && all.includes(this.replaced?.address ?? '');
    if (access === 'computer' || address === undefined || all.includes(address) || isBack) {
      this.addressBreak = undefined;
      return false;
    }
    this.addressBreak = nextBreak(this.addressBreak, address, this.parts.now());
    return !isLongBreak(this.addressBreak);
  }

  /** Follows changes of the access, the network, the certificate and the setting for HTTPS. */
  private async updateHost(hosting: Hosting, state: RemoteState): Promise<void> {
    const address = this.isShortBreak(state) ? state.address : this.chooseAddress(state);
    if (address !== state.address) {
      await this.changeState((current) =>
        current.hostId === this.id && current.address === state.address
          ? { ...current, address }
          : undefined,
      );
      this.state = { ...state, address };
      this.fireChange();
    }
    // First the certificate: it must have the new address.
    await this.updateCertificate(hosting, address);
    if (address !== hosting.address || hosting.listener.addressError) {
      hosting.address = address;
      // The error is in "addressError". The next look tries again.
      await hosting.listener.setAddress(address).catch(() => undefined);
      this.reportAddress(hosting);
    }
  }

  private async updateCertificate(hosting: Hosting, address: string | undefined): Promise<void> {
    const { certificate, listener } = hosting;
    if (!isHttpsOn()) {
      if (certificate) {
        listener.setCertificate(undefined);
        hosting.certificate = undefined;
      }
      return;
    }
    if (certificate && !this.isCertificateOld && this.isUsable(certificate, address)) {
      return;
    }
    const next = await this.loadCertificate(address);
    if (next.cert !== certificate?.cert) {
      listener.setCertificate(next);
      hosting.certificate = next;
    }
  }

  private isUsable({ cert }: Certificate, address: string | undefined): boolean {
    return !needsNewCertificate(cert, address, new Date(this.parts.now()));
  }

  private async loadCertificate(address: string | undefined): Promise<Certificate> {
    // Before the read: a change during it needs one more look.
    this.isCertificateOld = false;
    const saved = parseCertificate(await this.context.secrets.get(CERTIFICATE_KEY));
    return saved && this.isUsable(saved, address) ? saved : this.createCertificate(address);
  }

  private async createCertificate(address: string | undefined): Promise<Certificate> {
    const certificate = await makeCertificate(
      address === undefined ? {} : { address },
      new Date(this.parts.now()),
    );
    await this.context.secrets.store(CERTIFICATE_KEY, JSON.stringify(certificate));
    return certificate;
  }

  private reportAddress(hosting: Hosting): void {
    const { address, listener, reportedAddress } = hosting;
    if (!listener.addressError) {
      hosting.reportedAddress = undefined;
    } else if (address !== reportedAddress) {
      hosting.reportedAddress = address;
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          'The remote control works only on this computer now. The network address {0} cannot be used: {1}',
          address ?? '',
          errorText(listener.addressError),
        ),
      );
    }
  }
}
