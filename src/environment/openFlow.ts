// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';

import { runCommand } from '../utils/exec';
import { runProcessTask } from '../utils/tasks';
import { ensureTrusted } from '../utils/trust';
import { AGENTS, type AgentDefinition } from './agents';
import {
  SERVICE_NAME,
  buildContainerTerminalSpec,
  decideStartAction,
  hasConfigChanged,
  parseComposePs,
  parseConfigHash,
  parseWhichOutput,
  type ContainerInfo,
} from './compose';
import { COMPOSE_FILE } from './detection';
import { ensureDockerRunning } from './dockerDaemon';
import {
  getConfigHashNote,
  getLastOpenTarget,
  setConfigHashNote,
  setLastOpenTarget,
  setOldLayoutNoteShown,
  wasOldLayoutNoteShown,
} from './state';
import { LAYOUT_VERSION, readLayoutVersion } from './templates';

const WIKI_URL = 'https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Open-Coding-Environment';
const SHELL_COMMAND = 'zsh';
const MAX_START_STEPS = 4;
const WAIT_STEP_MS = 3_000;

/**
 * Opens a coding environment:
 * Docker running? -> container running (start it, NEVER recreate it) -> pick agent -> terminal.
 *
 * The container is never recreated, removed or rebuilt here. Recreating it would lose
 * everything that is not in a volume.
 */
export async function openCodingEnvironment(
  context: vscode.ExtensionContext,
  folder: vscode.WorkspaceFolder,
): Promise<void> {
  if (await prepareEnvironment(context, folder)) {
    if (beforeAgentStarts) {
      // A problem here (for example in the bridge setup) must not stop the agent from opening.
      await beforeAgentStarts(folder).catch((error: unknown) => {
        void vscode.window.showWarningMessage(
          vscode.l10n.t('AI ToolBelt: {0}', error instanceof Error ? error.message : String(error)),
        );
      });
    }
    await openTerminal(context, folder);
  }
}

let beforeAgentStarts: ((folder: vscode.WorkspaceFolder) => Promise<void>) | undefined;

/** Work to do when the container runs, before the agent starts (used by the VS Code bridge). */
export function setBeforeAgentStarts(
  hook: ((folder: vscode.WorkspaceFolder) => Promise<void>) | undefined,
): void {
  beforeAgentStarts = hook;
}

/**
 * Makes sure that the environment can be used: the folder is trusted, Docker runs and the
 * container runs (started if needed, NEVER recreated). Returns true when it is ready.
 */
export async function prepareEnvironment(
  context: vscode.ExtensionContext,
  folder: vscode.WorkspaceFolder,
): Promise<boolean> {
  const trusted = await ensureTrusted(
    vscode.l10n.t(
      'AI ToolBelt: Trust this folder to open the coding environment, then run the command again.',
    ),
    false,
  );
  if (!trusted) {
    return false;
  }
  if (!(await ensureDockerRunning())) {
    return false;
  }
  await showOldLayoutNote(context, folder);
  return ensureContainerRunning(context, folder);
}

const CLASSIC_VIEW_SETTING = 'claudeCode.classicView';

/** Opens an editor terminal that runs `docker compose exec [-w cwd] dev <command...>`. */
export function openContainerTerminal(
  folder: vscode.WorkspaceFolder,
  options: { name: string; command: string[]; cwd?: string; icon?: string },
): vscode.Terminal {
  // hideFromUser (in the spec) keeps other extensions from typing into the agent; show() below
  // still opens the terminal as an editor tab.
  const terminal = vscode.window.createTerminal({
    ...buildContainerTerminalSpec({
      ...options,
      recordId: randomUUID(),
      isClassicView: vscode.workspace
        .getConfiguration('aitoolbelt', folder.uri)
        .get<boolean>(CLASSIC_VIEW_SETTING, true),
    }),
    cwd: folder.uri,
    iconPath: new vscode.ThemeIcon(options.icon ?? 'sparkle'),
    location: vscode.TerminalLocation.Editor,
  });
  terminal.show();
  return terminal;
}

async function compose(folder: vscode.WorkspaceFolder, args: string[], timeoutMs = 60_000) {
  return runCommand('docker', ['compose', ...args], { cwd: folder.uri.fsPath, timeoutMs });
}

