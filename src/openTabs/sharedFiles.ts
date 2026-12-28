// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The files that agents can use because the user has them open as tabs. Agents can write below "workspace",
// also links, so each call checks again where a file really is. Errors never have a path of the host:
// agents read them.
//
// The files of boards, APIs and workflows import this file, so it must import none of them.

import * as path from 'node:path';

import * as vscode from 'vscode';

import { looksLikeOpenApi } from '../api/detect';
import { MAX_OPENAPI_BYTES } from '../api/types';
import { entryNameProblem } from '../archives/safePaths';
import { hasHiddenCharacters, type Parsed } from '../bridge/checks';
import { CONTAINER_WORKSPACE, toWorkspaceParts } from '../bridge/tools';
import { isReallyInside } from '../environment/agentFiles';
import { AITOOLS_CONTAINER_FOLDER, MAX_PATH_LENGTH } from '../environment/agentPaths';
import { COMPOSE_FILE } from '../environment/detection';
import { toContainerPath } from '../prompts/paths';
import { exists, isOnDisk, statType } from '../utils/folders';
import {
  canShareName,
  kindOfName,
  parseTabAddress,
  type SharedKind,
  stemOf,
  toTabAddress,
} from './address';
import {
  giveTabId,
  readTabIds,
  renameStems,
  TAB_ID_WRITE_MS,
  TAB_IDS_KEY,
  type TabIds,
} from './tabIds';

export interface SharedFile {
  uri: vscode.Uri;
  kind: SharedKind;
  /** Only there because of the open OpenAPI file beside it. It can be missing. */
  isNeighbor: boolean;
}

/** Below "aitoolbelt". */
export const SHARE_SETTING = 'openTabs.share';
const NEIGHBOR_EXTENSION = '.http-workflows';
const AITOOLS = '.aitools';

export function closedTabText(filePath: string): string {
  const text = `${filePath}: The tab of this file is closed in VS Code. Do not call this tool again for it. Tell the user to open the file.`;
  // The file can be missing, and the answer must not tell this. So it says where a new one goes.
  return filePath.startsWith(CONTAINER_WORKSPACE + '/')
    ? `${text} A new file goes below ${AITOOLS_CONTAINER_FOLDER}.`
    : text;
}

const missing = (filePath: string): Parsed<vscode.Uri> => ({
  ok: false,
  error: `${filePath} does not exist.`,
});

const workspaceOf = (environment: vscode.Uri): vscode.Uri =>
  vscode.Uri.joinPath(environment, 'workspace');
const nameOf = (uri: vscode.Uri): string => path.posix.basename(uri.path);
const isSameUri = (uri: vscode.Uri, other: vscode.Uri): boolean =>
  uri.toString() === other.toString();
/** macOS stores names in NFD, but agents send NFC. */
const isSameName = (name: string, other: string): boolean =>
  name.normalize('NFC') === other.normalize('NFC');

/** The parts below /workspace. undefined: another place, or a name that no agent can use. */
function partsOf(containerPath: string): string[] | undefined {
  const mapped = toWorkspaceParts(containerPath);
  return mapped.ok && entryNameProblem(mapped.parts.join('/'), process.platform) === undefined
    ? mapped.parts
    : undefined;
}

/** The path of a file below "workspace" of this environment. */
export function containerPathOf(environment: vscode.Uri, uri: vscode.Uri): string | undefined {
  return uri.scheme === environment.scheme && uri.authority === environment.authority
    ? toContainerPath(uri.fsPath, workspaceOf(environment).fsPath)
    : undefined;
}

/** .aitools/bridge holds the token of the bridge. Some systems ignore the case of names. */
function isInSkippedFolder(parts: readonly string[]): boolean {
  const names = parts.map((part) => part.toLowerCase());
  return names.some(
    (name, index) =>
      ['node_modules', '.git'].includes(name) ||
      (name === 'bridge' && names[index - 1] === AITOOLS),
  );
}

/**
 * The folders of the window that can be coding environments. It does not look for .aitools: an agent can
 * delete this folder, and then the files below "workspace" would not be checked any more.
 */
export async function possibleEnvironments(): Promise<vscode.WorkspaceFolder[]> {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter(({ uri }) => isOnDisk(uri));
  const checks = await Promise.all(
    folders.map(({ uri }) => exists(vscode.Uri.joinPath(uri, COMPOSE_FILE))),
  );
  return folders.filter((_folder, index) => checks[index]);
}

