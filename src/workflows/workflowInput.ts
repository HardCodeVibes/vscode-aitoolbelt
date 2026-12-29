// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The fields of one workflow file: their values, and the server with its placeholders filled in. All
// values stay here and in the run. The view gets only what "views" has.

import path from 'node:path';

import * as vscode from 'vscode';

import { buildRequest } from '../api/build';
import { serverText } from '../api/fill';
import { environmentOfFile, readableRoot } from '../api/places';
import { hiddenValuesOf, safeView } from '../api/requestFields';
import type { SecretStore } from '../api/secretStore';
import { findEnvironmentFolders } from '../environment/detection';
import { possibleEnvironments } from '../openTabs/sharedFiles';
import { FieldSession } from '../prompts/fieldSession';
import type { DotenvInput, UploadFile } from '../prompts/resolver';
import { API_PLACEHOLDER_TYPES, type FieldDefinition, parseTemplate } from '../prompts/template';
import { isOnDisk } from '../utils/folders';
import type { OpenApiSource } from './openApiSource';
import type { WorkflowsToWebview } from './protocol';
import type { ServerSource } from './reviewProtocol';
import type { Workflow, WorkflowFile, WorkflowStep } from './types';
import { fieldsOfWorkflow, type WorkflowFields } from './workflowFields';

type Values = Record<string, string>;
type FieldsMessage = Extract<WorkflowsToWebview, { type: 'fields' }>;

/** What a workflow file uses from outside. It is read again for each piece of work. */
export interface Surroundings {
  openApi: OpenApiSource | undefined;
  server:
    | {
        /** As it is written, for the view. */
        url: string;
        /** Text like the address, see serverText in fill.ts. */
        text: string;
        source: ServerSource;
      }
    | undefined;
  /** The chosen .env file. It is read once, when a field needs it. */
  dotenv: () => ReturnType<OpenApiSource['dotenv']>;
}

export interface ResolvedFields {
  fields: WorkflowFields;
  views: FieldsMessage['fields'];
  /** The full values, also of secrets. Never show or store them. */
  values: Values;
  /** The files of "upload" fields, with host paths. Never show or store them. */
  uploads: ReadonlyMap<string, UploadFile>;
}

const USES_SERVER: WorkflowStep = { id: 'server', type: 'request', request: 'GET /' };

const withoutOpenApi = (): DotenvInput => ({
  problem: vscode.l10n.t(
    'There is no OpenAPI file for these workflows, and the .env files are beside it. Add "openapi" with its path to the file.',
  ),
});

/** The run, the check of the approval and a change must all use this text. */
function fillServer(text: string, values: Values): string {
  const built = buildRequest('GET /', values, text);
  // With a value that is missing, there is no host yet. The run stops before it uses one.
  return built.ok ? built.request.url.replace(/\/$/, '') : text;
}

/** Use it in a queue: it knows only one list of fields at a time. */
export class WorkflowInput implements vscode.Disposable {
  private readonly session: FieldSession;
  private readonly secretKey: string;
  private environments: vscode.WorkspaceFolder[] = [];
  private areFoldersKnown = false;
  /** For the fields that are resolved now. */
  private secretValues: Promise<ReadonlyMap<string, string>> = Promise.resolve(new Map());
  private dotenv: Surroundings['dotenv'] | undefined;

  constructor(
    context: vscode.ExtensionContext,
    private readonly secrets: SecretStore,
    private readonly uri: vscode.Uri,
    changed: () => void,
    /** Only for a run that an agent asks for: "file" and "upload" fields read nothing outside of this folder. */
    private readonly agentFileRoot?: vscode.Uri,
  ) {
    this.secretKey = uri.toString();
    this.session = new FieldSession(context, {
      documentUri: uri,
      environment: () => environmentOfFile(this.environments, uri),
      changed,
      fileRoot: () =>
        isOnDisk(uri) ? vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath : undefined,
      agentFileRoot: () => agentFileRoot?.fsPath,
      secrets: async () => new Set((await this.secretValues).keys()),
      dotenv: async () => (await this.dotenv?.())?.input ?? withoutOpenApi(),
    });
  }

  dispose(): void {
    this.session.dispose();
  }

  async loadFolders(): Promise<void> {
    if (!this.areFoldersKnown) {
      this.areFoldersKnown = true;
      // An agent can delete .aitools. Its run must not read more files then, see "root".
      this.environments = await (this.agentFileRoot
        ? possibleEnvironments()
        : findEnvironmentFolders());
    }
  }

  /** The next piece of work looks for the environments again. */
  foldersChanged(): void {
    this.areFoldersKnown = false;
  }

  /** The only folder that an OpenAPI file can be in. */
  root(): vscode.Uri | undefined {
    return readableRoot(environmentOfFile(this.environments, this.uri), this.uri);
  }

  async surroundings(
    file: WorkflowFile,
    openApi: OpenApiSource | undefined,
  ): Promise<Surroundings> {
    const chosen =
      file.server === undefined ? await openApi?.server() : { url: file.server, typed: true };
    const source = file.server !== undefined ? 'file' : chosen?.typed ? 'client' : 'openapi';
    const text = serverText(chosen);
    let dotenv: ReturnType<Surroundings['dotenv']> | undefined;
    return {
      openApi,
      // "/v2" in an OpenAPI file is no address that a workflow can use.
      server:
        chosen && text !== '' && !text.startsWith('/')
          ? { url: chosen.url, text, source }
          : undefined,
      dotenv: () =>
        (dotenv ??=
          openApi?.dotenv() ?? Promise.resolve({ input: withoutOpenApi(), name: undefined })),
    };
  }

