// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The page of one run request of an agent. Only a click on Run Once starts a run, once, and only with exactly
// the state that the page shows. A text goes to the agent only for a click: after Deny, and after the run
// that the user started.

import * as vscode from 'vscode';

import { workspaceOf } from '../../api/agentApiFiles';
import { errorText, showError, warn } from '../../api/dialogs';
import { emptyNames } from '../../api/requestFields';
import { messageText } from '../../archives/visibleText';
import { WorkQueue } from '../../archives/workQueue';
import { uriOfAgentPath } from '../../openTabs/sharedFiles';
import { hiddenCount, withMarks } from '../hiddenMarks';
import { OpenApiFinder } from '../openApiSource';
import type { ReviewRunRequest, ReviewRunStep } from '../reviewProtocol';
import { ReviewTab, type ReviewTabMessage } from '../reviewTab';
import { reviewContentOf } from '../reviewView';
import { executeRun, type FinishedRun } from '../runExecution';
import { type FieldViews, type PreparedRun, RunPreparation } from '../runPreparation';
import type { StepRun, WorkflowRun } from '../runTypes';
import { fieldsOfWorkflow, type WorkflowFields } from '../workflowFields';
import { WorkflowInput } from '../workflowInput';
import type { ReviewTarget, WorkflowParts } from '../workflowParts';
import type { TellAgent } from './agentUi';
import type { RunDetail, RunRequest, RunRequestState } from './runRequestStore';
import { deniedRunText, finishedRunText } from './toolTexts';
import { resolveWorkflowFile, shownPath } from './workflowFiles';
import { changeRunRequest, getRunRequests } from './workflowTools';

/** A longer value of the agent is shown in full below its input. */
const MAX_INPUT_LENGTH = 60;
const DEFAULT_DOTENV = '.env';

/** The workflow, and all values that a run would use now. */
interface RunTarget extends ReviewTarget {
  views: FieldViews;
  /** Has the real values, also of secrets: never show it. It is missing until the workflow is approved. */
  run?: PreparedRun;
}

/** Without a target, "problem" says why the workflow cannot run. It is only for the user. */
type Loaded = { target: RunTarget } | { target?: never; problem: string; views?: FieldViews };

interface ActiveRun {
  controller: AbortController;
  steps: ReviewRunStep[];
  current?: string;
  end?: WorkflowRun['state'];
  /** The run of the user, '' when it could not be stored. */
  id: string;
}

/** The parts of a page that its owner has. */
export interface RunPageHost {
  parts: WorkflowParts;
  finder: OpenApiFinder;
  tellAgent: TellAgent;
  /** There is no page any more. */
  closed: () => void;
}

/**
 * Everything that the page shows and a click covers. "own" is a field that the user changed on the page: its
 * value can change the hosts. A host without an approval still cannot run.
 */
function isSame(a: RunTarget, b: RunTarget, own: string | undefined): boolean {
  const isOther = (name: string): boolean => name !== own;
  const shownOf = ({ views, hash, server, serverSource, fileServer, ...target }: RunTarget) =>
    JSON.stringify([
      ...[hash, server, serverSource, fileServer, views.problems],
      views.fields.filter(({ name }) => isOther(name)),
      own === undefined ? [target.state, [...target.hosts].sort()] : [],
    ]);
  const valuesOf = ({ input, environment }: PreparedRun): string =>
    JSON.stringify([
      environment,
      Object.entries(input.values)
        .filter(([name]) => isOther(name))
        .sort(([first], [second]) => (first < second ? -1 : 1)),
    ]);
  return shownOf(a) === shownOf(b) && (!a.run || !b.run || valuesOf(a.run) === valuesOf(b.run));
}

const stepOf = ({ id, state, durationMs, response }: StepRun): ReviewRunStep => ({
  ...{ id, state, durationMs },
  ...(response ? { status: response.status } : {}),
});

const viewOfRun = ({ steps, current, end }: ActiveRun): NonNullable<ReviewRunRequest['run']> => ({
  steps,
  ...(current === undefined ? {} : { current }),
  ...(end === undefined ? {} : { end }),
});

/** For a click that comes too late. The request can have run in the meantime, then "Nothing ran" is wrong. */
export function warnNotOpen(state: RunRequestState | undefined): void {
  warn(
    state === 'denied' || state === 'expired'
      ? vscode.l10n.t('This run request is not open anymore. Nothing ran.')
      : vscode.l10n.t('This run request is not open anymore.'),
  );
}

export class RunRequestPage {
  /** Everything that reads the file or changes a value, and each click, in the order of the user. */
  private readonly queue = new WorkQueue();
  private readonly uri: vscode.Uri;
  private readonly environment: vscode.Uri;
  private readonly input: WorkflowInput;
  private readonly preparation: RunPreparation;
  /** Ends the open review and the run too. */
  private readonly closing = new AbortController();
  private tab: ReviewTab<RunTarget> | undefined;

