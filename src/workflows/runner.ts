// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Runs the steps of a workflow. The sender, the script engine and the questions are passed in. Later
 * steps get the real values, everything in the run is masked. Pure: no vscode import.
 */

import {
  type ApiRequest,
  buildRequest,
  type FileContent,
  hostOf,
  type ShownPart,
} from '../api/build';
import { isHiddenType } from '../api/pieces';
import { SendError, shownHost } from '../api/send';
import { untilCancelled } from '../api/sendFlow';
import { problemText } from '../api/texts';
import { type ApiResponse, MAX_SHOWN_BYTES } from '../api/types';
import { readUploads, uploadNames } from '../api/uploads';
import { formatMessage } from '../prompts/messages';
import { formatSize } from '../utils/formatSize';
import { RunMask } from './runMask';
import {
  RUN_LIMITS,
  type RunHost,
  type RunInput,
  StepError,
  type StepRun,
  type WorkflowRun,
} from './runTypes';
import { cutText, ScriptCalls } from './scriptCalls';
import { secretMarkers } from './secretMarkers';
import { formRequest, type ShownForm } from './shownForm';
import { type StepResult, stepValues, toStepResult } from './stepValues';
import { TimeLimit } from './timeLimit';
import {
  type Json,
  type RequestStep,
  SCRIPT_LIMITS,
  type ScriptStep,
  WORKFLOW_LIMITS,
  type WorkflowStep,
} from './types';

/** A script can write many debug entries. The view gets their changes together. */
const PROGRESS_MS = 100;
/** The texts of a run are English details. */
const ENGLISH = {
  t: (message: string, ...args: string[]): string => formatMessage(message, args),
};

/** What a step needs while it runs. */
interface Active {
  run: StepRun;
  limit: TimeLimit;
  /** Cancel, or the time of the step or of the run is over. */
  signal: AbortSignal;
  /** Aborts with the StepError when the user says no. Then a script cannot ask again. */
  refusal?: AbortController;
}

/** Never rejects. */
export async function runWorkflow(
  host: RunHost,
  input: RunInput,
): Promise<Omit<WorkflowRun, 'id'>> {
  return new Runner(host, input).run();
}

class Runner {
  private readonly steps: StepRun[] = [];
  private readonly results = new Map<string, StepResult>();
  private readonly mask: RunMask;
  private readonly limit = new TimeLimit(RUN_LIMITS.runMs);
  private readonly hosts: ReadonlySet<string>;

  constructor(
    private readonly host: RunHost,
    private readonly input: RunInput,
  ) {
    this.mask = new RunMask(input.fields, input.values);
    this.hosts = new Set(input.hosts);
  }

  async run(): Promise<Omit<WorkflowRun, 'id'>> {
    const { workflow, server, upTo, fields } = this.input;
    const at = this.host.now();
    const end =
      upTo === undefined
        ? workflow.steps.length
        : workflow.steps.findIndex(({ id }) => id === upTo) + 1;
    // Nothing runs without the step "upTo", or when a field has a problem: a name that is a text and
    // a secret would give its value to scripts.
    const canRun = fields.problems.length === 0 && (upTo === undefined || end > 0);
    let state: WorkflowRun['state'] = canRun ? 'passed' : 'failed';
    for (const step of canRun ? workflow.steps.slice(0, end) : []) {
      const run = await this.runStep(step);
      if (run.state !== 'passed') {
        state = run.state === 'cancelled' ? 'cancelled' : 'failed';
        if (state === 'cancelled' || this.limit.signal.aborted || step.continueOnError !== true) {
          break;
        }
      }
    }
    this.limit.end();
    for (const { id } of workflow.steps.slice(this.steps.length)) {
      this.steps.push({ ...this.newRun(id), state: 'skipped' });
    }
    this.progress(undefined);
    return {
      at,
      durationMs: this.limit.elapsedMs,
      workflow,
      ...(server === undefined ? {} : { server: this.mask.text(server) }),
      state,
      ...(upTo === undefined ? {} : { upTo }),
      steps: this.steps,
    };
  }

