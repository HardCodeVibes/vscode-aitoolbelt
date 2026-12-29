// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The JSON of the .http-workflows files: read and check. Unknown fields stay, because the objects
 * of the file are used as they are. A file can come from an AI agent. Pure: no vscode import.
 */

import { isData, type Data } from '../api/data';
import { BAD_IN_LONG_TEXT } from '../boards/format';
import { lossProblem } from '../boards/jsonLoss';
import { hasHiddenCharacters, isHttpUrl } from '../bridge/checks';
import { API_PLACEHOLDER_TYPES, parseTemplate } from '../prompts/template';
import {
  WORKFLOW_FIELD_TYPES,
  WORKFLOW_LIMITS,
  type FileProblem,
  type Workflow,
  type WorkflowFile,
  type WorkflowStep,
} from './types';
import { fieldsOfWorkflow } from './workflowFields';

export type { FileProblem } from './types';

export type ReadWorkflows =
  { ok: true; file: WorkflowFile; raw: Data } | { ok: false; problem: FileProblem };

const WORKFLOW_ID = /^[a-z0-9-]+$/;
const STEP_ID = /^[A-Za-z_]\w*$/;
/** A name that fits into "${name:type}". */
const FIELD_NAME = /^[^\s:}](?:[^:}]*[^\s:}])?$/;
/** A scheme and a host, without a path. */
const HOST = /^https?:\/\/[^/?#]+\/?$/i;

class Broken extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
  }
}

function check(ok: boolean, path: string, message: string): asserts ok {
  if (!ok) {
    throw new Broken(message, path);
  }
}

function asObject(value: unknown, path: string): Data {
  check(isData(value), path, 'This is not an object.');
  return value;
}

function asList(value: unknown, path: string, max = Infinity): unknown[] {
  if (value === undefined) {
    return [];
  }
  check(Array.isArray(value), path, 'This is not a list.');
  check(value.length <= max, path, `There are more than ${max} items.`);
  return value as unknown[];
}

/** A title or a name: one line with something to see. */
function checkLine(value: unknown, path: string): asserts value is string {
  check(typeof value === 'string' && value.trim() !== '', path, 'The text is missing or empty.');
  check(!hasHiddenCharacters(value), path, 'The text has a line break or an invisible character.');
}

function checkLongText(value: unknown, path: string): void {
  check(
    value === undefined || (typeof value === 'string' && !BAD_IN_LONG_TEXT.test(value)),
    path,
    'This is not a text, or it has a control character.',
  );
}

/** A request or a script: one text, or a list of lines. */
function joined(value: unknown, path: string): string {
  const lines: unknown[] = Array.isArray(value) ? value : [value];
  check(
    lines.every((line) => typeof line === 'string'),
    path,
    'This is not a text or a list of lines.',
  );
  const text = lines.join('\n').replace(/\r\n?/g, '\n');
  check(
    new TextEncoder().encode(text).length <= WORKFLOW_LIMITS.textBytes,
    path,
    `The text is larger than ${WORKFLOW_LIMITS.textBytes / 1024} KB.`,
  );
  return text;
}

/** Adds an id to "used". It must have the form of "pattern" and be new. */
function checkId(value: unknown, pattern: RegExp, used: Set<string>, path: string): void {
  check(typeof value === 'string' && pattern.test(value), path, 'This is not a valid id or name.');
  check(!used.has(value), path, `"${value}" is there twice.`);
  used.add(value);
}

function readFields(value: unknown, path: string): void {
  const names = new Set<string>();
  for (const [index, item] of asList(value, path).entries()) {
    const at = `${path}[${index}]`;
    const field = asObject(item, at);
    checkId(field['name'], FIELD_NAME, names, `${at}.name`);
    checkLine(field['name'], `${at}.name`);
    const type = field['type'];
    check(
      WORKFLOW_FIELD_TYPES.some((known) => known === type),
      `${at}.type`,
      `The type is not one of ${WORKFLOW_FIELD_TYPES.join(', ')}.`,
    );
    checkLongText(field['description'], `${at}.description`);
    checkLongText(field['default'], `${at}.default`);
    check(
      type !== 'secret' || field['default'] === undefined,
      `${at}.default`,
      'A secret has no default.',
    );
  }
}

function readStep(value: unknown, ids: Set<string>, path: string): WorkflowStep {
  const step = asObject(value, path);
  const { id, type, title, timeoutMs, continueOnError } = step;
  checkId(id, STEP_ID, ids, `${path}.id`);
  check(
    type === 'request' || type === 'script',
    `${path}.type`,
    'The type is not request or script.',
  );
  if (title !== undefined) {
    checkLine(title, `${path}.title`);
  }
  checkLongText(step['description'], `${path}.description`);
  check(
    timeoutMs === undefined ||
      (Number.isInteger(timeoutMs) &&
        (timeoutMs as number) >= 1 &&
        (timeoutMs as number) <= WORKFLOW_LIMITS.maxStepMs),
    `${path}.timeoutMs`,
    `This is not a whole number from 1 to ${WORKFLOW_LIMITS.maxStepMs}.`,
  );
  check(
    continueOnError === undefined || typeof continueOnError === 'boolean',
    `${path}.continueOnError`,
    'This is not true or false.',
  );
  if (type === 'script') {
    check(
      step['language'] === 'typescript' || step['language'] === 'python',
      `${path}.language`,
      'The language is not typescript or python.',
    );
    return { ...step, script: joined(step['script'], `${path}.script`) } as unknown as WorkflowStep;
  }
  const expected = asList(step['expectStatus'], `${path}.expectStatus`);
  check(
    expected.every(
      (status) =>
        Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599,
    ),
    `${path}.expectStatus`,
    'This is not a list of status numbers from 100 to 599.',
  );
  return {
    ...step,
    request: joined(step['request'], `${path}.request`),
  } as unknown as WorkflowStep;
}

