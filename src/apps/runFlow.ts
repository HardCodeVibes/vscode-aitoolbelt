// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Run app: trust -> (.ai-app: extract) -> files + hash -> approval -> packages -> bundle -> panel.
// An open panel of the same app: same hash, show it; other hash, reload it in place.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { ensureTrusted } from '../utils/trust';
import { appErrorText, AppPanel, type AppVersion, type AppWatch } from './appPanel';
import { isAgentWritablePath } from './agentWritable';
import { ensureBundleFiles, ensureExtracted, ensureSnapshot } from './appCache';
import { AppFilesError, readAppFiles } from './appFiles';
import { findAppsWithProblems, sourceLabel, type AppEntry } from './appRegistry';
import { APPROVALS_KEY, isApproved, readApprovals, withApproval } from './approval';
import { bundleView } from './bundler/client';
import { contentHash, type AppFile } from './contentHash';
import {
  PACKAGE_JSON,
  ancestorFolders,
  dependencyFiles,
  depsKey,
  lockFileNames,
} from './dependencies';
import { loadAppEditor } from './editorHost';
import {
  AI_APP_EXT,
  APP_EDITOR,
  APP_ENTRY,
  APP_MANIFEST,
  appNameOf,
  parseManifest,
  pickIcon,
  type AppManifest,
} from './manifest';
import { InstallFailedError, NoPackageManagerError, installPackages } from './packageInstall';
import { needsInstall } from './packageManager';
import { formatBundleErrors } from './panelHtml';
import { purgeAppModules } from './requireCache';

export const APP_OUTPUT_NAME = 'AI ToolBelt Apps';

const READY_MARKER = '.aitoolbelt-ready';

let output: vscode.LogOutputChannel | undefined;

/** The output channel "AI ToolBelt Apps" (created once per window). */
export function appOutput(context: vscode.ExtensionContext): vscode.LogOutputChannel {
  if (!output) {
    const channel = vscode.window.createOutputChannel(APP_OUTPUT_NAME, { log: true });
    output = channel;
    context.subscriptions.push(channel, {
      dispose: () => {
        if (output === channel) {
          output = undefined;
        }
      },
    });
  }
  return output;
}

export interface RunAppOptions {
  /** A submitted app in review (Task 14): no discovery and no approval; the review asks itself. */
  review?: {
    title: string;
    root: string;
    /** The app name (folder name of the submitted app). The root is a snapshot folder. */
    appName: string;
  };
}

/** The app that is about to run. */
interface PreparedApp {
  /** Panel key and approval key. */
  key: string;
  name: string;
  /** Folder with the files. Isolated apps: a snapshot in the cache, never the original folder. */
  root: string;
  /** True: never use the own node_modules (.ai-app, agent-writable folders, reviews). */
  isolated: boolean;
  /** True: an agent can change the app (below <environment>/workspace). */
  agentWritable: boolean;
  files: AppFile[];
  hash: string;
  title?: string;
  /** The original folder or .ai-app file (what the hot reload watches). */
  source?: { uri: vscode.Uri; isFile: boolean };
}