const isLink = async (uri: vscode.Uri): Promise<boolean> =>
  (((await statType(uri)) ?? vscode.FileType.Unknown) & vscode.FileType.SymbolicLink) !== 0;

/**
 * Is a folder of this path a link? Not a folder in the root of the disk: /tmp and /var are links on
 * macOS, and agents cannot change them.
 */
async function isBehindLink(uri: vscode.Uri): Promise<boolean> {
  const folders: vscode.Uri[] = [];
  let folder = vscode.Uri.joinPath(uri, '..');
  while (path.posix.dirname(folder.path) !== '/') {
    folders.push(folder);
    folder = vscode.Uri.joinPath(folder, '..');
  }
  return (await Promise.all(folders.map(isLink))).includes(true);
}

/**
 * Where an agent can write, it can replace a file or a folder with a link to any other place of the host.
 * So a file below "workspace" must really be there. Any other path must have no link: it could lead into
 * "workspace", and from there to another place. Limit: agents do not see files behind links of the user.
 */
async function isSafePlace(
  environments: readonly Pick<vscode.WorkspaceFolder, 'uri'>[],
  uri: vscode.Uri,
): Promise<boolean> {
  // Also without a target: a missing workflow file must not become a file at another place.
  if (await isLink(uri)) {
    return false;
  }
  let isInWorkspace = false;
  for (const { uri: environment } of environments) {
    const containerPath = containerPathOf(environment, uri);
    if (containerPath === undefined) {
      continue;
    }
    isInWorkspace = true;
    const parts = partsOf(containerPath);
    if (
      parts === undefined ||
      isInSkippedFolder(parts) ||
      !(await isReallyInside(workspaceOf(environment), uri))
    ) {
      return false;
    }
  }
  return isInWorkspace || !(await isBehindLink(uri));
}

/**
 * Is there still a file that uses the id of the old name? The real names of the folder count: after a
 * change of only the letter case, macOS and Windows would find the new file under the old name too.
 */
async function hasFileOfStem(oldUri: vscode.Uri): Promise<boolean> {
  const stem = stemOf(nameOf(oldUri));
  try {
    const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(oldUri, '..'));
    return entries.some(
      ([name, type]) =>
        (type & vscode.FileType.Directory) === 0 &&
        kindOfName(name) !== undefined &&
        isSameName(stemOf(name), stem),
    );
  } catch {
    return false; // The folder is gone.
  }
}

function tabUris(): vscode.Uri[] {
  const uris = vscode.window.tabGroups.all
    .flatMap(({ tabs }) => tabs)
    .flatMap(({ input }) =>
      input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom
        ? [input.uri]
        : [],
    );
  return [...new Map(uris.map((uri) => [uri.toString(), uri])).values()];
}

export const isSharingOn = (): boolean =>
  vscode.workspace.isTrusted &&
  vscode.workspace.getConfiguration('aitoolbelt').get<boolean>(SHARE_SETTING, true);

/** One object per window. It looks at the tabs at each call, so it is never out of date. */
export class SharedFiles implements vscode.Disposable {
  private readonly renames: vscode.Disposable;
  private lastChange: Promise<unknown> = Promise.resolve();
  /** When this window used an id. The stored time can be older, see idOf. */
  private readonly lastUses = new Map<string, number>();
  /** If a file on the disk is an OpenAPI file, for its last known "mtime". */
  private readonly openApiChecks = new Map<string, { mtime: number; isOpenApi: boolean }>();

  /** "usedAddresses": their ids stay, also when there are too many. */
  constructor(
    private readonly state: vscode.Memento,
    private readonly usedAddresses: () => readonly string[],
  ) {
    this.renames = vscode.workspace.onDidRenameFiles(({ files }) => {
      void this.moveIds(files).catch(() => undefined);
    });
  }

  dispose(): void {
    this.renames.dispose();
  }

  /** Reads the tabs now. [] when the setting is off or the window is not trusted. Each file once. */
  async files(kind?: SharedKind): Promise<SharedFile[]> {
    if (!isSharingOn()) {
      return [];
    }
    const environments = await possibleEnvironments();
    const files: SharedFile[] = [];
    for (const uri of tabUris()) {
      const name = nameOf(uri);
      const found = kindOfName(name);
      // The workflows also need the OpenAPI files, because of the files beside them.
      const isWanted = kind === undefined || found === kind || kind === 'workflows';
      if (
        found !== undefined &&
        isWanted &&
        isOnDisk(uri) &&
        canShareName(name) &&
        (await isSafePlace(environments, uri)) &&
        (found !== 'api' || (await this.isOpenApi(uri)))
      ) {
        files.push({ uri, kind: found, isNeighbor: false });
      }
    }
    for (const { uri: api } of files.filter((file) => file.kind === 'api')) {
      const uri = vscode.Uri.parse(stemOf(api.toString()) + NEIGHBOR_EXTENSION);
      if (
        !files.some((file) => isSameUri(file.uri, uri)) &&
        (await isSafePlace(environments, uri))
      ) {
        files.push({ uri, kind: 'workflows', isNeighbor: true });
      }
    }
    return kind === undefined ? files : files.filter((file) => file.kind === kind);
  }

