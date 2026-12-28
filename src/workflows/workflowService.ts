// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The only code that writes workflow files. "SavedDocuments" changes the TextDocument and saves it.
// It also keeps the approval of a workflow that the user changes in the view.

import * as path from 'node:path';

import * as vscode from 'vscode';

import type { Data } from '../api/data';
import { fileKey, isOnDisk, writeNewFile } from '../utils/folders';
import {
  asInDocument,
  type DiskText,
  documentProblem,
  hashOfText,
  hasSameContent,
  remember,
  SavedDocuments,
  type UndoProblem,
  withoutCr,
} from '../utils/savedDocuments';
import type { SaveOutcome } from '../utils/saveOutcome';
import { agentPlaceOf } from './agent/workflowFiles';
import { type Approval, type Approvals, changedApproval, newApproval } from './approval';
import { type ReadWorkflows, readWorkflows } from './format';
import { canUseServer, coveredServer, hostsOfWorkflow } from './hosts';
import { applySuggestion, changeWorkflows, problemLine } from './operations';
import { baseRevision, workflowHash } from './revision';
import {
  type FileProblem,
  WORKFLOW_LIMITS,
  type WorkflowFile,
  type WorkflowOperation,
} from './types';

export type WorkflowState =
  | {
      ok: true;
      file: WorkflowFile;
      /** The data of the file, for "workflowHash" and the revisions. */
      raw: Data;
      text: string;
    }
  | {
      ok: false;
      reason: 'missing' | 'broken' | 'typing' | 'large' | 'untrusted';
      problem?: FileProblem;
    };

/**
 * "text" is the text of the file now. "scripts" are the ids of the scripts that still name the old id
 * of a renamed step. "stale": the part has changed since the view got it. Nothing was written, and the
 * view must keep the text that the user typed.
 */
export type WorkflowChange =
  { ok: true; text: string; scripts?: string[] } | { ok: false; message: string; stale?: true };

type ReadFile = Extract<ReadWorkflows, { ok: true }>;

/** One change of a file. */
interface FileChange {
  /** The new text, or why there is none. "before" is '' when the file is missing. */
  change: (before: string, isMissing: boolean) => WorkflowChange;
  /** What changes in the approvals, if the save works. */
  approvals: (key: string, before: string, after: string) => Map<string, Approval | undefined>;
  /** Makes the folder of a new file. Only where agents can write: it follows no link. */
  createFolder?: () => Promise<unknown>;
}

export const WORKFLOWS_EXTENSION = '.http-workflows';
const FILE_MB = WORKFLOW_LIMITS.fileBytes / (1024 * 1024);

export function isWorkflowsFile(name: string): boolean {
  return name.toLowerCase().endsWith(WORKFLOWS_EXTENSION);
}

/** "shop-api.yaml" has its workflows in "shop-api.http-workflows". */
export function neighborOf(openApiUri: vscode.Uri): vscode.Uri {
  const { name } = path.posix.parse(openApiUri.path);
  return vscode.Uri.joinPath(openApiUri, '..', name + WORKFLOWS_EXTENSION);
}

function isSameFile(text: string, other: string): boolean {
  return hasSameContent(text, other, (content) => {
    const read = readWorkflows(content);
    return read.ok ? read.raw : undefined;
  });
}

const refused = (message: string): WorkflowChange => ({ ok: false, message });

const stale = (): WorkflowChange => ({
  ok: false,
  stale: true,
  message: vscode.l10n.t('This part has changed in the file. Nothing was written.'),
});

const notSaved = (): string =>
  vscode.l10n.t('The workflows could not be saved. Nothing was written.');
const changedOnDisk = (): string =>
  vscode.l10n.t('The file has just changed on disk. Nothing was written. Try again.');
const untrusted = (): string =>
  vscode.l10n.t('Nothing was written, because you did not trust this folder.');
const wrongEncoding = (): string =>
  vscode.l10n.t('The file does not have the encoding UTF-8. Nothing was written.');