/** Runs an app. Without a target, the user picks one of the found apps. */
export async function runApp(
  context: vscode.ExtensionContext,
  target?: vscode.Uri,
  options: RunAppOptions = {},
): Promise<void> {
  const trusted = await ensureTrusted(
    vscode.l10n.t(
      'AI apps run only in a trusted workspace. Trust this folder, then run the app again.',
    ),
    false,
  );
  if (!trusted) {
    return;
  }
  const log = appOutput(context);

  if (options.review) {
    // Review panels run from a fixed snapshot: no hot reload, an open panel is only shown.
    const root = options.review.root;
    const key = `review:${vscode.Uri.file(root).toString()}`;
    if (AppPanel.reveal(key)) {
      return;
    }
    const files = await readFiles(root, false);
    const prepared: PreparedApp = {
      key,
      name: options.review.appName,
      root: await ensureSnapshot(context.globalStorageUri.fsPath, files),
      isolated: true,
      agentWritable: true,
      files,
      hash: contentHash(files),
      title: vscode.l10n.t('{0} (Review)', options.review.title),
    };
    const version = await buildVersion(context, prepared, log, true);
    if (version) {
      showPanel(context, prepared.key, version, log);
    }
    return;
  }

  const uri = target ?? (await pickApp(log));
  if (!uri) {
    return;
  }
  const prepared = await prepareApp(context, uri);
  // Latest version on open: same hash, show the panel; other hash, reload it in place.
  const open = AppPanel.get(prepared.key);
  if (open && !open.failed && open.hash === prepared.hash) {
    open.revealPanel();
    return;
  }
  if (!(await approve(context, prepared))) {
    return;
  }
  const version = await buildVersion(context, prepared, log, true);
  if (!version) {
    return;
  }
  const stillOpen = AppPanel.get(prepared.key);
  if (stillOpen) {
    await stillOpen.reload(version);
    stillOpen.revealPanel();
    return;
  }
  showPanel(context, prepared.key, version, log, watchOf(context, prepared, log));
}

function showPanel(
  context: vscode.ExtensionContext,
  key: string,
  version: AppVersion,
  log: vscode.LogOutputChannel,
  watch?: AppWatch,
): void {
  AppPanel.show(context, {
    key,
    // Not joinPath(globalStorageUri): on the desktop its scheme is "vscode-userdata", but the bundle
    // files have "file". VS Code compares the schemes and answers 401 when they differ.
    bundlesRoot: vscode.Uri.file(path.join(context.globalStorageUri.fsPath, 'bundles')),
    version,
    ...(watch === undefined ? {} : { watch }),
    output: log,
  });
}

/** The hot reload of an app: it reads the ORIGINAL folder or .ai-app file again. */
function watchOf(
  context: vscode.ExtensionContext,
  first: PreparedApp,
  log: vscode.LogOutputChannel,
): AppWatch | undefined {
  const source = first.source;
  if (source === undefined) {
    return undefined;
  }
  return {
    uri: source.uri,
    isFile: source.isFile,
    agentWritable: first.agentWritable,
    refresh: async (mode, currentHash) => {
      const prepared = await prepareApp(context, source.uri);
      if (prepared.hash === currentHash) {
        return undefined;
      }
      // An app that an agent can write is never reloaded without the approval of its hash.
      if ((mode === 'review' || prepared.agentWritable) && !(await approve(context, prepared))) {
        return undefined;
      }
      // Hot reload: the panel shows build errors in a banner, no notification for each save.
      return buildVersion(context, prepared, log, mode === 'review');
    },
  };
}

