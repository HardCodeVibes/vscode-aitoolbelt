// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The workflows that the user approved, in "workspaceState". The review opens for all others before
// their first run: a workflow can come from Git or from an AI agent. Has no secret values.

import { createHash } from 'node:crypto';

import type * as vscode from 'vscode';

import { hostOf } from '../api/build';
import { isData } from '../api/data';
import { coveredServer } from './hosts';
import type { Workflow } from './types';

export { workflowHash } from './revision';

/** "newHost": the same workflow, but it would call a host that the user did not see. */
export type ApprovalState = 'approved' | 'new' | 'changed' | 'newHost';

export interface Approval {
  /** The result of "workflowHash". */
  hash: string;
  /**
   * One set for each server that the user approved for this hash. Hosts are only stored as hashes: a
   * host can be a value of an .env file.
   */
  hostSets: string[][];
  workflow: Workflow;
  /**
   * The server of the file that the user approved last. The hash has it only while the workflow can use
   * it, but it still counts when a change of the user uses it again.
   */
  server?: string;
  /**
   * A change of the user made the workflow use the server of the file, and the user never reviewed this
   * server. The state is "changed" until the review.
   */
  isServerNew?: true;
}

interface Entry extends Approval {
  file: string;
  id: string;
}

const KEY = 'aitoolbelt.workflowApprovals';
const MAX_APPROVALS = 200;

function isEntry(value: unknown): value is Entry {
  return (
    isData(value) &&
    ['file', 'id', 'hash'].every((key) => typeof value[key] === 'string') &&
    Array.isArray(value['hostSets']) &&
    value['hostSets'].every(Array.isArray) &&
    isData(value['workflow']) &&
    ['string', 'undefined'].includes(typeof value['server']) &&
    [true, undefined].includes(value['isServerNew'] as true | undefined)
  );
}

const hostHash = (host: string): string => createHash('sha256').update(hostOf(host)).digest('hex');

export function newApproval(
  hash: string,
  hosts: readonly string[],
  workflow: Workflow,
  server?: string,
): Approval {
  return {
    hash,
    hostSets: [hosts.map(hostHash)],
    workflow,
    ...(server === undefined ? {} : { server }),
  };
}

/**
 * The approval of a workflow after a change of the user. "hosts" are the ones before and after the
 * change, both with the server of the view. A host that the change brings in counts only for a server
 * that was approved: for another one, the review still opens.
 */
export function changedApproval(
  last: Approval,
  hosts: { before: readonly string[]; after: readonly string[] },
  hash: string,
  workflow: Workflow,
  server?: string,
): Approval {
  const before = hosts.before.map(hostHash);
  const added = hosts.after.map(hostHash).filter((host) => !before.includes(host));
  const hostSets = last.hostSets.map((set) =>
    before.every((host) => set.includes(host)) ? [...new Set([...set, ...added])] : set,
  );
  return { ...newApproval(hash, [], workflow, server), hostSets };
}

/**
 * "fileKey" is the result of fileKey() in utils/folders.ts. "hosts" are the real ones of
 * hostsOfWorkflow(), with a server whose placeholders are filled in: "${BASE_URL:dotenv}" gives no
 * host, so a check with the real server says "newHost" later. The approval, the check and the run must
 * use the same filled in server.
 */
export class Approvals {
  constructor(private readonly state: vscode.Memento) {}

  check(fileKey: string, id: string, hash: string, hosts: readonly string[]): ApprovalState {
    const entry = this.entry(fileKey, id);
    if (!entry) {
      return 'new';
    }
    if (entry.hash !== hash || entry.isServerNew) {
      return 'changed';
    }
    return this.newHosts(fileKey, id, hosts).length === 0 ? 'approved' : 'newHost';
  }

  /** The hosts that the user did not approve, for the marks in the review. */
  newHosts(fileKey: string, id: string, hosts: readonly string[]): string[] {
    const missing = (this.entry(fileKey, id)?.hostSets ?? []).map((set) =>
      hosts.filter((host) => !set.includes(hostHash(host))),
    );
    // The set of the server that is the nearest one.
    return missing.sort((a, b) => a.length - b.length)[0] ?? [...hosts];
  }

  /** The user approved the workflow. Other approved servers of the same hash stay. */
  approve(
    fileKey: string,
    id: string,
    hash: string,
    hosts: readonly string[],
    workflow: Workflow,
    server?: string,
  ): Promise<void> {
    const approval = newApproval(hash, hosts, workflow, server);
    const last = this.find(fileKey, id, hash)?.hostSets ?? [];
    const isKnown = this.check(fileKey, id, hash, hosts) === 'approved';
    const hostSets = isKnown ? last : [...last, ...approval.hostSets];
    return this.store(fileKey, new Map([[id, { ...approval, hostSets }]]));
  }

  /** Sets the approval of each id, or deletes it with "undefined". */
  async store(fileKey: string, changes: ReadonlyMap<string, Approval | undefined>): Promise<void> {
    if (changes.size === 0) {
      return;
    }
    // No "await" between the read and the update, so two calls at the same time are both stored.
    const entries = this.entries().filter(({ file, id }) => file !== fileKey || !changes.has(id));
    for (const [id, approval] of changes) {
      if (approval) {
        entries.push({ file: fileKey, id, ...approval });
      }
    }
    await this.state.update(KEY, entries.slice(-MAX_APPROVALS));
  }

  /** The approval of exactly this content. */
  find(fileKey: string, id: string, hash: string): Approval | undefined {
    const entry = this.entry(fileKey, id);
    if (entry?.hash !== hash) {
      return undefined;
    }
    const { hostSets, workflow, server, isServerNew } = entry;
    return {
      ...{ hash, hostSets, workflow },
      ...(server === undefined ? {} : { server }),
      ...(isServerNew ? { isServerNew } : {}),
    };
  }

  /** The workflow as the user approved it last, for the comparison. */
  approved(fileKey: string, id: string): Workflow | undefined {
    return this.entry(fileKey, id)?.workflow;
  }

  /** The server of the file that belongs to "approved". */
  approvedServer(fileKey: string, id: string): string | undefined {
    const entry = this.entry(fileKey, id);
    return entry && coveredServer(entry.workflow, entry.server);
  }

  /** Of exactly this content: see "isServerNew" of Approval. */
  isServerNew(fileKey: string, id: string, hash: string): boolean {
    return this.find(fileKey, id, hash)?.isServerNew === true;
  }

  /** The ids that have an approval in this file. */
  idsOf(fileKey: string): string[] {
    return this.entries()
      .filter(({ file }) => file === fileKey)
      .map(({ id }) => id);
  }

  private entry(fileKey: string, id: string): Entry | undefined {
    return this.entries().find((entry) => entry.file === fileKey && entry.id === id);
  }

  /** The oldest one first. */
  private entries(): Entry[] {
    const value = this.state.get<unknown>(KEY);
    return Array.isArray(value) ? value.filter(isEntry) : [];
  }
}