const tooLarge = (): string =>
  vscode.l10n.t('The file would be larger than {0} MB. Nothing was written.', FILE_MB);

function saveError(outcome: Exclude<SaveOutcome, 'saved'>): string {
  switch (outcome) {
    case 'notSaved':
      return notSaved();
    case 'needsRevert':
      return vscode.l10n.t(
        'The workflows could not be saved. Open the file as JSON and run "File: Revert File". Then try again.',
      );
    case 'changedOnDisk':
      return changedOnDisk();
    case 'stillUnsaved':
      return vscode.l10n.t(
        'The workflows could not be saved. The file has unsaved changes. Save or undo them.',
      );
    case 'mixed':
      return vscode.l10n.t('The file was changed at the same time. Check its text.');
    case 'unclear':
      return vscode.l10n.t(
        'The file cannot be read now, so it is not clear if it has this change. Check its text.',
      );
  }
}

function diskError(reason: Extract<DiskText, { ok: false }>['reason']): string {
  switch (reason) {
    case 'missing':
      return vscode.l10n.t('The file does not exist.');
    case 'large':
      return vscode.l10n.t('The file is larger than {0} MB. Nothing was written.', FILE_MB);
    case 'unreadable':
      return vscode.l10n.t('The file cannot be read. Nothing was written.');
    case 'noUtf8':
      return wrongEncoding();
  }
}

function undoWarning(problem: UndoProblem): string {
  switch (problem) {
    case 'untrusted':
      return vscode.l10n.t('The workflows were not saved, because you did not trust this folder.');
    case 'changedOnDisk':
      return vscode.l10n.t('The workflows were not saved, because their file has changed on disk.');
    case 'invalid':
      return vscode.l10n.t(
        'The workflows were not saved, because the text is not a valid workflow file now.',
      );
    case 'encoding':
      return vscode.l10n.t('The workflows were not saved, because the encoding is not UTF-8.');
    case 'large':
      return vscode.l10n.t(
        'The workflows were not saved, because the file would be larger than {0} MB.',
        FILE_MB,
      );
    case 'notSaved':
      return vscode.l10n.t('The workflows could not be saved. They have unsaved changes.');
    case 'changed':
      return vscode.l10n.t('The workflows were changed during the save. Check their text.');
  }
}

/** The texts of a FileProblem are English details, like the ones of "readWorkflows". */
const broken = (message: string): WorkflowState => ({
  ok: false,
  reason: 'broken',
  problem: { message },
});

function diskState(reason: Extract<DiskText, { ok: false }>['reason']): WorkflowState {
  switch (reason) {
    case 'missing':
    case 'large':
      return { ok: false, reason };
    case 'unreadable':
      return broken('The file cannot be read.');
    case 'noUtf8':
      return broken('The file is not valid UTF-8.');
  }
}

/**
 * "from" is the workflow whose approval counts before the change, and "to" is the one that gets it.
 * Without "from", the user made the workflow. Without "to", it is deleted.
 */
function approvalMove(
  operation: WorkflowOperation,
  before: ReadFile,
  after: ReadFile,
): { from?: string; to?: string | undefined; isCopy?: true } {
  switch (operation.op) {
    case 'addWorkflow':
      return { to: operation.workflow.id };
    case 'updateWorkflow':
      return { from: operation.id, to: operation.change.id ?? operation.id };
    case 'copyWorkflow': {
      const known = new Set(before.file.workflows.map(({ id }) => id));
      const to = after.file.workflows.find(({ id }) => !known.has(id))?.id;
      return { from: operation.id, to, isCopy: true };
    }
    case 'deleteWorkflow':
      return { from: operation.id };
    default:
      return { from: operation.workflow, to: operation.workflow };
  }
}

function partsOf({ file, raw }: ReadFile, id: string, server: string | undefined) {
  const workflow = file.workflows.find((item) => item.id === id);
  return (
    workflow && {
      workflow,
      hash: workflowHash(workflow, raw),
      hosts: hostsOfWorkflow(workflow, server).hosts,
      fileServer: coveredServer(workflow, file.server),
    }
  );
}