/** Packages, bundle and editor loader of one version. Undefined when the install was canceled. */
async function buildVersion(
  context: vscode.ExtensionContext,
  prepared: PreparedApp,
  log: vscode.LogOutputChannel,
  notify: boolean,
): Promise<AppVersion | undefined> {
  const manifest = readManifest(prepared, log);
  const deps = await prepareDependencies(context, prepared, log);
  if (!deps) {
    return undefined;
  }

  const root = prepared.root;
  const displayName = manifest.displayName ?? prepared.name;
  const app = {
    name: prepared.name,
    displayName,
    ...(manifest.version === undefined ? {} : { version: manifest.version }),
  };
  const workerFile = vscode.Uri.joinPath(context.extensionUri, 'dist', 'appBundler.js').fsPath;
  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Window,
      title: vscode.l10n.t('Building {0}', displayName),
    },
    () => bundleView(root, deps.bundler, workerFile),
  );
  let content: AppVersion['content'];
  if (result.ok) {
    // Files, not inline code: the HTML never contains app code (no escaping problems).
    const written = await ensureBundleFiles(context.globalStorageUri.fsPath, result.js, result.css);
    content = {
      bundle: {
        jsUri: vscode.Uri.file(written.js),
        ...(written.css === undefined ? {} : { cssUri: vscode.Uri.file(written.css) }),
      },
    };
  } else {
    const errorText = formatBundleErrors(result.errors);
    log.error(`${prepared.name}: ${APP_ENTRY} could not be built.\n${errorText}`);
    if (notify) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t(
          'AI ToolBelt: The app {0} could not be built. The panel shows the errors.',
          displayName,
        ),
      );
    }
    content = { errorText };
  }

  const iconName = pickIcon(prepared.files.map((file) => file.path));
  const rootUri = vscode.Uri.file(root);
  const storageUri = vscode.Uri.joinPath(
    context.globalStorageUri,
    'app-data',
    createHash('sha256').update(prepared.key).digest('hex'),
  );
  const editorFile = path.join(root, APP_EDITOR);
  const hasEditor = prepared.files.some((file) => file.path === APP_EDITOR);
  return {
    hash: prepared.hash,
    title: prepared.title ?? displayName,
    ...(iconName === undefined ? {} : { iconUri: vscode.Uri.joinPath(rootUri, iconName) }),
    appRoot: rootUri,
    app,
    content,
    loadEditor: async () => {
      if (!hasEditor) {
        return undefined;
      }
      // Every load clears the require cache of the packages: changed packages are used.
      purgeAppModules(deps.bundler);
      await vscode.workspace.fs.createDirectory(storageUri);
      return loadAppEditor(
        editorFile,
        {
          readText: async (file) =>
            new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.file(file))),
          vscode,
          root,
          // Always set: bare ids never fall back to the default Node.js search.
          nodeModulesPaths: deps.editor,
        },
        {
          __FILENAME__: editorFile,
          __DIRNAME__: root,
          APP: { ...app, root: rootUri },
          storageUri,
        },
      );
    },
  };
}

async function pickApp(log: vscode.LogOutputChannel): Promise<vscode.Uri | undefined> {
  const found = await findAppsWithProblems();
  for (const problem of found.problems) {
    log.warn(`${problem.uri.fsPath}: ${problem.message}`);
  }
  if (found.apps.length === 0) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t('No AI apps found. Create one with "AI Tools: Create app".'),
    );
    return undefined;
  }
  const items = found.apps.map((app: AppEntry) => ({
    label: app.manifest.displayName ?? app.name,
    description: [app.manifest.version, sourceLabel(app.source)]
      .filter((part) => part !== undefined)
      .join(' · '),
    ...(app.problem === undefined ? {} : { detail: app.problem }),
    iconPath: app.iconUri ?? new vscode.ThemeIcon(app.kind === 'aiApp' ? 'file-zip' : 'window'),
    app,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('Run App'),
    placeHolder: vscode.l10n.t('Select the app to run'),
    matchOnDescription: true,
  });
  return picked?.app.uri;
}

async function readFiles(root: string, allowLinks: boolean): Promise<AppFile[]> {
  try {
    return await readAppFiles(root, { allowLinks });
  } catch (error) {
    if (error instanceof AppFilesError) {
      throw new Error(vscode.l10n.t('The app cannot be read: {0}', error.message), {
        cause: error,
      });
    }
    throw error;
  }
}

/** Extracts an .ai-app file into the cache. A broken file gets a translated error. */
async function extractAiApp(cacheRoot: string, zip: Uint8Array): Promise<string> {
  try {
    return await ensureExtracted(cacheRoot, zip);
  } catch (error) {
    throw new Error(
      vscode.l10n.t(
        'The app cannot be read: {0}',
        error instanceof Error ? error.message : String(error),
      ),
      { cause: error },
    );
  }
}

