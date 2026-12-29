// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** What the review page shows of a workflow. The real hosts come in, but they never go out. Pure. */

import { parseHttpText } from '../api/httpText';
import type { PlaceholderType } from '../prompts/template';
import { canUseServer, codeOf, coveredServer, hostsOfWorkflow } from './hosts';
import { hiddenCount, withMarks } from './hiddenMarks';
import type { WorkflowApproval } from './protocol';
import { calledAddress, hostFieldsOf, shownAddress } from './reviewAddress';
import type {
  ReviewField,
  ReviewHost,
  ReviewStep,
  ReviewValue,
  ServerSource,
  WorkflowReviewContent,
} from './reviewProtocol';
import { sortedJson } from './revision';
import { summaryOf } from './summary';
import type { Workflow, WorkflowStep } from './types';
import { fieldsOfWorkflow } from './workflowFields';

export interface ReviewInput {
  workflow: Workflow;
  /** With its placeholders. */
  server: string | undefined;
  serverSource?: ServerSource | undefined;
  /** The server of the file, if the approval covers it. */
  fileServer?: string | undefined;
  state: WorkflowApproval;
  /** The real ones, only to compare them. */
  hosts: readonly string[];
  newHosts: readonly string[];
  /** The version that the page compares with, for example the last approved one. */
  saved: Workflow | undefined;
  /** The server of the file that belongs to "saved". */
  savedServer?: string | undefined;
  /** See "isServerNew" of Approval. */
  isServerNew?: boolean;
  file: string;
}

const KNOWN = {
  workflow: ['id', 'title', 'description', 'hosts', 'fields', 'steps'],
  field: ['name', 'type', 'description', 'default'],
  request: ['request', 'expectStatus'],
  script: ['language', 'script'],
  step: ['id', 'type', 'title', 'description', 'timeoutMs', 'continueOnError'],
};
const SHOWN_TYPES: readonly PlaceholderType[] = ['secret', 'env', 'dotenv', 'file', 'upload'];

/** The hosts that are known without a value of a placeholder. */
export function writtenHosts(workflow: Workflow, server: string | undefined): string[] {
  return hostsOfWorkflow(workflow, server).hosts;
}

const only = (step: WorkflowStep): Workflow => ({ id: 'step', title: 'Step', steps: [step] });
const CALLS_SERVER = only({ id: 'server', type: 'request', request: 'GET /' });

/** The host of the server is a placeholder, and the workflow may call it. */
function hasOpenServer(workflow: Workflow, server: string | undefined): server is string {
  return (
    server !== undefined &&
    workflow.hosts === undefined &&
    canUseServer(workflow) &&
    hostsOfWorkflow(CALLS_SERVER, server).open.length > 0
  );
}

export function reviewContentOf(input: ReviewInput): WorkflowReviewContent {
  const { workflow, server, serverSource, fileServer, state, saved, savedServer, file } = input;
  const { changing, scripts } = summaryOf(workflow, server);
  let hidden = hiddenCount(fileServer ?? '');
  JSON.stringify(workflow, (key, value: unknown) => {
    hidden += hiddenCount(key) + (typeof value === 'string' ? hiddenCount(value) : 0);
    return value;
  });
  const { description } = workflow;
  const before = state === 'changed' ? saved : undefined;
  return {
    file: withMarks(file),
    id: workflow.id,
    title: withMarks(workflow.title),
    ...(description === undefined ? {} : { description: withMarks(description) }),
    state,
    ...(input.isServerNew === true ? { isServerNew: true } : {}),
    ...(server !== undefined && serverSource !== undefined && canUseServer(workflow)
      ? { server: { ...shownAddress(server), source: serverSource } }
      : {}),
    ...hostsOf(input),
    fields: textFieldsOf(workflow, server),
    values: valuesOf(workflow, server),
    changing: changing.map(({ method, count }) => ({ method: withMarks(method), count })),
    scripts,
    steps: workflow.steps.map((step) => ({
      ...stepOf(step, server),
      ...(before ? changeOf(step, fileServer, before, savedServer) : {}),
    })),
    unknown: unknownFields(workflow).map(withMarks),
    hidden,
    json: jsonOf(workflow, fileServer),
    ...(before ? { saved: jsonOf(before, savedServer) } : {}),
  };
}