const textKey = (key: string, text: string): string => `${hashOfText(text)} ${key}`;

export class WorkflowService extends SavedDocuments {
  /**
   * The approvals that belong to a text of a file, for undo and redo. Only for this session, and only
   * texts before and after a change of the user. The newest state of a text counts, so a text that an
   * agent wrote again has no approval.
   */
  private readonly texts = new Map<string, ReadonlyMap<string, Omit<Approval, 'workflow'>>>();

  constructor(private readonly approvals: Approvals) {
    super({
      isOurs: ({ path: name }) => isWorkflowsFile(name),
      isSame: isSameFile,
      isValid: (text) => readWorkflows(text).ok,
      maxBytes: WORKFLOW_LIMITS.fileBytes,
      undoWarning,
    });
  }

  /** After a change of a document, call it so that "saveUndo" knows it. */
  read(uri: vscode.Uri): Promise<WorkflowState> {
    return this.inOrder(uri, async (key): Promise<WorkflowState> => {
      if (!vscode.workspace.isTrusted) {
        return { ok: false, reason: 'untrusted' };
      }
      const documents = await this.openDocuments(key);
      const disk = await this.readDisk(uri);
      if (!disk.ok) {
        return diskState(disk.reason);
      }
      this.rememberSame(documents, disk.text);
      const problem = documentProblem(documents, disk.text);
      if (problem !== undefined) {
        return problem === 'typing'
          ? { ok: false, reason: 'typing' }
          : broken('The file is open with another encoding than UTF-8.');
      }
      const read = readWorkflows(disk.text);
      return read.ok
        ? { ...read, text: disk.text }
        : { ok: false, reason: 'broken', problem: read.problem };
    }).catch(() => broken('The file cannot be read.'));
  }

  /**
   * One change of the user in the view. Creates the file for the first workflow. An approved workflow
   * stays approved, a new one of the user is approved, and all others stay as they are.
   *
   * "server" is the server that the view uses: its placeholders must be filled in with their values.
   * With "${BASE_URL:dotenv}" as host, the host is not stored, and the review asks for it before the
   * next run.
   *
   * "base" is the revision of the part that the view showed when the user changed it: see
   * "baseRevision". Only an operation that adds something needs none.
   */
  apply(
    uri: vscode.Uri,
    operation: WorkflowOperation,
    server: string | undefined,
    base: string | undefined,
  ): Promise<WorkflowChange> {
    return this.changeFile(uri, () => ({
      change: (before, isMissing) => {
        if (isMissing && operation.op !== 'addWorkflow') {
          return refused(diskError('missing'));
        }
        const old = readWorkflows(before);
        if (!old.ok) {
          return refused(old.problem.message);
        }
        const revision = baseRevision(old.raw, operation);
        if (revision !== null && (revision === undefined || revision !== base)) {
          return stale();
        }
        return changeWorkflows(before, operation);
      },
      approvals: (key, before, after) =>
        before === after ? new Map() : this.approvalsAfter(key, operation, before, after, server),
    }));
  }

