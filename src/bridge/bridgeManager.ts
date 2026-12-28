// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomBytes, randomUUID } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import * as os from 'node:os';

import * as vscode from 'vscode';

import { endpointsTool } from '../api/agentEndpoints';
import { getAppDocumentationTool, getAppReviewTool, submitAppTool } from '../apps/agentTools';
import type { BoardService } from '../boards/boardService';
import { boardTool } from '../boards/boardTools';
import {
  GET_BOARD_CARDS_TOOL,
  GET_BOARD_TOOL,
  LIST_BOARDS_TOOL,
  UPDATE_BOARD_TOOL,
} from '../boards/tools';
import { ensureHandoversFolder } from '../handovers/handoverFiles';
import { ensureMockupsFolder, showMockupsTool } from '../mockups/showMockups';
import { progressTool } from '../progress/progressTools';
import type { ProgressStore } from '../progress/store';
import {
  CLOSE_PROGRESS_TOOL,
  GET_PROGRESS_TOOL,
  OPEN_PROGRESS_TOOL,
  UPDATE_PROGRESS_TOOL,
} from '../progress/tools';
import { runCommand } from '../utils/exec';
import { limitedRead, MAX_SAME_DOCUMENTATION } from '../workflows/agent/limitedRead';
import {
  parseDocumentationArgs,
  parseEndpointsArgs,
  parseGetRunArgs,
  parseWorkflowsArgs,
} from '../workflows/agent/toolArgs';
import {
  GET_API_ENDPOINTS_TOOL,
  GET_WORKFLOW_DOCUMENTATION_TOOL,
  GET_WORKFLOW_RUN_TOOL,
  GET_WORKFLOWS_TOOL,
  RUN_WORKFLOW_TOOL,
  SUBMIT_WORKFLOW_TOOL,
} from '../workflows/agent/tools';
import {
  documentationTool,
  runWorkflowTool,
  submitWorkflowTool,
  workflowRunTool,
  workflowsTool,
} from '../workflows/agent/workflowTools';
import type { WorkflowParts } from '../workflows/workflowParts';
import { chooseBindAddresses } from './bindAddress';
import { ToolCallLimits } from './callLimits';
import { createBridgeHandler, listen, tokensEqual } from './httpApi';
import { openFileTool } from './openFile';
import {
  BRIDGE_FOLDER,
  BRIDGE_PROTOCOL,
  HEARTBEAT_MS,
  REGISTRATION_PREFIX,
  SCRIPT_FILE,
  type CallResponse,
  type Registration,
} from './protocol';
import { getLanguagesTool, openEditorTool, submitToClipboardTool } from './textToolCalls';
import { GET_LANGUAGES_TOOL, OPEN_EDITOR_TOOL, SUBMIT_TO_CLIPBOARD_TOOL } from './textTools';
import {
  BRIDGE_TOOLS,
  GET_APP_DOCUMENTATION_TOOL,
  GET_APP_REVIEW_TOOL,
  OPEN_FILE_TOOL,
  SHOW_DESIGN_MOCKUPS_TOOL,
  SUBMIT_APP_TOOL,
  toolsHash,
} from './tools';

export const BRIDGE_SETTING = 'bridge.enabled';

export function isBridgeEnabled(): boolean {
  return vscode.workspace.getConfiguration('aitoolbelt').get<boolean>(BRIDGE_SETTING, true);
}

/** Tries again to start the server this often, for example when Docker was not running. */
const RETRY_MS = 120_000;
/** Registrations of windows that crashed stay behind: remove them after a day. */
const OLD_REGISTRATION_MS = 24 * 60 * 60 * 1000;

interface Running {
  port: number;
  close: () => Promise<void>;
  /** token -> environment folder */
  tokens: Map<string, vscode.Uri>;
}

/**
 * The bridge server of this window: one HTTP server for all coding environments of the window,
 * one token and one registration file per environment.
 *
 * All changes of the state run one after the other in `queue`.
 */
