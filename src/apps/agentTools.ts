// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The MCP tools of AI apps for agents: vscode_get_app_documentation, vscode_submit_app and
// vscode_get_app_review. Every tool answers at once: mcp.js waits at most 30 seconds, and the
// agent must never wait in a loop (CLAUDE.md "No endless loops").
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import * as vscode from 'vscode';

import type { CallResponse } from '../bridge/protocol';
import { parseGetAppReviewArgs, parseSubmitAppArgs } from '../bridge/tools';
import type { AppFile } from './appFiles';
import { AppFilesError } from './appFiles';
import documentation from './appDocumentation.md';
import { APP_MANIFEST, appNameOf, parseManifest } from './manifest';
import {
  MAX_REVIEW_ROUNDS,
  REVIEW_MAX_AGE_MS,
  REVIEWS_KEY,
  pruneReviews,
  readReviews,
  readStatus,
  submitRound,
  type Review,
  type Reviews,
} from './reviewStore';
import {
  SubmissionError,
  resolveSubmittedFolder,
  snapshotFolder,
  snapshotSubmissionAt,
} from './submission';

/** Folder of the review snapshots below globalStorageUri: reviews/<id>/<round>/. */
const REVIEWS_FOLDER = 'reviews';

const submitted = new vscode.EventEmitter<{ review: Review; environment: vscode.Uri }>();

const closedByLimit = new vscode.EventEmitter<{ review: Review; environment: vscode.Uri }>();

/**
 * Fires when the round limit closes a review (rejected and blocked). The review UI tells the
 * user and can allow new submissions with `unblock`.
 */
export function onDidCloseReview(
  listener: (review: Review, environment: vscode.Uri) => void,
): vscode.Disposable {
  return closedByLimit.event(({ review, environment }) => {
    listener(review, environment);
  });
}

/** Fires after each accepted submit. The review UI (notification, panel) listens here. */
export function onDidSubmitApp(
  listener: (review: Review, environment: vscode.Uri) => void,
): vscode.Disposable {
  return submitted.event(({ review, environment }) => {
    listener(review, environment);
  });
}

// Changes of the reviews run one after the other, so two calls never lose an update.
let queue: Promise<unknown> = Promise.resolve();

function serialized<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

/** The stored reviews of this workspace. */
export function getReviews(context: vscode.ExtensionContext): Reviews {
  return readReviews(context.workspaceState.get<unknown>(REVIEWS_KEY));
}

/** Changes the stored reviews (one change at a time). */
export function updateReviews(
  context: vscode.ExtensionContext,
  change: (reviews: Reviews) => Reviews,
): Promise<Reviews> {
  return serialized(async () => {
    const next = change(getReviews(context));
    await context.workspaceState.update(REVIEWS_KEY, next);
    return next;
  });
}

/** The snapshot folder of one round of a review. */
export function reviewRoundUri(
  context: vscode.ExtensionContext,
  id: string,
  round: number,
): vscode.Uri {
  return vscode.Uri.joinPath(context.globalStorageUri, REVIEWS_FOLDER, id, String(round));
}

/**
 * Copies the submitted app folder (a container path below /workspace) to `dest`.
 * Symbolic links are resolved first and must stay inside `<environment>/workspace`; links in
 * the app and node_modules are not copied (see readAppFiles).
 */
export async function snapshotSubmission(
  environment: vscode.Uri,
  containerPath: string,
  dest: string,
): Promise<AppFile[]> {
  checkScheme(environment);
  return snapshotSubmissionAt(environment.fsPath, containerPath, dest);
}

function checkScheme(environment: vscode.Uri): void {
  // The extension runs where the files are (extension kind "workspace"), so fsPath works also
  // in remote windows.
  if (!['file', 'vscode-remote'].includes(environment.scheme)) {
    throw new SubmissionError('This window does not support apps from the container.');
  }
}

function fail(text: string): CallResponse {
  return { isError: true, text };
}

/** Tool "vscode_get_app_documentation". */
export function getAppDocumentationTool(): CallResponse {
  return { isError: false, text: documentation };
}

function submitErrorText(error: unknown, containerPath: string): string {
  if (error instanceof SubmissionError) {
    return error.message;
  }
  if (error instanceof AppFilesError) {
    return `The app in ${containerPath} cannot be submitted: ${error.message}`;
  }
  return `The app in ${containerPath} cannot be submitted: ${error instanceof Error ? error.message : String(error)}`;
}

