// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The copy of a run that an agent can read. Only the parts that are written here get into it, so a new part
 * of a run is missing until somebody decides how to hide its credentials. Ids of the workflow and its steps
 * stay: they are names in the file, and they join the steps with their results. Pure: no vscode import.
 */

import type { ApiResponse } from '../../api/types';
import type { ScriptRequestRun, StepRun, WorkflowRun } from '../runData';
import { formRequest } from '../shownForm';
import type { Json, Workflow, WorkflowField, WorkflowStep } from '../types';
import { AgentMask, HIDDEN } from './agentMask';

type NewRun = Omit<WorkflowRun, 'id'>;

/** In place of an error of the extension or the engine: its text can have a path of the host. */
const INTERNAL_ERROR =
  'The step stopped with an internal error. The user can see the details in the run.';

/** "credentials" are the ones of requests of scripts, see credentialsOf. */
export function maskedRun(run: NewRun, credentials: Iterable<string>): NewRun {
  const mask = new AgentMask(run, credentials);
  const { at, durationMs, workflow, server, state, upTo, agent, steps } = run;
  return {
    at,
    durationMs,
    workflow: maskedWorkflow(workflow, mask),
    ...(server === undefined ? {} : { server: mask.address(server) }),
    state,
    ...(upTo === undefined ? {} : { upTo }),
    ...(agent === undefined ? {} : { agent }),
    steps: steps.map((step) => maskedStep(step, mask)),
  };
}

function maskedWorkflow(workflow: Workflow, mask: AgentMask): Workflow {
  const { id, title, description, hosts, fields, steps } = workflow;
  return {
    id,
    title: mask.text(title),
    ...(description === undefined ? {} : { description: mask.text(description) }),
    ...(hosts === undefined ? {} : { hosts: hosts.map((host) => mask.address(host)) }),
    ...(fields === undefined ? {} : { fields: fields.map((field) => maskedField(field, mask)) }),
    steps: steps.map((step) => maskedDefinition(step, mask)),
  };
}

function maskedField(field: WorkflowField, mask: AgentMask): WorkflowField {
  const { name, type, description, default: start } = field;
  const value = start === undefined ? undefined : maskedEntry(name, start, mask).value;
  return {
    name: mask.text(name),
    type,
    ...(description === undefined ? {} : { description: mask.text(description) }),
    ...(typeof value === 'string' ? { default: value } : {}),
  };
}

/** A step as it is in the file. */
function maskedDefinition(step: WorkflowStep, mask: AgentMask): WorkflowStep {
  const { id, title, description, timeoutMs, continueOnError } = step;
  const base = {
    id,
    ...(title === undefined ? {} : { title: mask.text(title) }),
    ...(description === undefined ? {} : { description: mask.text(description) }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(continueOnError === undefined ? {} : { continueOnError }),
  };
  if (step.type === 'script') {
    return { ...base, type: step.type, language: step.language, script: mask.text(step.script) };
  }
  const { type, request, expectStatus } = step;
  return {
    ...base,
    type,
    request: mask.text(request),
    ...(expectStatus === undefined ? {} : { expectStatus }),
  };
}

function maskedStep(step: StepRun, mask: AgentMask): StepRun {
  const { id, state, at, durationMs, request, form, response, result, requests, debug, error } =
    step;
  const answer = response && maskedResponse(response, mask);
  // One text: many single searches are slow.
  const log = step.log.length === 0 ? [] : mask.text(step.log.join('\n')).split('\n');
  return {
    id,
    state,
    at,
    durationMs,
    ...(request === undefined
      ? {}
      : { request: form ? formRequest(mask.form(form)) : mask.text(request) }),
    ...(answer === undefined ? {} : { response: answer.response }),
    ...(result === undefined ? {} : { result: mask.json(result) }),
    ...(requests === undefined
      ? {}
      : { requests: requests.map((item) => maskedRequest(item, mask)) }),
    debug: debug.map(({ name, value }) => maskedEntry(name, value, mask)),
    log: answer?.note === undefined ? log : [...log, answer.note],
    ...(error === undefined ? {} : { error: maskedError(error, mask) }),
  };
}

function maskedError(
  { message, line, internal }: NonNullable<StepRun['error']>,
  mask: AgentMask,
): NonNullable<StepRun['error']> {
  return {
    message: internal === true ? INTERNAL_ERROR : mask.text(message),
    ...(line === undefined ? {} : { line }),
  };
}

function maskedRequest(request: ScriptRequestRun, mask: AgentMask): ScriptRequestRun {
  const { method, url, status, durationMs, error } = request;
  return {
    method: mask.text(method),
    url: mask.address(url),
    ...(status === undefined ? {} : { status }),
    durationMs,
    ...(error === undefined ? {} : { error: mask.text(error) }),
  };
}

/** Name and value together: a short value is only hidden because of its name. */
function maskedEntry(name: string, value: Json, mask: AgentMask): { name: string; value: Json } {
  const masked = mask.json({ [name]: value });
  const [entry] = typeof masked === 'object' && masked !== null ? Object.entries(masked) : [];
  return entry ? { name: entry[0], value: entry[1] } : { name: HIDDEN, value: HIDDEN };
}

/** "note" says why the body is missing. */
function maskedResponse(
  { httpVersion, status, statusText, headers, body, durationMs, url, redirects }: ApiResponse,
  mask: AgentMask,
): { response: ApiResponse; note?: string } {
  const text = mask.body(headers, body);
  const response: ApiResponse = {
    httpVersion,
    status,
    statusText: mask.text(statusText),
    headers: mask.headers(headers).map(([name, value]) => [name, inUtf8(name, value)]),
    body: new TextEncoder().encode(text ?? ''),
    durationMs,
    url: mask.address(url),
    redirects,
  };
  if (text !== undefined || body.length === 0) {
    return { response };
  }
  const type = response.headers.find(([name]) => /^content-type$/i.test(name))?.[1] ?? 'no type';
  return {
    response,
    note: `The response body is not shown: it is no text, or it is larger than 1 MB (${type}, ${String(body.length)} bytes).`,
  };
}

/** The masked body is always written as UTF-8. With its old charset, it would be read wrong. */
function inUtf8(name: string, value: string): string {
  return /^content-type$/i.test(name)
    ? value.replace(/(;\s*charset\s*=\s*)(?:"[^"]*"|[^\s";]+)/i, '$1utf-8')
    : value;
}