export class BridgeManager implements vscode.Disposable {
  private readonly windowId = randomUUID();
  private folders: vscode.Uri[] = [];
  private running: Running | undefined;
  private focusedAt = vscode.window.state.focused ? Date.now() : 0;
  private heartbeat: NodeJS.Timeout | undefined;
  private retry: NodeJS.Timeout | undefined;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;
  private noteShown = false;
  /**
   * Keeps the counts of an environment that goes away: a container can rename ".aitools" and back.
   */
  private readonly boardLimits = new ToolCallLimits();
  /** For the tools of APIs and workflows. */
  private readonly workflowLimits = new ToolCallLimits();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly progress: ProgressStore,
    private readonly boards: BoardService,
    private readonly workflows: WorkflowParts,
  ) {
    this.disposables.push(
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused) {
          this.focusedAt = Date.now();
          void this.enqueue(() => this.writeRegistrations());
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`aitoolbelt.${BRIDGE_SETTING}`)) {
          this.update(this.folders);
        }
      }),
    );
  }

  /** Called when the coding environments of the window change. */
  update(folders: readonly vscode.Uri[]): void {
    this.folders = [...folders];
    void this.enqueue(() => this.apply());
  }

  /** Starts the server if it should run but does not (for example after Docker was started). */
  ensureStarted(): Promise<void> {
    return this.enqueue(() => this.apply());
  }

  /** Copies the current bridge script into the environment (used by the agent setup). */
  async writeScript(folder: vscode.Uri): Promise<void> {
    const dir = await this.bridgeDir(folder);
    await writeIfChanged(vscode.Uri.joinPath(dir, '.gitignore'), '# Created by AI ToolBelt\n*\n');
    const script = await vscode.workspace.fs.readFile(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'bridge.js'),
    );
    await writeIfChanged(vscode.Uri.joinPath(dir, SCRIPT_FILE), new TextDecoder().decode(script));
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.retry);
    this.disposables.forEach((d) => {
      d.dispose();
    });
    const running = this.running;
    this.running = undefined;
    if (running) {
      // VS Code does not wait for async work on dispose: remove the files now, so mcp.js does
      // not try this window any more.
      for (const folder of running.tokens.values()) {
        try {
          unlinkSync(this.registrationUri(folder).fsPath);
        } catch {
          // Already gone.
        }
      }
      void running.close();
    }
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.queue.then(work).catch(() => undefined);
    this.queue = next;
    return next;
  }

  private async apply(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const wanted = isBridgeEnabled() && this.folders.length > 0;
    if (!wanted) {
      await this.stop();
      return;
    }
    if (!this.running) {
      await this.start();
    }
    if (!this.running || this.isDisposed()) {
      return;
    }
    // Tokens for new environments; registrations of removed environments go away.
    const tokens = this.running.tokens;
    for (const [token, folder] of [...tokens]) {
      if (!this.folders.some((f) => f.toString() === folder.toString())) {
        tokens.delete(token);
        await this.deleteRegistration(folder);
      }
    }
    for (const folder of this.folders) {
      if (![...tokens.values()].some((f) => f.toString() === folder.toString())) {
        tokens.set(randomBytes(32).toString('hex'), folder);
        await this.writeScript(folder).catch(() => undefined);
        // The bridge also works without these folders: they are created later.
        await ensureMockupsFolder(folder).catch(() => undefined);
        await ensureHandoversFolder(folder).catch(() => undefined);
        await this.removeOldRegistrations(folder);
      }
    }
    await this.writeRegistrations();
  }

  private async start(): Promise<void> {
    const addresses = await findBindAddresses();
    if (this.disposed) {
      return;
    }
    if (!addresses) {
      this.scheduleRetry();
      if (await dockerIsRunning()) {
        this.showNoteOnce(
          vscode.l10n.t(
            'AI ToolBelt: The VS Code bridge cannot start: no safe network address for the container was found. See the wiki page "VS Code Bridge".',
          ),
        );
      }
      return;
    }
    const tokens = new Map<string, vscode.Uri>();
    let server: Awaited<ReturnType<typeof listen>>;
    try {
      server = await listen(
        createBridgeHandler({
          resolveToken: (token) => {
            for (const [known, folder] of tokens) {
              if (tokensEqual(known, token)) {
                return folder.toString();
              }
            }
            return undefined;
          },
          tools: BRIDGE_TOOLS,
          callTool: (environment, name, args, client) =>
            this.callTool(environment, name, args, client),
        }),
        addresses,
      );
    } catch (error) {
      this.scheduleRetry();
      this.showNoteOnce(
        vscode.l10n.t(
          'AI ToolBelt: The VS Code bridge cannot start: {0}. It tries again later.',
          error instanceof Error ? error.message : String(error),
        ),
      );
      return;
    }
    if (this.isDisposed()) {
      await server.close();
      return;
    }
    this.running = { port: server.port, close: server.close, tokens };
    clearTimeout(this.retry);
    this.heartbeat = setInterval(() => {
      void this.enqueue(() => this.writeRegistrations());
    }, HEARTBEAT_MS);
  }

  /** A method, so TypeScript does not keep a narrowed value of `disposed` across `await`. */
  private isDisposed(): boolean {
    return this.disposed;
  }

  private showNoteOnce(text: string): void {
    if (!this.noteShown) {
      this.noteShown = true;
      void vscode.window.showWarningMessage(text);
    }
  }

  private scheduleRetry(): void {
    if (this.disposed) {
      return;
    }
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.ensureStarted(), RETRY_MS);
  }

  private async stop(): Promise<void> {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    clearTimeout(this.retry);
    const running = this.running;
    this.running = undefined;
    if (!running) {
      return;
    }
    await Promise.all([...running.tokens.values()].map((f) => this.deleteRegistration(f)));
    await running.close();
  }

  private async callTool(
    environment: string,
    name: string,
    args: Record<string, unknown>,
    client: string | undefined,
  ): Promise<CallResponse> {
    const folder = this.folders.find((f) => f.toString() === environment);
    if (!folder) {
      return { isError: true, text: 'This coding environment is not open in VS Code any more.' };
    }
    switch (name) {
      case OPEN_FILE_TOOL.name:
        return openFileTool(folder, args);
      case SUBMIT_TO_CLIPBOARD_TOOL.name:
        return submitToClipboardTool(folder, args, client);
      case GET_LANGUAGES_TOOL.name:
        return getLanguagesTool(folder, args);
      case OPEN_EDITOR_TOOL.name:
        return openEditorTool(folder, args);
      case GET_APP_DOCUMENTATION_TOOL.name:
        return getAppDocumentationTool();
      case SUBMIT_APP_TOOL.name:
        return submitAppTool(this.context, folder, args);
      case GET_APP_REVIEW_TOOL.name:
        return getAppReviewTool(this.context, folder, args);
      case SHOW_DESIGN_MOCKUPS_TOOL.name:
        return showMockupsTool(this.context, folder, args);
      case OPEN_PROGRESS_TOOL.name:
        return progressTool(this.progress, folder, 'open', args, client);
      case UPDATE_PROGRESS_TOOL.name:
        return progressTool(this.progress, folder, 'update', args, client);
      case CLOSE_PROGRESS_TOOL.name:
        return progressTool(this.progress, folder, 'close', args, client);
      case GET_PROGRESS_TOOL.name:
        return progressTool(this.progress, folder, 'get', args, client);
      case LIST_BOARDS_TOOL.name:
        return boardTool(this.boards, this.boardLimits, folder, 'list', args, client);
      case GET_BOARD_TOOL.name:
        return boardTool(this.boards, this.boardLimits, folder, 'get', args, client);
      case GET_BOARD_CARDS_TOOL.name:
        return boardTool(this.boards, this.boardLimits, folder, 'cards', args, client);
      case UPDATE_BOARD_TOOL.name:
        return boardTool(this.boards, this.boardLimits, folder, 'update', args, client);
      case GET_API_ENDPOINTS_TOOL.name:
        return limitedRead(
          this.workflowLimits,
          environment,
          name,
          parseEndpointsArgs(args),
          (parsed) => endpointsTool(this.context.workspaceState, folder, parsed),
        );
      case GET_WORKFLOWS_TOOL.name:
        return limitedRead(
          this.workflowLimits,
          environment,
          name,
          parseWorkflowsArgs(args),
          (parsed) => workflowsTool(this.workflows, folder, parsed),
        );
      case GET_WORKFLOW_DOCUMENTATION_TOOL.name:
        return limitedRead(
          this.workflowLimits,
          environment,
          name,
          parseDocumentationArgs(args),
          () => Promise.resolve(documentationTool()),
          MAX_SAME_DOCUMENTATION,
        );
      case SUBMIT_WORKFLOW_TOOL.name:
        return submitWorkflowTool(this.workflows, this.workflowLimits, folder, args, client);
      case RUN_WORKFLOW_TOOL.name:
        return runWorkflowTool(this.workflows, this.workflowLimits, folder, args, client);
      case GET_WORKFLOW_RUN_TOOL.name:
        return limitedRead(
          this.workflowLimits,
          environment,
          name,
          parseGetRunArgs(args),
          (parsed) => workflowRunTool(this.workflows, folder, parsed),
        );
    }
    return { isError: true, text: `Unknown tool "${name}".` };
  }

  /**
   * The bridge folder, created if needed. The container can write into `workspace`, so no part
   * of the path may be a symbolic link: the extension must never write outside the environment.
   */
  private async bridgeDir(folder: vscode.Uri): Promise<vscode.Uri> {
    let current = folder;
    for (const part of BRIDGE_FOLDER) {
      current = vscode.Uri.joinPath(current, part);
      const type = await statType(current);
      if (type === undefined) {
        await vscode.workspace.fs.createDirectory(current);
      } else if ((type & vscode.FileType.SymbolicLink) !== 0) {
        throw new Error(`${current.fsPath} is a symbolic link. The bridge does not use it.`);
      }
    }
    return current;
  }

  private registrationUri(folder: vscode.Uri): vscode.Uri {
    return vscode.Uri.joinPath(
      folder,
      ...BRIDGE_FOLDER,
      `${REGISTRATION_PREFIX}${this.windowId}.json`,
    );
  }

  private async writeRegistrations(): Promise<void> {
    const running = this.running;
    if (!running || this.disposed) {
      return;
    }
    const hash = toolsHash(BRIDGE_TOOLS);
    await Promise.all(
      [...running.tokens].map(async ([token, folder]) => {
        const registration: Registration = {
          protocol: BRIDGE_PROTOCOL,
          port: running.port,
          token,
          updatedAt: Date.now(),
          focusedAt: this.focusedAt,
          toolsHash: hash,
        };
        try {
          await this.bridgeDir(folder);
          const uri = this.registrationUri(folder);
          if (this.running !== running || isSymbolicLink(await statType(uri))) {
            return;
          }
          await vscode.workspace.fs.writeFile(
            uri,
            new TextEncoder().encode(JSON.stringify(registration)),
          );
        } catch {
          // The folder may be gone; the next heartbeat tries again.
        }
      }),
    );
  }

  private async deleteRegistration(folder: vscode.Uri): Promise<void> {
    try {
      await vscode.workspace.fs.delete(this.registrationUri(folder));
    } catch {
      // Already gone.
    }
  }

  private async removeOldRegistrations(folder: vscode.Uri): Promise<void> {
    try {
      const dir = await this.bridgeDir(folder);
      for (const [name, type] of await vscode.workspace.fs.readDirectory(dir)) {
        if (
          type !== vscode.FileType.File ||
          !name.startsWith(REGISTRATION_PREFIX) ||
          !name.endsWith('.json')
        ) {
          continue;
        }
        const uri = vscode.Uri.joinPath(dir, name);
        const stat = await vscode.workspace.fs.stat(uri);
        if (Date.now() - stat.mtime > OLD_REGISTRATION_MS) {
          await vscode.workspace.fs.delete(uri);
        }
      }
    } catch {
      // Nothing to clean up.
    }
  }
}