  private newRun(id: string): StepRun {
    return { id, state: 'skipped', at: this.host.now(), durationMs: 0, debug: [], log: [] };
  }

  private async runStep(step: WorkflowStep): Promise<StepRun> {
    const run = this.newRun(step.id);
    this.steps.push(run);
    this.progress(step.id);
    const limitMs = step.timeoutMs ?? WORKFLOW_LIMITS.stepMs;
    const limit = new TimeLimit(limitMs);
    const signal = AbortSignal.any([this.input.signal, this.limit.signal, limit.signal]);
    try {
      signal.throwIfAborted();
      const active = { run, limit, signal };
      await (step.type === 'request'
        ? this.runRequest(step, active)
        : this.runScript(step, active));
      run.state = 'passed';
    } catch (error) {
      // A StepError is a result of the step, also when the time is over right after it.
      if (!(error instanceof StepError) && this.input.signal.aborted) {
        run.state = 'cancelled';
      } else {
        run.state = 'failed';
        run.error = this.errorOf(error, limit.signal.aborted ? limitMs : undefined);
      }
    } finally {
      limit.end();
      run.durationMs = limit.elapsedMs;
    }
    this.progress(undefined);
    return run;
  }

  private errorOf(error: unknown, limitMs: number | undefined): NonNullable<StepRun['error']> {
    const shown = (message: string): string =>
      this.mask.text(message).slice(0, SCRIPT_LIMITS.errorLength);
    if (error instanceof StepError) {
      const { message, line, internal } = error;
      return {
        message: shown(message),
        ...(line === undefined ? {} : { line }),
        ...(internal === undefined ? {} : { internal }),
      };
    }
    if (this.limit.signal.aborted) {
      return { message: `The run took longer than ${String(RUN_LIMITS.runMs / 60_000)} minutes.` };
    }
    if (limitMs !== undefined) {
      return { message: `The step took longer than ${String(limitMs / 1000)} seconds.` };
    }
    if (error instanceof SendError) {
      return { message: shown(error.message) };
    }
    if (error instanceof RangeError) {
      // JSON.stringify of data with thousands of levels.
      return { message: 'The data of this step or of an earlier one is too deep or too big.' };
    }
    const text = error instanceof Error ? error.message : String(error);
    return { message: shown('Unexpected error: ' + text), internal: true };
  }

  /** The view can be closed. That must not end the run. */
  private progress(running: string | undefined): void {
    try {
      this.host.progress([...this.steps], running);
    } catch {
      // The run is stored in any case.
    }
  }

  private async runRequest(step: RequestStep, active: Active): Promise<void> {
    const { run } = active;
    const found = stepValues(step.request, this.results);
    if (!found.ok) {
      const [, id = ''] = found.name.split('.');
      throw new StepError(
        this.results.has(id)
          ? `"${found.missing}" is not in the result of the step "${id}".`
          : `The step "${id}" has no result.`,
      );
    }
    const files = await this.readFiles(step.request, active.signal);
    const request = this.build(step.request, { ...this.input.values, ...found.values }, files);
    await this.allow(request, active);
    Object.assign(run, shownRequest(request, this.mask));
    this.progress(step.id);

    const response = await this.send(request, active);
    run.response = this.mask.response(response);
    this.results.set(step.id, toStepResult(response));
    const { status } = response;
    const expected = step.expectStatus ?? [];
    if (expected.length > 0 ? !expected.includes(status) : status < 200 || status > 399) {
      const wanted = expected.length > 0 ? expected.join(', ') : '200 to 399';
      throw new StepError(`The status is ${String(status)}. Expected: ${wanted}.`);
    }
  }