async function readContainer(
  folder: vscode.WorkspaceFolder,
): Promise<ContainerInfo | undefined | Error> {
  const result = await compose(folder, ['ps', '--all', '--format', 'json', SERVICE_NAME]);
  if (result.exitCode !== 0) {
    return new Error(result.stderr.trim() || `exit code ${String(result.exitCode)}`);
  }
  return parseComposePs(result.stdout).find((c) => c.service === SERVICE_NAME);
}

/** Starts the container if needed. Returns true when it runs. */
async function ensureContainerRunning(
  context: vscode.ExtensionContext,
  folder: vscode.WorkspaceFolder,
): Promise<boolean> {
  for (let step = 0; step < MAX_START_STEPS; step++) {
    const container = await readContainer(folder);
    if (container instanceof Error) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('Could not read the state of the environment: {0}', container.message),
      );
      return false;
    }

    const action = decideStartAction(container);
    switch (action.kind) {
      case 'none':
        if (container) {
          // Only a note: errors here must not stop the open flow.
          checkConfigChanged(context, folder, container).catch(() => undefined);
        }
        return true;
      case 'wait':
        await delay(WAIT_STEP_MS);
        break;
      case 'unpause':
        if (!(await composeTask(folder, ['unpause', SERVICE_NAME], vscode.l10n.t('Resume')))) {
          return false;
        }
        break;
      case 'start':
        if (!(await composeTask(folder, ['start', SERVICE_NAME], vscode.l10n.t('Start')))) {
          return false;
        }
        break;
      case 'create':
        if (!(await createContainer(folder))) {
          return false;
        }
        break;
      case 'error':
        void vscode.window.showErrorMessage(
          vscode.l10n.t(
            'The container is in the state "{0}" and cannot start. Check it with "docker compose ps --all".',
            action.state,
          ),
        );
        return false;
    }
  }

  void vscode.window.showErrorMessage(
    vscode.l10n.t('The environment did not start. See the terminal for details.'),
  );
  return false;
}

/**
 * There is no container (for example after "docker compose down"). Create it, but never
 * replace an existing one: "--no-recreate". Build the image first only if the user agrees.
 */
async function createContainer(folder: vscode.WorkspaceFolder): Promise<boolean> {
  if (!(await imageExists(folder))) {
    const build = vscode.l10n.t('Build');
    const answer = await vscode.window.showInformationMessage(
      vscode.l10n.t('The environment has no image yet. Build it now with "docker compose build"?'),
      { modal: true },
      build,
    );
    if (answer !== build) {
      return false;
    }
    if (!(await composeTask(folder, ['build', SERVICE_NAME], vscode.l10n.t('Build')))) {
      return false;
    }
  }
  return composeTask(
    folder,
    ['up', '--detach', '--no-recreate', '--no-build', SERVICE_NAME],
    vscode.l10n.t('Start'),
  );
}

async function imageExists(folder: vscode.WorkspaceFolder): Promise<boolean> {
  const images = await compose(folder, ['config', '--images', SERVICE_NAME]);
  const image = images.stdout.trim().split(/\r?\n/)[0]?.trim();
  if (images.exitCode !== 0 || !image) {
    // Unknown: let "docker compose up" report the problem.
    return true;
  }
  const inspect = await runCommand('docker', ['image', 'inspect', '--format', '{{.Id}}', image]);
  return inspect.exitCode === 0;
}

/** Runs `docker compose <args>` as a visible task. Returns true on success. */
async function composeTask(
  folder: vscode.WorkspaceFolder,
  args: string[],
  title: string,
): Promise<boolean> {
  const commandLine = `docker compose ${args.join(' ')}`;
  let exitCode: number | undefined;
  try {
    exitCode = await runProcessTask({
      name: `${title}: ${commandLine}`,
      folder,
      command: 'docker',
      args: ['compose', ...args],
    });
  } catch (error) {
    void vscode.window.showErrorMessage(
      vscode.l10n.t(
        'Could not run "{0}": {1}',
        commandLine,
        error instanceof Error ? error.message : String(error),
      ),
    );
    return false;
  }
  if (exitCode !== 0) {
    void vscode.window.showErrorMessage(
      vscode.l10n.t('"{0}" failed. See the terminal for details.', commandLine),
    );
    return false;
  }
  return true;
}

