// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * A run as text for an agent. Give it only the masked copy of a run (maskedRun.ts), never the run of the user:
 * nothing is hidden here. Texts come from servers and files, so they can look like anything. Pure.
 */

import { headText, unifyLineBreaks } from '../../api/httpText';
import { cut, oneLine } from '../../api/schemaText';
import type { Parsed } from '../../bridge/checks';
import { withMarks } from '../hiddenMarks';
import type { ScriptRequestRun, StepRun, WorkflowRun } from '../runData';

/** Characters of one part of a step. */
export const PART_LENGTH = 4000;
/** Of one line in the list of the steps. The step itself has the whole error. */
const MAX_LINE_ERROR = 500;
const MAX_NAMES = 500;

type Run = Pick<WorkflowRun, 'workflow' | 'steps'>;
type StepError = NonNullable<StepRun['error']>;

/** For example: 2 checkTotal script failed 12ms */
function stepHead(
  { workflow }: Run,
  { id, state, response, durationMs }: StepRun,
  index: number,
): string {
  const type = workflow.steps.find((step) => step.id === id)?.type;
  return [
    ...[String(index + 1), id, ...(type === undefined ? [] : [type]), state],
    ...(response === undefined ? [] : [String(response.status)]),
    ...(state === 'skipped' ? [] : [String(durationMs) + 'ms']),
  ].join(' ');
}

const lineError = ({ message, line }: StepError): string =>
  (line === undefined ? 'error' : 'line ' + String(line)) +
  ': ' +
  cut(oneLine(message), MAX_LINE_ERROR);

/** One line for each step. */
export function runLines(run: Run): string {
  return run.steps
    .map((step, index) => {
      const { error } = step;
      return stepHead(run, step, index) + (error ? ' ' + lineError(error) : '');
    })
    .join('\n');
}

const requestLine = ({ method, url, status, durationMs, error }: ScriptRequestRun): string =>
  [
    ...[method, url, ...(status === undefined ? [] : [String(status)])],
    ...[String(durationMs) + 'ms', ...(error === undefined ? [] : ['error: ' + error])],
  ].join(' ');

function responseText(response: NonNullable<StepRun['response']>): string {
  const { redirects, url, body } = response;
  const from = redirects > 0 ? ' after redirects, from ' + url : '';
  // The masked copy has only bodies in UTF-8.
  const text = new TextDecoder().decode(body);
  return 'Response' + from + ':\n' + headText(response) + (text === '' ? '' : '\n\n' + text);
}

/**
 * What the agent needs most is first, because a request or an answer can have many parts: the error, and after a
 * failed request the answer of the server.
 */
function stepText(run: Run, step: StepRun, index: number): string {
  const { error, request, response, result, requests = [], debug, log } = step;
  const inList = (title: string, lines: readonly string[]): string[] =>
    lines.length === 0 ? [] : [title + ':', ...lines];
  const requestAndAnswer = [
    ...(request === undefined ? [] : ['Request:\n' + request]),
    ...(response === undefined ? [] : [responseText(response)]),
  ];
  const text = [
    stepHead(run, step, index),
    ...(error === undefined
      ? []
      : [
          'Error' +
            (error.line === undefined ? '' : ' in line ' + String(error.line)) +
            ': ' +
            error.message,
        ]),
    ...(step.state === 'failed' ? requestAndAnswer.reverse() : requestAndAnswer),
    ...(result === undefined ? [] : ['Result: ' + JSON.stringify(result)]),
    ...inList('Requests', requests.map(requestLine)),
    ...inList(
      'Debug data',
      debug.map(({ name, value }) => name + ': ' + JSON.stringify(value)),
    ),
    ...inList('Log', log),
  ].join('\n');
  return withMarks(unifyLineBreaks(text));
}

/** No part ends in the middle of a character. */
function partsOf(text: string): string[] {
  const parts: string[] = [];
  for (let start = 0; start < text.length;) {
    const end = start + PART_LENGTH;
    const isInCharacter = end < text.length && /[\u{d800}-\u{dbff}]/u.test(text.charAt(end - 1));
    const last = isInCharacter ? end - 1 : end;
    parts.push(text.slice(start, last));
    start = last;
  }
  return parts;
}

/** One part of everything about a step. The first part is 1. */
export function stepPart(run: Run, step: string, part: number): Parsed<string> {
  const index = run.steps.findIndex(({ id }) => id === step);
  const found = run.steps[index];
  const name = JSON.stringify(oneLine(step));
  if (!found) {
    const names = cut(run.steps.map(({ id }) => id).join(', '), MAX_NAMES);
    return {
      ok: false,
      error:
        'The run has no step ' + name + '. Its steps: ' + names + '. Correct it once, then stop.',
    };
  }
  const parts = partsOf(stepText(run, found, index));
  const text = parts[part - 1];
  const count = String(parts.length);
  const next =
    part < parts.length
      ? 'Read the next part only if what you need is not here. Else stop.'
      : 'This is all. Do not call this tool again for this step.';
  return text === undefined
    ? {
        ok: false,
        error:
          'The step ' +
          name +
          ' has only ' +
          count +
          (count === '1' ? ' part' : ' parts') +
          '. Stop reading it.',
      }
    : { ok: true, value: text + '\n' + next + '\nPart ' + String(part) + ' of ' + count + '.' };
}