  /** The files are only in this step: a run can have many, and nothing may store them. */
  private async readFiles(
    text: string,
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, FileContent>> {
    const read = await untilCancelled(signal, readUploads(uploadNames(text), this.input.uploads));
    if (!read.ok) {
      // "internal": the reason would tell an agent about files outside of "workspace".
      throw new StepError(`"${read.name}": ${read.error.message}`, undefined, true);
    }
    return read.files;
  }

  private async runScript(step: ScriptStep, active: Active): Promise<void> {
    const { run, signal } = active;
    const { workflow, values, fields } = this.input;
    const declared = workflow.fields ?? [];
    const markers = secretMarkers(declared);
    this.mask.addMarkers(declared, markers);
    const steps = this.stepsForScript(run);
    const shownValues = fields.fields.flatMap(({ name, type }) =>
      isHiddenType(type) || type === 'upload' || !Object.hasOwn(values, name)
        ? []
        : [[name, values[name] ?? '']],
    );

    const refusal = new AbortController();
    const scriptSignal = AbortSignal.any([signal, refusal.signal]);
    // Also ends requests that the script did not wait for.
    const ended = new AbortController();
    const callSignal = AbortSignal.any([scriptSignal, ended.signal]);
    const callActive = { ...active, signal: callSignal, refusal };
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One question after the other: the answer to the first one can be enough for all.
    let questions: Promise<unknown> = Promise.resolve();
    const calls = new ScriptCalls(run, {
      fields: declared,
      markers,
      values,
      mask: this.mask,
      signal: callSignal,
      build: (text) => this.build(text, values),
      send: async (request) => {
        const allowed = this.allow(request, callActive, questions);
        questions = Promise.allSettled([questions, allowed]);
        await allowed;
        return this.send(request, callActive);
      },
      exchanged: (request, response) => {
        this.host.exchanged?.((text) => this.mask.text(text), request, response);
      },
      signed: (signature) => {
        this.host.signed?.(signature);
      },
      changed: () => {
        timer ??= setTimeout(() => {
          timer = undefined;
          this.progress(step.id);
        }, PROGRESS_MS);
      },
    });
    try {
      const result = await this.host.runScript(
        {
          language: step.language,
          script: step.script,
          input: {
            steps,
            values: Object.fromEntries(shownValues) as Record<string, string>,
            secrets: markers,
          },
        },
        calls,
        scriptSignal,
      );
      // A "no" counts more than the result: the script can catch the error of its request.
      refusal.signal.throwIfAborted();
      if (!result.ok) {
        signal.throwIfAborted();
        throw new StepError(result.message, result.line, result.internal);
      }
      this.results.set(step.id, result.value);
      run.result = this.mask.data(result.value);
    } finally {
      ended.abort();
      await calls.end();
      clearTimeout(timer);
    }
  }

  /** All results together have a limit. The biggest ones become null until the others fit. */
  private stepsForScript(run: StepRun): Record<string, Json> {
    const requests = new Set(
      this.input.workflow.steps.filter(({ type }) => type === 'request').map(({ id }) => id),
    );
    const sizeOf = (value: Json): number => Buffer.byteLength(JSON.stringify(value));
    const entries = [...this.results].map(([id, value]) => {
      const response =
        requests.has(id) && typeof value === 'object' && value !== null && !Array.isArray(value)
          ? value
          : undefined;
      const body = response?.['body'] ?? null;
      return {
        id,
        value,
        size: sizeOf(value),
        big: response ? sizeOf(body) : sizeOf(value),
        small: response ? { ...response, body: null } : null,
        what: response ? 'body' : 'result',
      };
    });
    let total = entries.reduce((sum, { size }) => sum + size, 0);
    for (const entry of entries.toSorted((a, b) => b.big - a.big)) {
      if (total <= SCRIPT_LIMITS.stepsBytes) {
        break;
      }
      entry.value = entry.small;
      total -= entry.big;
      run.log.push(
        `The ${entry.what} of the step "${entry.id}" is null in this script: all results together can have at most 5 MB.`,
      );
    }
    return Object.fromEntries(entries.map(({ id, value }) => [id, value]));
  }

  private build(
    text: string,
    values: Readonly<Record<string, string>>,
    files?: ReadonlyMap<string, FileContent>,
  ): ApiRequest {
    const built = buildRequest(text, values, this.input.server, files);
    if (!built.ok) {
      const [problem] = built.problems;
      throw problem
        ? new StepError(problemText(ENGLISH, problem), problem.line)
        : new StepError('The request is not valid.');
    }
    this.mask.addRequest(built.request.hiddenValues);
    return built.request;
  }

  /** The host, and the question for secrets. "before" are questions that come first. */
  private async allow(
    request: ApiRequest,
    { limit, signal, refusal }: Active,
    before: Promise<unknown> = Promise.resolve(),
  ): Promise<void> {
    const host = shownHost(request.url, request);
    if (!this.hosts.has(hostOf(request.url))) {
      throw new StepError(
        `The workflow may not call ${host}. Add it to "hosts" of the workflow if this is right.`,
      );
    }
    if (request.secretNames.length === 0) {
      return;
    }
    const limits = [this.limit, limit];
    for (const item of limits) {
      item.pause();
    }
    try {
      const answer = before.then(() => {
        signal.throwIfAborted();
        return this.host.agree(request, this.input.values, signal);
      });
      if (!(await untilCancelled(signal, answer))) {
        const error = new StepError(
          `You did not allow to send the secrets of this request to ${host}.`,
        );
        // Right now, so the next question is never shown.
        refusal?.abort(error);
        throw error;
      }
    } finally {
      for (const item of limits) {
        item.resume();
      }
    }
  }

  /** The sender checks the host again, also of every redirect. */
  private send(request: ApiRequest, { limit, signal }: Active): Promise<ApiResponse> {
    return untilCancelled(
      signal,
      this.host.send(request, {
        signal,
        // A step can wait longer for its answer than the client does. Its own limit ends it.
        idleMs: limit.ms,
        isAllowedHost: (origin) => this.hosts.has(origin),
      }),
    );
  }
}

/** Method, address, headers and body, as they are sent. A form has its lines, a file only name and size. */
function shownRequest(
  { method, url, headers, body, form, bodyFile }: ApiRequest,
  mask: RunMask,
): Pick<StepRun, 'request' | 'form'> {
  const lines = [`${method} ${url}`, ...headers.map(([name, value]) => `${name}: ${value}`)];
  const head = lines.join('\n');
  if (form) {
    const shown = { head: mask.text(head), parts: shownParts(form, mask) };
    return { request: formRequest(shown), form: shown };
  }
  const text = bodyFile ? fileText(bodyFile) : new TextDecoder().decode(body);
  const all = head + (text === '' ? '' : '\n\n' + text);
  return { request: cutText(mask.text(all), MAX_SHOWN_BYTES) };
}

/** All values together have a limit. The parts after it are left out: an empty value would be wrong. */
function shownParts(form: readonly ShownPart[], mask: RunMask): ShownForm['parts'] {
  const parts: ShownForm['parts'] = [];
  let left = MAX_SHOWN_BYTES;
  for (const { name, type, value } of form) {
    // Masked before it is cut: a part of a secret would not be found.
    const full = mask.text(typeof value === 'string' ? value : fileText(value));
    const text = cutText(full, left);
    parts.push({
      name: mask.text(name),
      ...(type === undefined ? {} : { type: mask.text(type) }),
      value: text,
    });
    left -= Buffer.byteLength(text);
    if (text !== full || left === 0) {
      break;
    }
  }
  return parts;
}

function fileText({ fileName, size }: { fileName: string; size: number }): string {
  return `[file ${fileName}, ${formatSize(size)}]`;
}