async function statType(uri: vscode.Uri): Promise<vscode.FileType | undefined> {
  try {
    return (await vscode.workspace.fs.stat(uri)).type;
  } catch {
    return undefined;
  }
}

function isSymbolicLink(type: vscode.FileType | undefined): boolean {
  return type !== undefined && (type & vscode.FileType.SymbolicLink) !== 0;
}

/** Writes a file in the bridge folder; never through a symbolic link. */
async function writeIfChanged(uri: vscode.Uri, content: string): Promise<void> {
  if (isSymbolicLink(await statType(uri))) {
    throw new Error(`${uri.fsPath} is a symbolic link. The bridge does not use it.`);
  }
  try {
    const current = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    if (current === content) {
      return;
    }
  } catch {
    // Not there yet.
  }
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
}

async function dockerIsRunning(): Promise<boolean> {
  const result = await runCommand('docker', ['info', '--format', '{{.ServerVersion}}'], {
    timeoutMs: 10_000,
  });
  return result.exitCode === 0;
}

/** Where the server may listen (see `chooseBindAddresses`). Needs a running Docker. */
async function findBindAddresses(): Promise<string[] | undefined> {
  const info = await runCommand('docker', ['info', '--format', '{{.OperatingSystem}}'], {
    timeoutMs: 15_000,
  });
  if (info.exitCode !== 0) {
    return undefined;
  }
  const gateway = await runCommand(
    'docker',
    ['network', 'inspect', 'bridge', '--format', '{{range .IPAM.Config}}{{.Gateway}} {{end}}'],
    { timeoutMs: 15_000 },
  );
  const localAddresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((entry): entry is os.NetworkInterfaceInfo => entry !== undefined)
    .map((entry) => entry.address);
  return chooseBindAddresses({
    operatingSystem: info.stdout.trim(),
    bridgeGateway: gateway.stdout
      .trim()
      .split(/\s+/)
      .find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)),
    localAddresses,
  });
}