  async isShared(uri: vscode.Uri): Promise<boolean> {
    const kind = kindOfName(nameOf(uri));
    return kind !== undefined && (await this.files(kind)).some((file) => isSameUri(file.uri, uri));
  }

  /**
   * Without a check of the tabs: only for a click of the user on a file that a tool accepted before. Such a
   * file is below "workspace", or it has an id.
   */
  async isKnown(uri: vscode.Uri): Promise<boolean> {
    const environments = await possibleEnvironments();
    const stem = stemOf(uri.toString());
    return (
      (environments.some((folder) => containerPathOf(folder.uri, uri) !== undefined) ||
        Object.values(this.ids()).some((entry) => entry.stem === stem)) &&
      (await isSafePlace(environments, uri))
    );
  }

  /** The path for agents of this environment. Gives an id if one is needed. undefined: not shared. */
  async addressOf(environment: vscode.Uri, uri: vscode.Uri): Promise<string | undefined> {
    if (!(await this.isShared(uri))) {
      return undefined;
    }
    return containerPathOf(environment, uri) ?? toTabAddress(await this.idOf(uri), nameOf(uri));
  }

  /** Only looks up the id, without a check of tabs or the disk. undefined: not a known tab address. */
  uriOf(address: string): vscode.Uri | undefined {
    const parsed = parseTabAddress(address);
    if (parsed === undefined || kindOfName(parsed.name) === undefined) {
      return undefined;
    }
    const stem = this.ids()[parsed.id]?.stem;
    if (stem === undefined) {
      return undefined;
    }
    const uri = vscode.Uri.parse(stem + path.posix.extname(parsed.name));
    return isSameName(nameOf(uri), parsed.name) ? uri : undefined;
  }

  /**
   * The file that an agent names. undefined: not a path for this class, the caller uses its own error.
   * Without "mustBeOpen" the tab can be closed: only for clicks of the user.
   */
  async resolve(
    environment: vscode.Uri,
    filePath: string,
    kind: SharedKind,
    mustBeOpen: boolean,
  ): Promise<Parsed<vscode.Uri> | undefined> {
    if (
      // The errors repeat the path.
      filePath.length > MAX_PATH_LENGTH ||
      hasHiddenCharacters(filePath) ||
      // "The tab is closed" would be wrong then.
      (mustBeOpen && !isSharingOn())
    ) {
      return undefined;
    }
    return parseTabAddress(filePath)
      ? this.resolveAddress(filePath, kind, mustBeOpen)
      : this.resolveInWorkspace(environment, filePath, kind, mustBeOpen);
  }

  private async resolveAddress(
    address: string,
    kind: SharedKind,
    mustBeOpen: boolean,
  ): Promise<Parsed<vscode.Uri>> {
    // After a rename, the id can still have the old place.
    await this.lastChange;
    const uri = this.uriOf(address);
    if (uri === undefined || kindOfName(nameOf(uri)) !== kind) {
      return missing(address);
    }
    if (mustBeOpen) {
      return (await this.isShared(uri))
        ? { ok: true, value: uri }
        : { ok: false, error: closedTabText(address) };
    }
    return (await isSafePlace(await possibleEnvironments(), uri))
      ? { ok: true, value: uri }
      : missing(address);
  }

  private async resolveInWorkspace(
    environment: vscode.Uri,
    containerPath: string,
    kind: SharedKind,
    mustBeOpen: boolean,
  ): Promise<Parsed<vscode.Uri> | undefined> {
    const parts = partsOf(containerPath);
    if (
      parts === undefined ||
      parts[0] === AITOOLS ||
      // Agents can read these files without a tab.
      kind === 'api' ||
      kindOfName(containerPath) !== kind
    ) {
      return undefined;
    }
    if (!mustBeOpen) {
      const uri = vscode.Uri.joinPath(workspaceOf(environment), ...parts);
      return (await isSafePlace([{ uri: environment }], uri))
        ? { ok: true, value: uri }
        : missing(containerPath);
    }
    const wanted = [CONTAINER_WORKSPACE, ...parts].join('/');
    const file = (await this.files(kind)).find(({ uri }) =>
      isSameName(containerPathOf(environment, uri) ?? '', wanted),
    );
    // The same text for a missing file: the answer must not tell if the file exists.
    return file
      ? { ok: true, value: file.uri }
      : { ok: false, error: closedTabText(containerPath) };
  }