async function prepareApp(
  context: vscode.ExtensionContext,
  target: vscode.Uri,
): Promise<PreparedApp> {
  if (target.scheme !== 'file') {
    throw new Error(
      vscode.l10n.t('AI apps must be on the file system of {0}.', vscode.env.appName),
    );
  }
  let uri = target;
  let type = (await vscode.workspace.fs.stat(uri)).type;
  const baseName = path.basename(uri.fsPath);
  if ((type & vscode.FileType.Directory) === 0 && baseName === APP_ENTRY) {
    uri = vscode.Uri.file(path.dirname(uri.fsPath));
    type = vscode.FileType.Directory;
  }
  const key = uri.toString();

  if ((type & vscode.FileType.Directory) === 0) {
    if (!baseName.toLowerCase().endsWith(AI_APP_EXT)) {
      throw new Error(
        vscode.l10n.t(
          '{0} is not an AI app. Select a folder with a {1}, or an {2} file.',
          baseName,
          APP_ENTRY,
          AI_APP_EXT,
        ),
      );
    }
    const zip = await vscode.workspace.fs.readFile(uri);
    const root = await extractAiApp(context.globalStorageUri.fsPath, zip);
    const files = await readFiles(root, false);
    return {
      key,
      name: appNameOf(baseName),
      root,
      isolated: true,
      // An .ai-app file of the user (for example in ~/.aitools/apps) reloads without a question.
      agentWritable: await isAgentWritablePath(uri.fsPath),
      files,
      hash: contentHash(files),
      source: { uri, isFile: true },
    };
  }

  const root = uri.fsPath;
  const isolated = await isAgentWritablePath(root);
  // Links only in apps that the agent cannot change: they may point anywhere.
  const files = await readFiles(root, !isolated);
  return {
    key,
    name: appNameOf(path.basename(root)),
    // The agent can change the folder after the approval: run the hashed bytes from a snapshot.
    root: isolated ? await ensureSnapshot(context.globalStorageUri.fsPath, files) : root,
    isolated,
    agentWritable: isolated,
    files,
    hash: contentHash(files),
    source: { uri, isFile: false },
  };
}

/** Asks for the approval of the content hash. Returns false when the user cancels. */
async function approve(context: vscode.ExtensionContext, app: PreparedApp): Promise<boolean> {
  const hash = app.hash;
  const approvals = readApprovals(context.globalState.get<unknown>(APPROVALS_KEY));
  if (isApproved(approvals, app.key, hash)) {
    return true;
  }
  const once = vscode.l10n.t('Run Once');
  const always = vscode.l10n.t('Always Run This Version');
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t('Run the AI App "{0}"?', app.name),
    {
      modal: true,
      detail: vscode.l10n.t(
        'This version of the app was not approved before. The app runs code on this computer with your rights (editor.ts). Run it only if you trust it.\n\n{0}',
        vscode.Uri.parse(app.key).scheme === 'file' ? vscode.Uri.parse(app.key).fsPath : app.key,
      ),
    },
    once,
    always,
  );
  if (answer === always) {
    await context.globalState.update(
      APPROVALS_KEY,
      withApproval(approvals, app.key, hash, Date.now()),
    );
  }
  return answer === once || answer === always;
}

function readManifest(app: PreparedApp, log: vscode.LogOutputChannel): AppManifest {
  const file = app.files.find((entry) => entry.path === APP_MANIFEST);
  if (!file) {
    return {};
  }
  const parsed = parseManifest(new TextDecoder().decode(file.bytes));
  if (!parsed.ok) {
    throw new Error(vscode.l10n.t('The app {0} has a problem: {1}', app.name, parsed.error));
  }
  for (const warning of parsed.warnings) {
    log.warn(`${app.name}: ${APP_MANIFEST}: ${warning}`);
  }
  return parsed.value;
}

interface DependencyFolders {
  /** node_modules folders for the bundler. */
  bundler: string[];
  /** Folders that hold a node_modules folder, for editor.ts. */
  editor: string[];
}

async function exists(file: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(vscode.Uri.file(file));
    return true;
  } catch {
    return false;
  }
}