/** Tool "vscode_submit_app": stores a snapshot and a review round. Never waits for the user. */
export async function submitAppTool(
  context: vscode.ExtensionContext,
  environment: vscode.Uri,
  rawArgs: Record<string, unknown>,
): Promise<CallResponse> {
  const parsed = parseSubmitAppArgs(rawArgs);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  const args = parsed.value;

  return serialized(async () => {
    // The app name is the name of the real folder: a link must not give the app another name.
    let folder: string;
    try {
      checkScheme(environment);
      folder = await resolveSubmittedFolder(environment.fsPath, args.path);
    } catch (error) {
      return fail(submitErrorText(error, args.path));
    }
    const appName = appNameOf(path.basename(folder));
    const before = getReviews(context);
    const result = submitRound(
      before,
      environment.toString(),
      appName,
      args.message,
      Date.now(),
      randomUUID,
    );
    if ('error' in result) {
      if (result.reviews !== before) {
        await context.workspaceState.update(REVIEWS_KEY, result.reviews);
      }
      if (result.closed) {
        closedByLimit.fire({ review: result.closed, environment });
      }
      return fail(result.error);
    }
    const { review } = result;
    const dest = reviewRoundUri(context, review.id, review.round).fsPath;
    let files: AppFile[];
    try {
      files = await snapshotFolder(folder, dest);
    } catch (error) {
      await fs.rm(dest, { recursive: true, force: true }).catch(() => undefined);
      return fail(submitErrorText(error, args.path));
    }
    // A broken .manifest is an error of the agent: tell it now, not after the review.
    const manifest = files.find((file) => file.path === APP_MANIFEST);
    if (manifest) {
      const checked = parseManifest(new TextDecoder().decode(manifest.bytes));
      if (!checked.ok) {
        await fs.rm(dest, { recursive: true, force: true }).catch(() => undefined);
        return fail(`The app in ${args.path} cannot be submitted: ${checked.error}`);
      }
    }
    await context.workspaceState.update(REVIEWS_KEY, result.reviews);
    submitted.fire({ review, environment });
    return {
      isError: false,
      text: [
        `The app "${appName}" was sent to the user for review.`,
        `Review id: ${review.id}. Round: ${String(review.round)} of at most ${String(MAX_REVIEW_ROUNDS)}.`,
        `VS Code copied ${String(files.length)} files; later changes are not part of this round.`,
        'The user reviews the app in VS Code. Do not call any tool to wait.',
        'Do not submit again before the result is there. The result comes into your terminal.',
      ].join(' '),
    };
  });
}

/** Tool "vscode_get_app_review". Only reviews of the calling environment are found. */
export async function getAppReviewTool(
  context: vscode.ExtensionContext,
  environment: vscode.Uri,
  rawArgs: Record<string, unknown>,
): Promise<CallResponse> {
  const parsed = parseGetAppReviewArgs(rawArgs);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  const { reviewId } = parsed.value;
  return serialized(async () => {
    const reviews = getReviews(context);
    // A review of another environment is not shown: answer as if it does not exist.
    const own = reviews[reviewId]?.environment === environment.toString() ? reviews : {};
    const status = readStatus(own, reviewId);
    if (own === reviews) {
      await context.workspaceState.update(REVIEWS_KEY, status.reviews);
    }
    return { isError: status.isError, text: status.text };
  });
}

/**
 * Removes reviews that are older than 7 days, with their snapshot folders. Runs on activation.
 * globalStorageUri is shared by all workspaces, but the reviews are stored per workspace: a
 * folder of an unknown review is removed only when it was not changed for 14 days (then its
 * review is old enough to be removed in its own workspace, too).
 */
export async function pruneReviewStore(context: vscode.ExtensionContext): Promise<void> {
  const now = Date.now();
  const before = getReviews(context);
  const after = await updateReviews(context, (current) => pruneReviews(current, now));
  const root = vscode.Uri.joinPath(context.globalStorageUri, REVIEWS_FOLDER).fsPath;
  let names: string[];
  try {
    names = await fs.readdir(root);
  } catch {
    return; // No reviews yet.
  }
  for (const name of names) {
    if (Object.hasOwn(after, name)) {
      continue;
    }
    const folder = path.join(root, name);
    try {
      const removedHere = Object.hasOwn(before, name);
      // Twice the time: a review of another workspace can be decided later than its last round.
      if (removedHere || now - (await fs.stat(folder)).mtimeMs > 2 * REVIEW_MAX_AGE_MS) {
        await fs.rm(folder, { recursive: true, force: true });
      }
    } catch {
      // Gone already, or not readable: the next start tries again.
    }
  }
}