  private async isOpenApi(uri: vscode.Uri): Promise<boolean> {
    const key = uri.toString();
    const document = vscode.workspace.textDocuments.find((other) => other.uri.toString() === key);
    if (document) {
      const text = document.getText();
      return Buffer.byteLength(text) <= MAX_OPENAPI_BYTES && looksLikeOpenApi(text);
    }
    try {
      const { type, mtime, size } = await vscode.workspace.fs.stat(uri);
      if (type !== vscode.FileType.File) {
        return false; // The read of a named pipe would never end.
      }
      const known = this.openApiChecks.get(key);
      if (known?.mtime === mtime) {
        return known.isOpenApi;
      }
      const isOpenApi =
        size <= MAX_OPENAPI_BYTES &&
        looksLikeOpenApi(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)));
      this.openApiChecks.set(key, { mtime, isOpenApi });
      return isOpenApi;
    } catch {
      return false; // Deleted, or no rights.
    }
  }

  private ids(): TabIds {
    return readTabIds(this.state.get<unknown>(TAB_IDS_KEY));
  }

  private async idOf(uri: vscode.Uri): Promise<string> {
    return this.inOrder(async () => {
      const used = this.usedAddresses().flatMap((address) => parseTabAddress(address)?.id ?? []);
      const now = Date.now();
      const stored = this.ids();
      const ids = Object.fromEntries(
        Object.entries(stored).map(([id, { stem, at }]) => [
          id,
          { stem, at: Math.max(at, this.lastUses.get(id) ?? 0) },
        ]),
      );
      const given = giveTabId(ids, stemOf(uri.toString()), new Set(used), now);
      this.lastUses.set(given.id, now);
      // Agents ask often. The exact times matter only when an id must go, and then there is a new id.
      const known = stored[given.id];
      if (known === undefined || now - known.at > TAB_ID_WRITE_MS) {
        await this.state.update(TAB_IDS_KEY, given.ids);
      }
      return given.id;
    });
  }

  /**
   * A file moves its id only when it was the last one that uses it: shop.yaml, shop.json and
   * shop.http-workflows have the same. Else the id stays, and the renamed file gets a new one. VS Code sends
   * the event after all files are moved, so files that move together take their id with them.
   */
  private moveIds(
    files: readonly { readonly oldUri: vscode.Uri; readonly newUri: vscode.Uri }[],
  ): Promise<void> {
    return this.inOrder(async () => {
      for (const { oldUri, newUri } of files) {
        const type = (await statType(newUri)) ?? vscode.FileType.Unknown;
        const from = oldUri.toString();
        const to = newUri.toString();
        if ((type & vscode.FileType.Directory) !== 0) {
          await this.state.update(TAB_IDS_KEY, renameStems(this.ids(), from, to, true));
        } else if (
          // Not for shop.md: it has the same stem as shop.yaml.
          kindOfName(nameOf(oldUri)) &&
          kindOfName(nameOf(newUri)) &&
          !(await hasFileOfStem(oldUri))
        ) {
          const ids = renameStems(this.ids(), stemOf(from), stemOf(to), false);
          await this.state.update(TAB_IDS_KEY, ids);
        }
      }
    });
  }

  /** One change after the other, so two calls never lose an id. */
  private inOrder<T>(change: () => Promise<T>): Promise<T> {
    const result = this.lastChange.then(change);
    this.lastChange = result.catch(() => undefined);
    return result;
  }
}

let current: SharedFiles | undefined;

/** Deep functions need the object of the window too. Without it, agents have only their normal files. */
export function setSharedFiles(files: SharedFiles | undefined): void {
  current = files;
}

export function sharedFiles(): SharedFiles | undefined {
  return current;
}

/**
 * For /workspace and /vscode-tabs, without a check of tabs or links. undefined: an unknown id, or
 * another place.
 */
export function uriOfAgentPath(environment: vscode.Uri, filePath: string): vscode.Uri | undefined {
  if (parseTabAddress(filePath)) {
    return current?.uriOf(filePath);
  }
  const parts = partsOf(filePath);
  return parts && vscode.Uri.joinPath(workspaceOf(environment), ...parts);
}
