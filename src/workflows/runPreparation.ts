// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Checks a workflow before its run: the file, its fields, the server and the approval. It has no view and shows
// no message, so the caller decides what the user sees. For the workflow view and for runs of agents.

import * as vscode from 'vscode';

import { emptyNames } from '../api/requestFields';
import type { ReadWorkflows } from './format';
import { needsServer } from './hosts';
import type { WorkflowsToWebview } from './protocol';
import { reviewTargetOf } from './reviewTarget';
import type { RunInput } from './runTypes';
import { WORKFLOW_LIMITS, type Workflow } from './types';
import { fieldsOfWorkflow, type WorkflowFields } from './workflowFields';
import type { Surroundings, WorkflowInput } from './workflowInput';
import type { ReviewTarget, WorkflowParts } from './workflowParts';
import type { WorkflowState } from './workflowService';
import type { SessionHost } from './workflowSession';

type Read = Extract<ReadWorkflows, { ok: true }>;
type Values = Readonly<Record<string, string>>;

/** The fields as a view can show them, without hidden values. */
export type FieldViews = Pick<
  Extract<WorkflowsToWebview, { type: 'fields' }>,
  'fields' | 'problems'
>;

export interface PreparedRun {
  /** Has the real values, also of secrets, and the host paths of files. Never store or post it. */
  input: Omit<RunInput, 'signal' | 'upTo'>;
  /** The name of the .env file that the values come from. */
  environment: string | undefined;
}

export type Preparation =
  | { kind: 'ready'; run: PreparedRun; views: FieldViews; target: ReviewTarget }
  /** The user must approve the workflow first. */
  | { kind: 'review'; target: ReviewTarget; views: FieldViews }
  /** Fields without a value. */
  | { kind: 'empty'; names: string[]; views: FieldViews }
  | { kind: 'problem'; text: string; views?: FieldViews };

export function workflowOf({ file }: Read, id: string): Workflow | undefined {
  return file.workflows.find((workflow) => workflow.id === id);
}

/** Why a workflow of this file cannot run. */
function stateText(state: Extract<WorkflowState, { ok: false }>): string {
  switch (state.reason) {
    case 'typing':
      return vscode.l10n.t(
        'The file is open as text with unsaved changes. Save or undo them, then run the workflow.',
      );
    case 'missing':
      return vscode.l10n.t('The file does not exist.');
    case 'untrusted':
      return vscode.l10n.t('Trust this folder to run workflows.');
    case 'large':
      return vscode.l10n.t(
        'The file is larger than {0} MB.',
        WORKFLOW_LIMITS.fileBytes / 1024 / 1024,
      );
    case 'broken':
      return vscode.l10n.t('The file has an error: {0}', state.problem?.message ?? '');
  }
}

function problemLine({ step, line, message }: WorkflowFields['problems'][number]): string {
  if (step === undefined) {
    return message;
  }
  return line === undefined
    ? vscode.l10n.t('Step "{0}": {1}', step, message)
    : vscode.l10n.t('Step "{0}", line {1}: {2}', step, line, message);
}

/** The first name that is not a "text" or "multiline" field. */
function refusedName({ fields }: WorkflowFields, values: Values): string | undefined {
  const names = new Set(
    fields.flatMap(({ name, type }) => (type === 'text' || type === 'multiline' ? [name] : [])),
  );
  return Object.keys(values).find((name) => !names.has(name));
}

/** Use it in a queue, like its "input". */
export class RunPreparation {
  constructor(
    private readonly parts: WorkflowParts,
    private readonly uri: vscode.Uri,
    private readonly input: WorkflowInput,
    private readonly openApi: SessionHost['openApi'],
  ) {}

  /** What the file uses from outside, as it is now. */
  async around({ file }: Read): Promise<Surroundings> {
    await this.input.loadFolders();
    return this.input.surroundings(file, await this.openApi(file.openapi, this.input.root()));
  }

  /** "server" is the filled in one of a run. Without it, the stored values count. */
  async target(
    workflow: Workflow,
    read: Read,
    around: Surroundings,
    server?: string,
  ): Promise<ReviewTarget> {
    return reviewTargetOf(
      this.parts,
      this.uri,
      workflow,
      { ...read, around },
      server ?? (await this.input.filledServer(workflow, around)),
    );
  }

  /**
   * The state of the file and of all values at the start of a run. "values" replace the stored ones of
   * "text" and "multiline" fields, only for this call.
   */
  async prepare(
    id: string,
    {
      upTo,
      allowEmpty,
      values: replacements,
    }: {
      upTo?: string | undefined;
      allowEmpty?: boolean;
      values?: Values;
    },
  ): Promise<Preparation> {
    const problem = (text: string, views?: FieldViews): Preparation => ({
      kind: 'problem',
      text,
      ...(views === undefined ? {} : { views }),
    });
    const read = await this.parts.service.read(this.uri);
    if (!read.ok) {
      return problem(stateText(read));
    }
    const workflow = workflowOf(read, id);
    if (!workflow || (upTo !== undefined && !workflow.steps.some((step) => step.id === upTo))) {
      return problem(vscode.l10n.t('This workflow or step is no longer in the file.'));
    }
    const around = await this.around(read);
    // Before the fields are read: a value for a file would be used as its path.
    const refused =
      replacements && refusedName(fieldsOfWorkflow(workflow, around.server?.text), replacements);
    if (refused !== undefined) {
      return problem(
        vscode.l10n.t(
          '"{0}" is not a text field of this workflow, so it cannot get a value.',
          refused,
        ),
      );
    }
    const resolved = await this.input.resolve(workflow, around, replacements);
    const { fields, values, uploads } = resolved;
    const views: FieldViews = { fields: resolved.views, problems: fields.problems };
    const [first] = fields.problems;
    if (first) {
      return problem(problemLine(first), views);
    }
    if (needsServer(workflow) && !around.server) {
      return problem(
        vscode.l10n.t(
          'An address of this workflow starts with "/", but there is no server. Add "server" to the file, or "openapi" with the path of an OpenAPI file.',
        ),
        views,
      );
    }
    const failed = resolved.views.find(({ status }) => status === 'error');
    if (failed) {
      return problem(vscode.l10n.t('{0}: {1}', failed.name, failed.message ?? ''), views);
    }
    const names = allowEmpty
      ? []
      : emptyNames({ fields: fields.fields, sources: new Map() }, values);
    if (names.length > 0) {
      return { kind: 'empty', names, views };
    }
    const server = await this.input.filledServer(workflow, around, values);
    const target = await this.target(workflow, read, around, server);
    if (target.state !== 'approved') {
      return { kind: 'review', target, views };
    }
    const usesDotenv = fields.fields.some(({ type }) => type === 'dotenv');
    const run: PreparedRun = {
      input: {
        workflow,
        // With its placeholders: the runner fills in the same values, asks for them and hides them.
        ...(around.server === undefined ? {} : { server: around.server.text }),
        hosts: target.hosts,
        values,
        uploads,
        fields,
      },
      environment: usesDotenv ? (await around.dotenv()).name : undefined,
    };
    return { kind: 'ready', run, views, target };
  }
}