  /** Text for this run: of the agent, and what the user typed. Only in memory. */
  private values: Readonly<Record<string, string>>;
  /** The field that the user changed right now. */
  private own: string | undefined;
  private empty: string[] = [];
  private problem: string | undefined;
  private run: ActiveRun | undefined;
  private isWindowClosed = false;

  constructor(
    private readonly host: RunPageHost,
    private readonly request: RunRequest,
  ) {
    const { parts, finder } = host;
    this.values = request.values;
    this.environment = vscode.Uri.parse(request.environment, true);
    // Without a known id, there is no file. "load" refuses it then, so the folder is never used.
    this.uri = uriOfAgentPath(this.environment, request.path) ?? this.environment;
    this.input = new WorkflowInput(
      parts.context,
      parts.secrets,
      this.uri,
      () => undefined,
      // The agent can read the values of the run, so a file must be one that its container has.
      workspaceOf(this.environment),
    );
    this.preparation = new RunPreparation(parts, this.uri, this.input, (link, root) =>
      finder.find(this.uri, link, root),
    );
  }

  /** The window closes. The next one finds a run that did not end, see "interruptRuns". */
  dispose(): void {
    this.isWindowClosed = true;
    this.close();
  }

  /** Too late for a click. A run that already started goes on. */
  expire(): void {
    if (!this.run) {
      this.close();
      void vscode.window.showInformationMessage(
        messageText(
          vscode.l10n.t(
            'The request of {0} to run the workflow "{1}" ended after 30 minutes. Nothing ran.',
            this.request.agent,
            this.request.workflowId,
          ),
        ),
      );
    }
  }

  private isClosed(): boolean {
    return this.closing.signal.aborted;
  }

  private close(): void {
    if (!this.isClosed()) {
      this.closing.abort();
      this.tab?.close();
      this.input.dispose();
      this.host.closed();
    }
  }

  /** Shows the page. A workflow without an approval needs its review first. */
  async open(): Promise<void> {
    if (this.tab) {
      this.tab.reveal();
      return;
    }
    const loaded = await this.queue.change(() => this.load());
    if (this.isClosed()) {
      return;
    }
    if (!loaded.target) {
      await this.offerDeny(loaded.problem);
    } else if (loaded.target.state !== 'approved') {
      await this.showReview(loaded.target);
    } else {
      this.show(loaded.target);
    }
  }

  private show(target: RunTarget): void {
    if (this.tab) {
      this.tab.show(target);
      this.tab.reveal();
      return;
    }
    this.tab = new ReviewTab(
      {
        extensionUri: this.host.parts.context.extensionUri,
        isSame: (a, b) => isSame(a, b, this.own),
        viewOf: (shown) => this.viewOf(shown),
        title: (workflow) => vscode.l10n.t('Run: {0}', workflow),
        receive: (message) => this.receive(message),
        // Before the run, it decides nothing: the command opens the page again. A run ends as cancelled.
        closed: () => {
          this.close();
        },
      },
      target,
    );
  }

  private viewOf(target: RunTarget) {
    const { workflow, server, serverSource, fileServer, state, hosts, views, run } = target;
    const { agent, reason, values } = this.request;
    const runRequest: ReviewRunRequest = {
      agent,
      reason: withMarks(reason),
      fields: views.fields.map(({ description, ...field }) => ({
        ...field,
        ...(description === undefined ? {} : { description: withMarks(description) }),
      })),
      dotenvFile: run?.environment ?? DEFAULT_DOTENV,
      agentValues: Object.entries(values)
        .filter(([name, value]) => this.values[name] === value)
        .map(([name, value]) => {
          const isLong = value.length > MAX_INPUT_LENGTH && !value.includes('\n');
          return { name, ...(isLong || hiddenCount(value) > 0 ? { text: withMarks(value) } : {}) };
        }),
      empty: this.empty,
      ...(this.problem === undefined ? {} : { problem: this.problem }),
      ...(this.run ? { run: viewOfRun(this.run) } : {}),
    };
    return {
      content: reviewContentOf({
        ...{ workflow, server, serverSource, fileServer, state, hosts },
        // The review marks the new ones.
        newHosts: [],
        saved: undefined,
        file: shownPath(this.request),
      }),
      runRequest,
    };
  }

  // ----- the file and its values. Only in the queue -----

