// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Which OpenAPI files agents know, and where the workflows of an OpenAPI file go. Without an open tab, agents
// use workflows only below .aitools, but OpenAPI files can be anywhere below /workspace.

import path from 'node:path';

import * as vscode from 'vscode';

import { type AgentFileKind, findAgentFiles, resolveAgentFile } from '../environment/agentFiles';
import { AITOOLS_CONTAINER_FOLDER } from '../environment/agentPaths';
import { parseTabAddress } from '../openTabs/address';
import { sharedFiles } from '../openTabs/sharedFiles';
import { toContainerPath } from '../prompts/paths';
import { exists, fileKey } from '../utils/folders';
import { WORKFLOW_FILES } from '../workflows/agent/workflowFiles';
import { readWorkflows } from '../workflows/format';
import { openApiFilesOf } from '../workflows/openApiSource';
import { WORKFLOW_LIMITS } from '../workflows/types';
import { neighborOf } from '../workflows/workflowService';
import { draftFiles, givenWorkflowPaths, openedFiles, rememberWorkflowPath } from './apiState';
import { readInside } from './realFiles';

const API_FILES: readonly AgentFileKind[] = ['.yaml', '.yml', '.json'].map((extension) => ({
  extension,
  firstFolder: 'api',
  maxFiles: 200,
  noun: 'OpenAPI files',
}));
/** When also all names of the folders are the same, the name gets a number. */
const MAX_NUMBER = 20;

export const workspaceOf = (environment: vscode.Uri): vscode.Uri =>
  vscode.Uri.joinPath(environment, 'workspace');
export const uriOfContainerPath = (environment: vscode.Uri, containerPath: string): vscode.Uri =>
  vscode.Uri.joinPath(environment, ...containerPath.split('/'));

/**
 * The files in .aitools, then the ones that the user opened in the API client, then the open tabs, each
 * once. "isTab": only there because of its tab.
 */
export async function* knownApiFiles(
  state: vscode.Memento,
  environment: vscode.Uri,
): AsyncGenerator<{ uri: vscode.Uri; containerPath: string; isTab: boolean }> {
  const seen = new Set<string>();
  for (const kind of API_FILES) {
    for (const file of await findAgentFiles(environment, kind)) {
      seen.add(await fileKey(file.uri));
      yield { ...file, isTab: false };
    }
  }
  for (const text of [...openedFiles(state), ...draftFiles(state)]) {
    const uri = vscode.Uri.parse(text);
    const containerPath =
      uri.scheme === environment.scheme && uri.authority === environment.authority
        ? toContainerPath(uri.fsPath, workspaceOf(environment).fsPath)
        : undefined;
    const key = await fileKey(uri);
    if (containerPath !== undefined && !seen.has(key)) {
      seen.add(key);
      yield { uri, containerPath, isTab: false };
    }
  }
  const shared = sharedFiles();
  for (const { uri } of (await shared?.files('api')) ?? []) {
    const key = await fileKey(uri);
    const containerPath = seen.has(key) ? undefined : await shared?.addressOf(environment, uri);
    if (containerPath !== undefined) {
      seen.add(key);
      yield { uri, containerPath, isTab: true };
    }
  }
}

interface WorkflowPlace {
  uri: vscode.Uri;
  containerPath: string;
  /** Keys of the OpenAPI files that it can belong to. */
  openApi: string[];
  /** The file names its OpenAPI file. Else only the names of the files are the same. */
  hasLink: boolean;
  /** Of its workflows, each in one line. */
  titles: string[];
}

/** The workflow files below .aitools, with the OpenAPI files that they belong to. */
export async function workflowPlaces(
  environment: vscode.Uri,
  kind: AgentFileKind = WORKFLOW_FILES,
): Promise<WorkflowPlace[]> {
  const places: WorkflowPlace[] = [];
  for (const { uri, containerPath } of await findAgentFiles(environment, kind)) {
    const read = await readInside(workspaceOf(environment), uri, WORKFLOW_LIMITS.fileBytes).catch(
      () => undefined,
    );
    const workflows = read?.status === 'read' ? readWorkflows(read.text) : undefined;
    const file = workflows?.ok ? workflows.file : undefined;
    const link = file?.openapi;
    places.push({
      uri,
      containerPath,
      openApi: await Promise.all(openApiFilesOf(uri, link).map(fileKey)),
      hasLink: link !== undefined,
      titles: file?.workflows.map(({ title }) => title) ?? [],
    });
  }
  return places;
}

/** The place that the API client uses too. For a tab address, an address with the same id. */
const besideOf = (containerPath: string): string => neighborOf(vscode.Uri.file(containerPath)).path;

/**
 * The place in .aitools/api. Level 0 has the name of the file, each level more has one more folder:
 * openapi, shop-openapi, backend-shop-openapi. After the last folder come numbers.
 */