/** Returns undefined when the install was canceled. */
async function prepareDependencies(
  context: vscode.ExtensionContext,
  app: PreparedApp,
  log: vscode.LogOutputChannel,
): Promise<DependencyFolders | undefined> {
  if (!app.isolated) {
    // The user owns the app and its node_modules: find them like Node.js does.
    const folders: string[] = [];
    for (const folder of ancestorFolders(app.root)) {
      if (await exists(path.join(folder, 'node_modules'))) {
        folders.push(folder);
      }
    }
    return { bundler: folders.map((folder) => path.join(folder, 'node_modules')), editor: folders };
  }
  const packageJson = app.files.find((file) => file.path === PACKAGE_JSON);
  if (!packageJson || !needsInstall(new TextDecoder().decode(packageJson.bytes))) {
    return { bundler: [], editor: [] };
  }
  const folder = await installDependencies(context, app, log);
  return folder === undefined
    ? undefined
    : { bundler: [path.join(folder, 'node_modules')], editor: [folder] };
}

// Two runs of apps with the same packages must not install into one folder at the same time.
const installs = new Map<string, Promise<string | undefined>>();

function installDependencies(
  context: vscode.ExtensionContext,
  app: PreparedApp,
  log: vscode.LogOutputChannel,
): Promise<string | undefined> {
  const folder = path.join(context.globalStorageUri.fsPath, 'deps', depsKey(app.files));
  const active = installs.get(folder);
  if (active) {
    return active;
  }
  const job = runInstall(folder, app, log).finally(() => installs.delete(folder));
  installs.set(folder, job);
  return job;
}

async function runInstall(
  folder: string,
  app: PreparedApp,
  log: vscode.LogOutputChannel,
): Promise<string | undefined> {
  const marker = path.join(folder, READY_MARKER);
  try {
    await fs.stat(marker);
    const now = new Date();
    await fs.utimes(marker, now, now);
    return folder;
  } catch {
    // Not installed yet, or an earlier install did not finish: install again.
  }
  // The agent cannot write here: only package.json and the lock files of the approved app.
  await fs.rm(folder, { recursive: true, force: true });
  await fs.mkdir(folder, { recursive: true });
  for (const file of dependencyFiles(app.files)) {
    await fs.writeFile(path.join(folder, file.path), file.bytes);
  }

  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: vscode.l10n.t('Installing the packages of {0}', app.name),
      cancellable: true,
    },
    async (progress, token) => {
      const abort = new AbortController();
      const subscription = token.onCancellationRequested(() => {
        abort.abort();
      });
      try {
        await installPackages(
          folder,
          lockFileNames(app.files),
          (line) => {
            log.info(`${app.name}: ${line}`);
            if (line.startsWith('Warning:')) {
              progress.report({
                message: vscode.l10n.t(
                  'The lock file is missing. The versions can differ from the reviewed ones.',
                ),
              });
            }
          },
          abort.signal,
        );
        await fs.writeFile(path.join(folder, READY_MARKER), '');
        return folder;
      } catch (error) {
        if (abort.signal.aborted) {
          log.warn(`${app.name}: the install was canceled.`);
          return undefined;
        }
        throw installError(error, log);
      } finally {
        subscription.dispose();
      }
    },
  );
}

function installError(error: unknown, log: vscode.LogOutputChannel): Error {
  if (error instanceof NoPackageManagerError) {
    const remote = vscode.env.remoteName;
    return new Error(
      remote === undefined
        ? vscode.l10n.t('Install Node.js (with npm), or pnpm, yarn or bun, then try again.')
        : vscode.l10n.t(
            'Install Node.js (with npm), or pnpm, yarn or bun on the remote machine ({0}), then try again.',
            remote,
          ),
    );
  }
  if (error instanceof InstallFailedError) {
    log.error(error.message);
    log.show(true);
    return new Error(
      vscode.l10n.t(
        'The packages could not be installed with {0}. See the output "{1}".',
        error.pm,
        APP_OUTPUT_NAME,
      ),
    );
  }
  return error instanceof Error ? error : new Error(appErrorText(error));
}