  /**
   * All fields of the workflow. "replacements" count instead of the stored values, and only here. The caller
   * has checked that they are only for "text" and "multiline" fields.
   */
  async resolve(
    workflow: Workflow,
    around: Surroundings,
    replacements?: Readonly<Values>,
  ): Promise<ResolvedFields> {
    const fields = fieldsOfWorkflow(workflow, around.server?.text);
    const { views, values, uploads } = await this.valuesOf(
      fields.fields,
      fields,
      around,
      replacements,
    );
    const hidden = hiddenValuesOf({ fields: fields.fields, sources: new Map() }, values);
    return {
      fields,
      values,
      uploads,
      views: await Promise.all(
        views.map(async (view) => {
          const description = fields.details.get(view.name)?.description;
          const sameSecret =
            view.type === 'secret' && view.status === 'empty'
              ? await this.sameSecret(view.name, around)
              : undefined;
          return {
            ...safeView(view, hidden),
            ...(description === undefined ? {} : { description }),
            ...(sameSecret === undefined ? {} : { sameSecret }),
          };
        }),
      ),
    };
  }

  /**
   * The server with the values of its placeholders, for the hosts of this workflow. A default of the
   * workflow counts. "values" are the ones of a run. Never show it.
   */
  async filledServer(
    workflow: Workflow,
    around: Surroundings,
    values?: Values,
  ): Promise<string | undefined> {
    const text = around.server?.text;
    if (text === undefined) {
      return undefined;
    }
    const { placeholders } = parseTemplate(text, API_PLACEHOLDER_TYPES);
    if (placeholders.length === 0 || values) {
      return placeholders.length === 0 ? text : fillServer(text, values ?? {});
    }
    const names = new Set(placeholders.map(({ name }) => name));
    // A workflow without steps has no field of the server yet, but its next step can use it.
    const steps = [...workflow.steps, USES_SERVER];
    const all = fieldsOfWorkflow({ ...workflow, steps }, text);
    const used = all.fields.filter(({ name }) => names.has(name));
    return fillServer(text, (await this.valuesOf(used, all, around)).values);
  }

  /** Stores typed text or a secret. The caller has checked that the workflow has the field. */
  async setValue(fields: WorkflowFields, name: string, value: string): Promise<void> {
    this.use(fields.fields, fields);
    if (fields.fields.some((field) => field.name === name && field.type === 'secret')) {
      await this.secrets.set(this.secretKey, name, value);
    } else {
      await this.session.setValue(name, value);
    }
  }

  /** Copies the secret of the OpenAPI file. Its hosts are not copied, so the first run asks. */
  async copySecret(fields: WorkflowFields, name: string, around: Surroundings): Promise<void> {
    const isSecret = fields.fields.some((field) => field.name === name && field.type === 'secret');
    const value = isSecret && around.openApi && (await this.valueInApi(name, around.openApi));
    if (value) {
      await this.secrets.set(this.secretKey, name, value);
    }
  }

  /** Reads the field before the first "await", so the queue can go on while the dialog is open. */
  choosePath(fields: WorkflowFields, name: string): Promise<void> {
    this.use(fields.fields, fields);
    return this.session.choosePath(name);
  }

  private use(
    fields: readonly FieldDefinition[],
    { details }: WorkflowFields,
    replacements?: Readonly<Values>,
  ): void {
    this.session.setFields(
      fields,
      new Map(
        fields.flatMap(({ name }) => {
          const start = details.get(name)?.default;
          return start === undefined ? [] : [[name, start] as const];
        }),
      ),
      replacements,
    );
  }

  private async valuesOf(
    fields: readonly FieldDefinition[],
    all: WorkflowFields,
    around: Surroundings,
    replacements?: Readonly<Values>,
  ): Promise<Pick<Awaited<ReturnType<FieldSession['resolve']>>, 'views' | 'values' | 'uploads'>> {
    this.use(fields, all, replacements);
    this.dotenv = around.dotenv;
    this.secretValues = this.readSecrets(fields);
    const [{ views, values, uploads }, secrets] = await Promise.all([
      this.session.resolve(false),
      this.secretValues,
    ]);
    // fromEntries: a field named "__proto__" stays a normal value.
    return {
      views,
      values: Object.fromEntries([...Object.entries(values), ...secrets]),
      uploads,
    };
  }

  /** Only the ones that have a value. */
  private async readSecrets(
    fields: readonly FieldDefinition[],
  ): Promise<ReadonlyMap<string, string>> {
    const names = fields.flatMap(({ name, type }) => (type === 'secret' ? [name] : []));
    const entries = await Promise.all(
      names.map(async (name) => [name, await this.secrets.get(this.secretKey, name)] as const),
    );
    return new Map(entries.flatMap(([name, value = '']) => (value === '' ? [] : [[name, value]])));
  }

  private valueInApi(name: string, { uri }: OpenApiSource): Promise<string | undefined> {
    return this.secrets.get(uri.toString(), name);
  }

  /** The name of the OpenAPI file, when it has a value for this secret. */
  private async sameSecret(name: string, { openApi }: Surroundings): Promise<string | undefined> {
    return openApi && (await this.valueInApi(name, openApi))
      ? path.posix.basename(openApi.uri.path)
      : undefined;
  }
}