  private async load(): Promise<Loaded> {
    const { path, workflowId } = this.request;
    // Again each time: an agent can write there, so the file can be a link now.
    const place = await resolveWorkflowFile(this.environment, path, {
      ...{ mayBeNew: false, mustBeOpen: false },
    });
    // Another file after a rename: this page works only with the old one.
    if (!place.ok || place.value.toString() !== this.uri.toString()) {
      return {
        problem: vscode.l10n.t('{0} does not exist, or it is a link.', shownPath(this.request)),
      };
    }
    const prepared = await this.preparation.prepare(workflowId, {
      allowEmpty: true,
      values: this.values,
    });
    switch (prepared.kind) {
      case 'ready':
        return { target: { ...prepared.target, views: prepared.views, run: prepared.run } };
      case 'review':
        return { target: { ...prepared.target, views: prepared.views } };
      case 'empty':
        return { problem: prepared.names.join(', '), views: prepared.views };
      case 'problem':
        return {
          problem: prepared.text,
          ...(prepared.views ? { views: prepared.views } : {}),
        };
    }
  }

  /** Reads all again, and shows it. A change that does not come from the user gets a note. */
  private async fieldChanged(name: string): Promise<void> {
    const loaded = await this.load();
    const { tab } = this;
    if (!tab || this.isClosed()) {
      return;
    }
    const { current } = tab;
    this.problem = loaded.target ? undefined : loaded.problem;
    const next = loaded.target ?? { ...current, views: loaded.views ?? current.views };
    this.own = name;
    try {
      tab.show(next, isSame(current, next, name) ? undefined : 'changed');
    } finally {
      this.own = undefined;
    }
  }

  /** "work" gets the fields that the page shows. During a run and after it, nothing changes. */
  private changeField(
    name: string,
    work: (fields: WorkflowFields, type: string) => Promise<void> | void,
  ): Promise<void> {
    return this.queue.change(async () => {
      const target = this.run ? undefined : this.tab?.current;
      const fields = target && fieldsOfWorkflow(target.workflow, target.server);
      const field = fields?.fields.find((item) => item.name === name);
      if (fields && field) {
        await work(fields, field.type);
        await this.fieldChanged(name);
      }
    });
  }

  private setValue(name: string, value: string): Promise<void> {
    return this.changeField(name, async (fields, type) => {
      if (type === 'secret') {
        await this.input.setValue(fields, name, value);
      } else if (type === 'text' || type === 'multiline') {
        // fromEntries: a field named "__proto__" stays a normal value.
        this.values = Object.fromEntries([...Object.entries(this.values), [name, value]]);
      }
    });
  }

  private useSecret(name: string): Promise<void> {
    return this.changeField(name, async (fields) => {
      const read = await this.host.parts.service.read(this.uri);
      if (read.ok) {
        await this.input.copySecret(fields, name, await this.preparation.around(read));
      }
    });
  }

  private async choosePath(name: string): Promise<void> {
    let dialog: Promise<void> | undefined;
    await this.changeField(name, (fields) => {
      // Not awaited here: the page must go on while the dialog is open.
      dialog = this.input.choosePath(fields, name);
    });
    await dialog;
    await this.changeField(name, () => undefined);
  }

  // ----- the clicks -----

  private async receive(message: ReviewTabMessage): Promise<void> {
    switch (message.type) {
      case 'setValue':
        await this.setValue(message.name, message.value);
        return;
      case 'useSecret':
        await this.useSecret(message.name);
        return;
      case 'choosePath':
        await this.choosePath(message.name);
        return;
      case 'run':
        // In the queue: a value that the user typed right before the click comes first.
        await this.queue.change(() =>
          this.tab?.decide(message.version, () => this.runOnce(message.detail)),
        );
        return;
      case 'deny':
        await this.queue.change(() => this.tab?.decide(message.version, () => this.deny()));
        return;
      case 'cancelRun':
        this.run?.controller.abort();
        return;
      case 'openWorkflow':
        if (this.run?.end !== undefined) {
          const { workflowId: workflow } = this.request;
          await this.host.parts.runOpener.open(this.uri, { workflow, run: this.run.id });
        }
        return;
      default:
      // The messages of the other pages.
    }
  }

  private storedState(): RunRequestState | undefined {
    return getRunRequests(this.host.parts.context)[this.request.id]?.state;
  }

  private ended(): void {
    this.close();
    warnNotOpen(this.storedState());
  }

  private async deny(): Promise<void> {
    const { parts, tellAgent } = this.host;
    if (this.run) {
      this.tab?.post();
      return;
    }
    const denied = await changeRunRequest(parts.context, this.request.id, 'waiting', {
      ...{ state: 'denied', endedAt: Date.now() },
    });
    if (!denied) {
      this.ended();
      return;
    }
    this.close();
    await tellAgent(this.environment, deniedRunText(denied));
  }

  /** Without a page, the user can still deny: an open request blocks the next one of the agent. */
  private async offerDeny(problem: string): Promise<void> {
    this.close();
    const deny = vscode.l10n.t('Deny');
    const answer = await vscode.window.showWarningMessage(
      messageText(
        vscode.l10n.t(
          'The workflow "{0}" of the request of {1} did not run: {2}',
          this.request.workflowId,
          this.request.agent,
          problem,
        ),
      ),
      deny,
    );
    if (answer === deny) {
      await this.deny();
    }
  }