function readWorkflow(value: unknown, ids: Set<string>, path: string): Workflow {
  const workflow = asObject(value, path);
  checkId(workflow['id'], WORKFLOW_ID, ids, `${path}.id`);
  checkLine(workflow['title'], `${path}.title`);
  checkLongText(workflow['description'], `${path}.description`);
  for (const [index, host] of asList(workflow['hosts'], `${path}.hosts`).entries()) {
    check(
      typeof host === 'string' && HOST.test(host) && isHttpUrl(host),
      `${path}.hosts[${index}]`,
      'A host is written like https://api.example.com, without a path.',
    );
  }
  readFields(workflow['fields'], `${path}.fields`);
  const stepIds = new Set<string>();
  const steps = asList(workflow['steps'], `${path}.steps`, WORKFLOW_LIMITS.steps).map(
    (step, index) => readStep(step, stepIds, `${path}.steps[${index}]`),
  );
  return { ...workflow, steps } as unknown as Workflow;
}

/** A workflow that uses the server, for the rules of its placeholders. */
const USES_SERVER: Workflow = {
  id: 'server',
  title: 'Server',
  steps: [{ id: 'server', type: 'request', request: 'GET /' }],
};

/** An address with a placeholder counts when it can become an http or https address. */
function checkServer(value: unknown): void {
  check(typeof value === 'string', 'server', 'This is not a text.');
  const [problem] = fieldsOfWorkflow(USES_SERVER, value).problems;
  check(problem === undefined, 'server', problem?.message ?? '');
  const { parts, placeholders } = parseTemplate(value, API_PLACEHOLDER_TYPES);
  const file = placeholders.find(({ type }) => type === 'file' || type === 'upload');
  check(
    file === undefined,
    'server',
    `The server cannot have a placeholder of the type "${file?.type ?? ''}".`,
  );
  // A placeholder at the start holds the scheme too. "1" can be a host, a port and a part of a path.
  const example = parts
    .map((part, index) => (part.kind === 'text' ? part.text : index === 0 ? 'https://1' : '1'))
    .join('');
  check(
    isHttpUrl(placeholders.length === 0 ? value : example),
    'server',
    'The server is not an http or https address.',
  );
}

function readFile(data: Data): WorkflowFile {
  const { version, openapi, server } = data;
  check(version === 1, 'version', 'The version is not 1.');
  if (openapi !== undefined) {
    checkLine(openapi, 'openapi');
  }
  if (server !== undefined) {
    checkServer(server);
  }
  const ids = new Set<string>();
  const workflows = asList(data['workflows'], 'workflows', WORKFLOW_LIMITS.workflows).map(
    (workflow, index) => readWorkflow(workflow, ids, `workflows[${index}]`),
  );
  return { ...data, workflows } as unknown as WorkflowFile;
}

const JSON_TOKEN =
  /\s*(?:([{}[\]:,])|("(?:[^"\\\p{Cc}]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null))/uy;

/**
 * The line of the first error of a text that is no JSON. The messages of JSON.parse do not always
 * name the place.
 */
function errorLine(text: string): number {
  const open: string[] = [];
  let expect: 'value' | 'first' | 'key' | 'colon' | 'next' = 'value';
  let end = 0;
  JSON_TOKEN.lastIndex = 0;
  for (let match = JSON_TOKEN.exec(text); match; match = JSON_TOKEN.exec(text)) {
    const [, mark, string] = match;
    const inObject = open.at(-1) === '{';
    const closes: boolean =
      mark === (inObject ? '}' : ']') && (expect === 'next' || expect === 'first');
    if (closes) {
      open.pop();
      expect = 'next';
    } else if (expect === 'next' && mark === ',' && open.length > 0) {
      expect = inObject ? 'key' : 'value';
    } else if (expect === 'colon' && mark === ':') {
      expect = 'value';
    } else if ((expect === 'key' || (expect === 'first' && inObject)) && string !== undefined) {
      expect = 'colon';
    } else if (expect === 'value' || (expect === 'first' && !inObject)) {
      if (mark === '{' || mark === '[') {
        open.push(mark);
        expect = 'first';
      } else if (mark === undefined) {
        expect = 'next';
      } else {
        break;
      }
    } else {
      break;
    }
    end = JSON_TOKEN.lastIndex;
  }
  const at = end + text.slice(end).search(/\S|$/);
  return text.slice(0, at).split('\n').length;
}

const failed = (problem: FileProblem): ReadWorkflows => ({ ok: false, problem });

export function readWorkflows(text: string): ReadWorkflows {
  if (text.trim() === '') {
    return { ok: true, file: { version: 1, workflows: [] }, raw: { version: 1, workflows: [] } };
  }
  if (new TextEncoder().encode(text).length > WORKFLOW_LIMITS.fileBytes) {
    return failed({
      message: `The file is larger than ${WORKFLOW_LIMITS.fileBytes / (1024 * 1024)} MB.`,
    });
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return failed({ message: 'The file is not valid JSON.', line: errorLine(text) });
  }
  if (!isData(data)) {
    return failed({ message: 'The file does not hold a JSON object.' });
  }
  const lost = lossProblem(text);
  if (lost !== undefined) {
    const line = /^Line (\d+):/.exec(lost)?.[1];
    return failed({ message: lost, ...(line === undefined ? {} : { line: Number(line) }) });
  }
  try {
    return { ok: true, file: readFile(data), raw: data };
  } catch (error) {
    if (error instanceof Broken) {
      return failed({ message: error.message, path: error.path });
    }
    throw error;
  }
}