/** A step that calls the server of the file is another one when this server is another one. */
function changeOf(
  step: WorkflowStep,
  server: string | undefined,
  saved: Workflow,
  savedServer: string | undefined,
): Pick<ReviewStep, 'change'> {
  const old = saved.steps.find(({ id }) => id === step.id);
  if (!old) {
    return { change: 'new' };
  }
  const isSame =
    sortedJson(old) === sortedJson(step) &&
    coveredServer(only(old), savedServer) === coveredServer(only(step), server);
  return isSame ? {} : { change: 'changed' };
}

/** An address that starts with "/" has the server before it. */
const fullAddress = (address: string, server: string | undefined): string =>
  (address.startsWith('/') ? (server ?? '') : '') + address;

function hostsOf(input: ReviewInput): Pick<WorkflowReviewContent, 'hosts' | 'open'> {
  const { workflow, server, hosts: real, newHosts } = input;
  const written = writtenHosts(workflow, server);
  const isServerOpen = hasOpenServer(workflow, server);
  const callers = new Map<string, number[]>();
  const serverSteps: number[] = [];
  const open: WorkflowReviewContent['open'] = [];
  for (const [index, step] of workflow.steps.entries()) {
    if (step.type !== 'request') {
      continue;
    }
    const target = hostsOfWorkflow(only(step), server);
    const { address } = parseHttpText(step.request).request;
    const isRelative = address.startsWith('/');
    if (target.open.length === 0) {
      for (const host of target.hosts) {
        callers.set(host, [...(callers.get(host) ?? []), index + 1]);
      }
    } else if (isRelative && isServerOpen) {
      serverSteps.push(index + 1);
    } else {
      open.push({ step: index + 1, ...shownAddress(calledAddress(fullAddress(address, server))) });
    }
  }
  const hosts: ReviewHost[] = written.map((host) => ({
    text: withMarks(host),
    isNew: newHosts.includes(host),
    isOpen: false,
    steps: callers.get(host) ?? [],
  }));
  if (isServerOpen) {
    hosts.push({
      ...shownAddress(server),
      // The only real host that is not written is the one of the server.
      isNew: newHosts.some((host) => real.includes(host) && !written.includes(host)),
      isOpen: true,
      steps: serverSteps,
    });
  }
  return { hosts: hosts.sort((a, b) => Number(b.isNew) - Number(a.isNew)), open };
}

/** The names of the fields that each request step uses. */
const usedFields = ({ steps }: Workflow, server: string | undefined): Set<string>[] =>
  steps.map(
    (step) =>
      new Set(
        step.type === 'request'
          ? fieldsOfWorkflow(only(step), server).fields.map(({ name }) => name)
          : [],
      ),
  );

function textFieldsOf(workflow: Workflow, server: string | undefined): ReviewField[] {
  const { fields, details } = fieldsOfWorkflow(workflow, server);
  const used = usedFields(workflow, server);
  const inHost = new Set([
    ...(server !== undefined && canUseServer(workflow) ? hostFieldsOf(server) : []),
    ...workflow.steps.flatMap((step) =>
      step.type === 'request'
        ? hostFieldsOf(fullAddress(parseHttpText(step.request).request.address, server))
        : [],
    ),
  ]);
  return fields.flatMap(({ name, type }) => {
    // Only these types: a default of a secret or an environment value is not for the page.
    const start = details.get(name)?.default;
    const isInHost = inHost.has(name);
    if ((type !== 'text' && type !== 'multiline') || (start === undefined && !isInHost)) {
      return [];
    }
    return [
      {
        name: withMarks(name),
        ...(start === undefined ? {} : { default: withMarks(start) }),
        isInHost,
        steps: used.flatMap((names, index) => (names.has(name) ? [index + 1] : [])),
      },
    ];
  });
}

