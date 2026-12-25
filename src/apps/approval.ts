// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Approval of apps by the user. The approval belongs to one app URI and one content hash,
// so a changed app must be approved again. Pure: the caller reads and writes globalState.

export const APPROVALS_KEY = 'aitoolbelt.apps.approved';

/** Most approvals we keep. The oldest ones are dropped first. */
export const MAX_APPROVALS = 500;

export interface Approval {
  hash: string;
  at: number;
}

/** Key: app URI as string. */
export type Approvals = Record<string, Approval>;

const HASH_PATTERN = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the stored value. It may be anything, so only valid entries are kept. */
export function readApprovals(value: unknown): Approvals {
  const result: Approvals = {};
  if (!isRecord(value)) {
    return result;
  }
  for (const [uri, entry] of Object.entries(value)) {
    // "__proto__" would change the prototype of the result, so it is never a valid app URI.
    if (uri === '__proto__' || !isRecord(entry)) {
      continue;
    }
    const { hash, at } = entry;
    if (
      typeof hash === 'string' &&
      HASH_PATTERN.test(hash) &&
      typeof at === 'number' &&
      Number.isFinite(at)
    ) {
      result[uri] = { hash, at };
    }
  }
  return result;
}

export function isApproved(approvals: Approvals, appUri: string, hash: string): boolean {
  return Object.hasOwn(approvals, appUri) && approvals[appUri]?.hash === hash;
}

/** Returns a new object. Replacing an app does not count twice. */
export function withApproval(
  approvals: Approvals,
  appUri: string,
  hash: string,
  now: number,
): Approvals {
  const entries = Object.entries(approvals).filter(([uri]) => uri !== appUri);
  entries.push([appUri, { hash, at: now }]);
  if (entries.length > MAX_APPROVALS) {
    entries.sort((a, b) => a[1].at - b[1].at);
    entries.splice(0, entries.length - MAX_APPROVALS);
  }
  return Object.fromEntries(entries);
}