function placeInApi(containerPath: string, level: number): string {
  const { dir, name, ext } = path.posix.parse(besideOf(containerPath));
  const folders = dir.split('/').filter((folder) => folder !== '');
  const number = level - folders.length;
  const parts = [
    ...(level === 0 ? [] : folders.slice(-level)),
    name,
    ...(number > 0 ? [String(number + 1)] : []),
  ];
  return AITOOLS_CONTAINER_FOLDER + '/api/' + parts.join('-') + ext;
}

/** Some systems ignore the case of names. */
const isSamePlace = (one: string, other: string): boolean =>
  one.toLowerCase() === other.toLowerCase();

/** The last choice of a path in each state. */
const lastChoices = new WeakMap<vscode.Memento, Promise<unknown>>();

/** One after the other: agents send calls together, and two files must not get the same path. */
function inOrder<T>(state: vscode.Memento, choose: () => Promise<T>): Promise<T> {
  const last = lastChoices.get(state) ?? Promise.resolve();
  const choice = last.then(choose, choose);
  lastChoices.set(state, choice);
  return choice;
}

/** Finds the paths for the workflows of several OpenAPI files. The files are read only once. */
export async function workflowsPathFinder(
  state: vscode.Memento,
  environment: vscode.Uri,
): Promise<(containerPath: string) => Promise<string>> {
  const places = await workflowPlaces(environment);
  const known: string[] = [];
  for await (const { uri, containerPath } of knownApiFiles(state, environment)) {
    // The workflows of a file with a tab address never go to .aitools/api, so it takes no name there.
    if (!parseTabAddress(containerPath) && (await exists(uri))) {
      known.push(containerPath);
    }
  }
  const isUsable = async (place: string): Promise<boolean> =>
    (await resolveAgentFile(environment, place, WORKFLOW_FILES, true)).ok;
  const isInAitools = (containerPath: string): boolean =>
    containerPath.startsWith(AITOOLS_CONTAINER_FOLDER + '/');

  const choose = async (containerPath: string): Promise<string> => {
    const uri = uriOfContainerPath(environment, containerPath);
    const key = await fileKey(uri);
    const given = givenWorkflowPaths(state);
    const givenPlace = given.get(uri.toString());
    const beside = besideOf(containerPath);

    const own = places
      .filter(({ openApi }) => openApi.includes(key))
      .map((place) => place.containerPath);
    const [firstOwn] = own;
    if (firstOwn !== undefined) {
      const isOwn = (place: string | undefined): place is string =>
        place !== undefined && own.includes(place);
      return [givenPlace, beside].find(isOwn) ?? firstOwn;
    }

    const linksToOther = (place: string): boolean =>
      places.some((file) => file.hasLink && isSamePlace(file.containerPath, place));
    if (isInAitools(containerPath) && !linksToOther(beside) && (await isUsable(beside))) {
      return beside;
    }
    const isBesideOther = (place: string): boolean =>
      known.some(
        (other) =>
          other !== containerPath && isInAitools(other) && isSamePlace(besideOf(other), place),
      );
    if (givenPlace !== undefined && !linksToOther(givenPlace) && !isBesideOther(givenPlace)) {
      return givenPlace;
    }
    const open = await sharedFiles()?.resolve(environment, beside, 'workflows', true);
    if (open?.ok && (await exists(open.value))) {
      // Also after the tab closes.
      await rememberWorkflowPath(state, uri.toString(), beside);
      return beside;
    }
    const inEnvironment = environment.toString() + '/';
    const isGivenToOther = (place: string): boolean =>
      [...given].some(
        ([file, other]) =>
          file !== uri.toString() && file.startsWith(inEnvironment) && isSamePlace(other, place),
      );
    // Both files get another name then, so the order of the files does not matter.
    const isWantedByOther = (place: string, level: number): boolean =>
      known.some(
        (other) =>
          other !== containerPath &&
          isSamePlace(isInAitools(other) ? besideOf(other) : placeInApi(other, level), place),
      );
    const levels = containerPath.split('/').length + MAX_NUMBER;
    for (let level = 0; level < levels; level++) {
      const place = placeInApi(containerPath, level);
      if (
        !linksToOther(place) &&
        !isGivenToOther(place) &&
        !isWantedByOther(place, level) &&
        (await isUsable(place))
      ) {
        // An agent can use the path at any time, so it must not change later.
        await rememberWorkflowPath(state, uri.toString(), place);
        return place;
      }
    }
    return placeInApi(containerPath, levels);
  };
  return async (containerPath) =>
    parseTabAddress(containerPath)
      ? besideOf(containerPath)
      : inOrder(state, () => choose(containerPath));
}

/**
 * The container path of the workflow file for an OpenAPI file: the file that already links to it, else
 * the place beside it (in .aitools, or when a file is there and shared by a tab), else a free name in
 * .aitools/api. For a tab address, always the place beside it. The file can be missing.
 */
export async function workflowsPathOf(
  state: vscode.Memento,
  environment: vscode.Uri,
  containerPath: string,
): Promise<string> {
  return (await workflowsPathFinder(state, environment))(containerPath);
}