/** { secret: "name" }, in Python {"secret": "name"}: the key of a signature. */
const SIGNING_KEY = /["']?\bsecret["']?\s*:\s*(["'`])((?:(?!\1)[^\r\n])+)\1/g;

/** The names of the secrets that a script signs with, as far as its text shows it. */
function signingKeysOf(step: WorkflowStep): string[] {
  const code = step.type === 'script' ? codeOf(step) : '';
  return /\bhmac\b/.test(code)
    ? [...code.matchAll(SIGNING_KEY)].map(([, , name = '']) => name)
    : [];
}

function valuesOf(workflow: Workflow, server: string | undefined): ReviewValue[] {
  const { steps, fields: declared = [] } = workflow;
  const { files } = summaryOf(workflow, server);
  const names = usedFields(workflow, server);
  const signingKeys = steps.map(signingKeysOf);
  const hasScripts = steps.some(({ type }) => type === 'script');
  const numbers = (check: (step: WorkflowStep, index: number) => boolean): number[] =>
    steps.flatMap((step, index) => (check(step, index) ? [index + 1] : []));

  return fieldsOfWorkflow(workflow, server).fields.flatMap(({ name, type }) => {
    if (!SHOWN_TYPES.includes(type)) {
      return [];
    }
    const path = files.find((file) => file.name === name)?.path;
    // ctx.secret has only the secrets of "fields". ctx.values has the text of every "file", and no "upload".
    const isForScripts =
      hasScripts &&
      type !== 'upload' &&
      (type === 'file' || declared.some((field) => field.name === name));
    const quoted = ['"', "'", '`'].map((quote) => quote + name + quote);
    return [
      {
        name: withMarks(name),
        type: type as ReviewValue['type'],
        ...(path === undefined ? {} : { path: withMarks(path) }),
        steps: numbers((_step, index) => names[index]?.has(name) === true),
        namedIn: numbers(
          (step) =>
            isForScripts &&
            step.type === 'script' &&
            quoted.some((text) => step.script.includes(text)),
        ),
        signedIn: numbers(
          (_step, index) =>
            isForScripts && type !== 'file' && signingKeys[index]?.includes(name) === true,
        ),
        isForScripts,
      },
    ];
  });
}

function lineOf(request: string, server: string | undefined): string {
  const { method, address } = parseHttpText(request).request;
  return withMarks(method) + ' ' + shownAddress(calledAddress(fullAddress(address, server))).text;
}

function stepOf(step: WorkflowStep, server: string | undefined): ReviewStep {
  const { id, type, title, description, timeoutMs, continueOnError } = step;
  return {
    id,
    type,
    ...(title === undefined ? {} : { title: withMarks(title) }),
    ...(description === undefined ? {} : { description: withMarks(description) }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(continueOnError === undefined ? {} : { continueOnError }),
    ...(step.type === 'script'
      ? { language: step.language, text: withMarks(step.script) }
      : {
          line: lineOf(step.request, server),
          text: withMarks(step.request),
          ...(step.expectStatus === undefined ? {} : { expectStatus: step.expectStatus }),
        }),
  };
}

function unknownFields(workflow: Workflow): string[] {
  const unknown = (item: object, known: readonly string[], place: string): string[] =>
    Object.keys(item)
      .filter((key) => !known.includes(key))
      .map((key) => place + key);
  return [
    ...unknown(workflow, KNOWN.workflow, ''),
    ...(workflow.fields ?? []).flatMap((field, index) =>
      unknown(field, KNOWN.field, 'fields[' + String(index) + '].'),
    ),
    ...workflow.steps.flatMap((step, index) =>
      unknown(step, [...KNOWN.step, ...KNOWN[step.type]], 'steps[' + String(index) + '].'),
    ),
  ];
}

/** Like in the file, but with one line for each line of a request or a script. */
function jsonOf(workflow: Workflow, server: string | undefined): string {
  const steps = workflow.steps.map((step) =>
    step.type === 'script'
      ? { ...step, script: step.script.split('\n') }
      : { ...step, request: step.request.split('\n') },
  );
  // "server" is not there when it is undefined.
  return withMarks(JSON.stringify({ server, workflows: [{ ...workflow, steps }] }, null, 2));
}