  /** The normal review of a workflow. The page of the run comes only after Approve. */
  private async showReview(target: ReviewTarget): Promise<void> {
    const answer = await this.host.parts.showReview({
      ...target,
      signal: this.closing.signal,
      reload: async () => (await this.queue.change(() => this.load())).target,
    });
    if (this.isClosed()) {
      return;
    }
    if (answer === 'cancelled') {
      if (!this.tab) {
        await this.offerDeny(vscode.l10n.t('You did not approve it.'));
      }
      return;
    }
    const loaded = await this.queue.change(() => this.load());
    if (this.isClosed()) {
      return;
    }
    if (loaded.target) {
      this.problem = undefined;
      this.show(loaded.target);
    } else if (this.tab) {
      this.problem = loaded.problem;
      this.tab.post();
    } else {
      await this.offerDeny(loaded.problem);
    }
  }

  private async runOnce(detail: RunDetail): Promise<void> {
    const { tab, request } = this;
    if (!tab || this.run) {
      tab?.post();
      return;
    }
    if (this.storedState() !== 'waiting') {
      this.ended();
      return;
    }
    this.empty = [];
    const isCurrent = await tab.isCurrent(async () => {
      const loaded = await this.load();
      this.problem = loaded.target ? undefined : loaded.problem;
      return loaded.target;
    });
    if (!isCurrent) {
      return;
    }
    const { current } = tab;
    if (!current.run) {
      tab.post();
      void this.showReview(current).catch(showError);
      return;
    }
    const { fields, values } = current.run.input;
    this.empty = emptyNames({ fields: fields.fields, sources: new Map() }, values);
    if (this.empty.length > 0) {
      tab.post();
      return;
    }
    const { context } = this.host.parts;
    const started = await changeRunRequest(context, request.id, 'waiting', {
      ...{ state: 'running', detail },
    });
    // Reading takes time: the request can have ended, or the user closed the page.
    if (!started) {
      this.ended();
      return;
    }
    const run: ActiveRun = { controller: new AbortController(), steps: [], id: '' };
    this.run = run;
    tab.post();
    // Not awaited: Cancel must work during the run.
    void this.execute(run, started, current.run).catch(showError);
  }

  // ----- the run -----

  /** "request" is the stored one, with the choice of the user. */
  private async execute(
    active: ActiveRun,
    request: RunRequest,
    prepared: PreparedRun,
  ): Promise<void> {
    const { parts, tellAgent } = this.host;
    const { id, agent } = request;
    let finished: FinishedRun | 'running' | undefined;
    try {
      finished = await executeRun(parts, this.uri, prepared, {
        signal: AbortSignal.any([this.closing.signal, active.controller.signal]),
        agent,
        progress: (steps, current) => {
          this.showProgress(active, steps, current);
        },
      });
    } catch (error) {
      showError(error);
    }
    if (this.isWindowClosed) {
      return;
    }
    if (finished === 'running') {
      this.run = undefined;
      warn(vscode.l10n.t('This workflow already runs in another tab. Run it again after its end.'));
      try {
        await changeRunRequest(parts.context, id, 'running', { state: 'waiting' });
      } finally {
        this.tab?.post();
      }
      return;
    }
    const { run, agentRunId, storeError } = finished ?? {};
    const result = run?.state ?? 'failed';
    active.end = result;
    active.id = run?.id ?? '';
    delete active.current;
    if (run) {
      active.steps = run.steps.map(stepOf);
    }
    this.tab?.post();
    if (storeError !== undefined) {
      warn(vscode.l10n.t('The run could not be stored: {0}', errorText(storeError)));
    }
    let ended: RunRequest | undefined;
    try {
      ended = await changeRunRequest(parts.context, id, 'running', {
        ...{ state: 'finished', endedAt: Date.now(), result },
        ...(agentRunId === undefined ? {} : { runId: agentRunId }),
      });
    } catch (error) {
      showError(error);
      // The agent waits for this text. Without "runId", it does not name a tool that finds nothing.
      ended = { ...request, result };
    }
    if (ended) {
      await tellAgent(this.environment, finishedRunText(ended, run));
    }
  }

  /** A script reports a change ten times in a second. The page needs only the states. */
  private showProgress(
    active: ActiveRun,
    all: readonly StepRun[],
    current: string | undefined,
  ): void {
    const steps = all.filter(({ id }) => id !== current).map(stepOf);
    if (active.current !== current || active.steps.length !== steps.length) {
      active.steps = steps;
      if (current === undefined) {
        delete active.current;
      } else {
        active.current = current;
      }
      this.tab?.post();
    }
  }
}