  /**
   * The user saves a workflow that an agent suggested. Only for the files that agents can use. The
   * approval covers exactly this content and these hosts, and all other workflows stay as they are.
   *
   * "base" is the revision of the workflow that the user compared it with, or null for a new workflow.
   * "openapi" is the link of a new file: a file that is there keeps its own. "fileServer" is the server of
   * the file that the user saw, see ReviewTarget. If the workflow or this server has changed since then,
   * nothing is written, and the answer is "stale".
   */
  saveSuggestion(
    uri: vscode.Uri,
    workflow: Data,
    base: string | null,
    hosts: readonly string[],
    openapi?: string,
    fileServer?: string,
  ): Promise<WorkflowChange> {
    /** The workflow in the text after the change. */
    const savedIn = (text: string) => {
      const file = readWorkflows(text);
      return file.ok ? partsOf(file, String(workflow['id']), undefined) : undefined;
    };
    return this.changeFile(uri, async () => {
      // The user clicked, so the tab can be closed by now.
      const place = await agentPlaceOf(uri, false);
      return (
        place && {
          createFolder: place.createFolder,
          change: (before) => {
            const result = applySuggestion(before, workflow, base, openapi);
            if (!result.ok) {
              return result.reason === 'broken' ? refused(problemLine(result.problem)) : stale();
            }
            return savedIn(result.text)?.fileServer === fileServer ? result : stale();
          },
          approvals: (_key, _before, after) => {
            const saved = savedIn(after);
            return new Map(
              saved
                ? [[saved.workflow.id, newApproval(saved.hash, hosts, saved.workflow, fileServer)]]
                : [],
            );
          },
        }
      );
    });
  }

  /** Runs in the queue of the file. "prepare" gives undefined when nobody may write at this place. */
  private changeFile(
    uri: vscode.Uri,
    prepare: () => FileChange | undefined | Promise<FileChange | undefined>,
  ): Promise<WorkflowChange> {
    return this.inOrder(uri, async (key): Promise<WorkflowChange> => {
      if (!vscode.workspace.isTrusted) {
        return refused(untrusted());
      }
      const work = isOnDisk(uri) && isWorkflowsFile(uri.path) ? await prepare() : undefined;
      if (!work) {
        return refused(vscode.l10n.t('Workflows cannot be saved in this place.'));
      }
      const noFile = await this.sizeProblem(uri);
      if (noFile === 'missing') {
        return this.create(uri, work);
      }
      if (noFile !== undefined) {
        return refused(diskError(noFile));
      }
      const document = await vscode.workspace.openTextDocument(uri);
      const documents = await this.openDocuments(key);
      const disk = await this.readDisk(uri);
      if (!disk.ok) {
        return refused(diskError(disk.reason));
      }
      // From here to the edit there is no "await", so the text cannot change in between.
      const problem = documentProblem([document, ...documents], disk.text);
      if (problem !== undefined) {
        return refused(
          problem === 'typing'
            ? vscode.l10n.t('The file is open as text with unsaved changes. Save or undo them.')
            : wrongEncoding(),
        );
      }
      const before = document.getText();
      if (withoutCr(before) !== disk.text) {
        return refused(changedOnDisk());
      }
      this.rememberSame([document], disk.text);
      const change = work.change(before, false);
      if (!change.ok) {
        return change;
      }
      const after = asInDocument(document, change.text);
      if (this.isTooLarge(document, after)) {
        return refused(tooLarge());
      }
      const approvals = work.approvals(key, before, after);
      if (after === before) {
        await this.storeApprovals(key, approvals);
        return { ...change, text: disk.text };
      }
      // Before the write: an approval that comes during it is for the old text.
      this.rememberApprovals(key, before);
      const saved = await this.write(document, key, after);
      if (saved.outcome !== 'saved') {
        return refused(saveError(saved.outcome));
      }
      await this.storeApprovals(key, approvals);
      // A formatter makes a step of its own, so an undo can lead to both texts.
      this.rememberApprovals(key, after);
      this.rememberApprovals(key, saved.text);
      return { ...change, text: saved.text };
    }).catch(() => refused(notSaved()));
  }

  private async create(uri: vscode.Uri, work: FileChange): Promise<WorkflowChange> {
    const change = work.change('', true);
    if (!change.ok) {
      return change;
    }
    await work.createFolder?.();
    const isWritten = await writeNewFile(
      vscode.Uri.joinPath(uri, '..'),
      path.posix.basename(uri.path),
      new TextEncoder().encode(change.text),
    );
    if (!isWritten) {
      return refused(changedOnDisk());
    }
    const key = await fileKey(uri);
    await this.storeApprovals(key, work.approvals(key, '', change.text));
    this.rememberApprovals(key, change.text);
    return change;
  }