/**
 * Tells the user once (per change) that docker-compose.yaml changed after the container
 * was created. We do not recreate the container: the user decides.
 */
async function checkConfigChanged(
  context: vscode.ExtensionContext,
  folder: vscode.WorkspaceFolder,
  container: ContainerInfo,
): Promise<void> {
  const result = await compose(folder, ['config', '--hash', SERVICE_NAME]);
  const hash = result.exitCode === 0 ? parseConfigHash(result.stdout) : undefined;
  if (!hash || !hasConfigChanged(container, hash)) {
    return;
  }
  const key = folder.uri.toString();
  if (getConfigHashNote(context.workspaceState, key) === hash) {
    return;
  }
  await setConfigHashNote(context.workspaceState, key, hash);
  void vscode.window.showInformationMessage(
    vscode.l10n.t(
      '{0} may have changed after the container was created. Changes are not active until the container is recreated. AI ToolBelt does not do this for you. To apply them, run "docker compose up -d" yourself.',
      COMPOSE_FILE,
    ),
  );
}

/** Shows once per environment that a layout 1 environment can lose data on recreate. */
async function showOldLayoutNote(
  context: vscode.ExtensionContext,
  folder: vscode.WorkspaceFolder,
): Promise<void> {
  const key = folder.uri.toString();
  if (wasOldLayoutNoteShown(context.workspaceState, key)) {
    return;
  }
  let text: string;
  try {
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, COMPOSE_FILE));
    text = new TextDecoder().decode(bytes);
  } catch {
    return;
  }
  if (readLayoutVersion(text) >= LAYOUT_VERSION) {
    return;
  }

  await setOldLayoutNoteShown(context.workspaceState, key);
  const learnMore = vscode.l10n.t('Learn More');
  void vscode.window
    .showWarningMessage(
      vscode.l10n.t(
        'This environment was created with an older AI ToolBelt version. Only the agent folders are kept when the container is recreated. Tools that you installed and other data in the home folder are lost then. Create a new environment to keep everything.',
      ),
      learnMore,
    )
    .then((answer) => {
      if (answer === learnMore) {
        void vscode.env.openExternal(vscode.Uri.parse(WIKI_URL));
      }
    });
}

/** Returns the agents that are installed in the running container, in the order of `AGENTS`. */
export async function findInstalledAgents(
  folder: vscode.WorkspaceFolder,
): Promise<AgentDefinition[]> {
  const which = await compose(folder, [
    'exec',
    '-T',
    SERVICE_NAME,
    'which',
    ...AGENTS.map((a) => a.command),
  ]);
  const found = parseWhichOutput(which.stdout);
  return AGENTS.filter((a) => found.includes(a.command));
}

/** Asks which agent (or a shell) to open, and opens it in a terminal. */
async function openTerminal(
  context: vscode.ExtensionContext,
  folder: vscode.WorkspaceFolder,
): Promise<void> {
  const installed = await findInstalledAgents(folder);

  const items = [
    ...installed.map((a) => ({
      label: a.label,
      description: a.description,
      command: a.command,
    })),
    {
      label: vscode.l10n.t('Shell (zsh)'),
      description: vscode.l10n.t('Terminal in the container'),
      command: SHELL_COMMAND,
    },
  ];

  const key = folder.uri.toString();
  const last = getLastOpenTarget(context.workspaceState, key);
  items.sort((a, b) => Number(b.command === last) - Number(a.command === last));

  const picked = await vscode.window.showQuickPick(
    items.map((item) => ({
      ...item,
      detail: `docker compose exec ${SERVICE_NAME} ${item.command}`,
    })),
    {
      title: vscode.l10n.t('Open Coding Environment'),
      placeHolder: vscode.l10n.t('Pick an AI agent or a shell'),
    },
  );
  if (!picked) {
    return;
  }
  await setLastOpenTarget(context.workspaceState, key, picked.command);

  openContainerTerminal(folder, {
    name: `AI ToolBelt: ${picked.label}`,
    command: [picked.command],
    icon: picked.command === SHELL_COMMAND ? 'terminal' : 'sparkle',
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