  /** Gives back the approvals that the text of an undo or a redo had. */
  protected override async afterUndo(key: string, text: string): Promise<void> {
    const known = this.texts.get(textKey(key, text));
    const read = readWorkflows(text);
    if (!known || !read.ok) {
      return;
    }
    const { workflows } = read.file;
    const changes = new Map<string, Approval | undefined>();
    for (const id of this.approvals.idsOf(key)) {
      if (!workflows.some((workflow) => workflow.id === id)) {
        changes.set(id, undefined);
      }
    }
    for (const workflow of workflows) {
      const last = known.get(workflow.id);
      // The same content can have more approved servers by now.
      if (last && !this.approvals.find(key, workflow.id, last.hash)) {
        changes.set(workflow.id, { ...last, workflow });
      }
    }
    await this.storeApprovals(key, changes);
  }

  private rememberApprovals(key: string, text: string): void {
    const read = readWorkflows(text);
    if (!read.ok) {
      return;
    }
    const approved = new Map<string, Omit<Approval, 'workflow'>>();
    for (const workflow of read.file.workflows) {
      const found = this.approvals.find(key, workflow.id, workflowHash(workflow, read.raw));
      if (found) {
        approved.set(workflow.id, found);
      }
    }
    remember(this.texts, textKey(key, text), approved);
  }

  private async storeApprovals(
    key: string,
    changes: ReadonlyMap<string, Approval | undefined>,
  ): Promise<void> {
    try {
      await this.approvals.store(key, changes);
    } catch {
      // The file is saved. Without the approval, the review opens before the next run.
    }
  }

  /** What the operation changes in the approvals, if its save works. */
  private approvalsAfter(
    key: string,
    operation: WorkflowOperation,
    before: string,
    after: string,
    server: string | undefined,
  ): Map<string, Approval | undefined> {
    const changes = new Map<string, Approval | undefined>();
    const [old, now] = [readWorkflows(before), readWorkflows(after)];
    if (!old.ok || !now.ok) {
      return changes;
    }
    const { from, to, isCopy } = approvalMove(operation, old, now);
    if (from !== undefined && from !== to && !isCopy) {
      changes.set(from, undefined);
    }
    const next = to === undefined ? undefined : partsOf(now, to, server);
    if (to === undefined || !next) {
      return changes;
    }
    const last = from === undefined ? undefined : partsOf(old, from, server);
    const approval =
      last && from !== undefined ? this.approvals.find(key, from, last.hash) : undefined;
    // Somebody else can have written the server of the file, so a change of the user does not approve it.
    const isServerNew =
      next.fileServer !== undefined &&
      approval?.server !== next.fileServer &&
      !this.isServerApproved(key, old, server);
    // Without the host of a new server.
    const hosts = isServerNew ? hostsOfWorkflow(next.workflow, undefined).hosts : next.hosts;
    if (from === undefined) {
      changes.set(to, {
        ...newApproval(next.hash, hosts, next.workflow, isServerNew ? undefined : next.fileServer),
        ...(isServerNew ? { isServerNew } : {}),
      });
      return changes;
    }
    if (last && approval) {
      changes.set(to, {
        ...changedApproval(
          approval,
          { before: last.hosts, after: hosts },
          next.hash,
          next.workflow,
          isServerNew ? undefined : (next.fileServer ?? approval.server),
        ),
        ...(isServerNew ? { isServerNew } : {}),
      });
    }
    return changes;
  }

  /** The user approved this server in a workflow of the file, and this approval still counts. */
  private isServerApproved(key: string, { file, raw }: ReadFile, server: string | undefined) {
    return file.workflows.some((workflow) => {
      const { hosts } = hostsOfWorkflow(workflow, server);
      const hash = workflowHash(workflow, raw);
      return (
        canUseServer(workflow) && this.approvals.check(key, workflow.id, hash, hosts) === 'approved'
      );
    });
  }
}
