// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The page for a workflow that an agent suggests, and its notification. Only a click of the user saves the
// workflow or sends a text to the agent, once per click. Nothing here runs a workflow.

import * as vscode from 'vscode';

import { showError, warn } from '../../api/dialogs';
import { itemText, messageText } from '../../archives/visibleText';
import { ensureTrusted } from '../../utils/trust';
import { type ReadWorkflows, readWorkflows } from '../format';
import { withMarks } from '../hiddenMarks';
import { coveredServer, hostsOfWorkflow } from '../hosts';
import { OpenApiFinder } from '../openApiSource';
import { applySuggestion, problemLine } from '../operations';
import type { WorkflowReviewFromWebview } from '../reviewProtocol';
import { ReviewTab } from '../reviewTab';
import { reviewTargetOf } from '../reviewTarget';
import { reviewContentOf } from '../reviewView';
import { workflowHash, workflowRevision } from '../revision';
import type { Workflow } from '../types';
import { WorkflowInput } from '../workflowInput';
import type { ReviewTarget, WorkflowParts } from '../workflowParts';
import type { AgentReviewItem, AgentReviews, TellAgent } from './agentUi';
import {
  type Decision,
  decideSuggestion,
  MAX_SUGGESTION_ROUNDS,
  type StepComment,
  type Suggestion,
  unblockSuggestion,
} from './suggestionStore';
import { decidedText } from './toolTexts';
import { resolveWorkflowFile, shownPath } from './workflowFiles';
import { getSuggestions, onSuggestionNeedsUser, updateSuggestions } from './workflowTools';

type ReadFile = Extract<ReadWorkflows, { ok: true }>;
type DecideMessage = Extract<WorkflowReviewFromWebview, { type: 'decide' }>;
type Comments = Pick<Decision, 'comment' | 'stepComments'>;

/** The suggestion, and how the file would be with it. */
interface SuggestionTarget extends ReviewTarget {
  suggestion: Suggestion;
  /** The revision of the workflow that is in the file now. null: it is not there. */
  base: string | null;
  isNewFile: boolean;
  /**
   * What the page compares with, and the server of the file that belongs to it: the workflow in the file, but
   * only when the user approved it. Else the last approved version, or nothing.
   */
  saved?: Workflow;
  savedServer?: string;
  /** See "unapproved" of ReviewSuggestion. */
  unapproved?: 'content' | 'host';
  /** The real hosts that "saved" does not have. */
  newHosts: string[];
}

type Compared = Pick<SuggestionTarget, 'saved' | 'savedServer' | 'unapproved' | 'newHosts'>;

type Loaded = { ok: true; target: SuggestionTarget } | { ok: false; problem: string };

function viewOf(target: SuggestionTarget) {
  const { suggestion, workflow, server, serverSource, fileServer, saved, savedServer } = target;
  const { agent, message, round, openapi } = suggestion;
  const { base, unapproved } = target;
  return {
    content: reviewContentOf({
      workflow,
      server,
      serverSource,
      fileServer,
      // Not the state of an approval: it says if there is a comparison.
      state: saved ? 'changed' : 'new',
      hosts: target.hosts,
      newHosts: target.newHosts,
      saved,
      savedServer,
      file: shownPath(suggestion),
    }),
    suggestion: {
      agent,
      ...(message === undefined ? {} : { message: withMarks(message) }),
      ...{ round, maxRounds: MAX_SUGGESTION_ROUNDS, isNewFile: target.isNewFile },
      isInFile: base !== null,
      ...(unapproved === undefined ? {} : { unapproved }),
      ...(target.isNewFile && openapi !== undefined ? { openapi: withMarks(openapi) } : {}),
    },
  };
}

/**
 * All that the page shows, and all that a save covers. The place too: after a rename of the folder, a save
 * to the old one would be refused each time.
 */
const isSame = (a: SuggestionTarget, b: SuggestionTarget): boolean => {
  const [first, second] = [a, b].map((target) =>
    JSON.stringify([
      ...[viewOf(target), target.uri.toString(), target.hash, target.base],
      [...target.hosts].sort(),
    ]),
  );
  return first === second;
};

/** undefined: the comments do not fit to the workflow. Only a broken page sends them. */
function commentsOf(message: DecideMessage, { workflow }: SuggestionTarget): Comments | undefined {
  const steps = new Set(workflow.steps.map(({ id }) => id));
  const stepComments: StepComment[] = [];
  for (const { step, text } of message.stepComments) {
    // "delete": each step can have only one.
    if (!steps.delete(step)) {
      return undefined;
    }
    if (text.trim() !== '') {
      stepComments.push({ step, text: text.trim() });
    }
  }
  const comment = message.comment.trim();
  return {
    ...(comment === '' ? {} : { comment }),
    ...(stepComments.length === 0 ? {} : { stepComments }),
  };
}

/** The suggestions of this window: their notifications and their pages, one per suggestion. */
export class SuggestionPages implements AgentReviews, vscode.Disposable {
  private readonly tabs = new Map<string, ReviewTab<SuggestionTarget>>();
  private readonly finder: OpenApiFinder;
  private readonly listener: vscode.Disposable;

  constructor(
    private readonly parts: WorkflowParts,
    private readonly tellAgent: TellAgent,
  ) {
    this.finder = new OpenApiFinder(parts.context.workspaceState);
    this.listener = onSuggestionNeedsUser((suggestion) => {
      void this.notify(suggestion).catch(showError);
    });
  }

  dispose(): void {
    this.listener.dispose();
    for (const id of [...this.tabs.keys()]) {
      this.close(id);
    }
  }

  /** The ones that wait for the user, for the list of the command. */
  items(folders: readonly vscode.WorkspaceFolder[]): AgentReviewItem[] {
    return Object.values(getSuggestions(this.parts.context)).flatMap((suggestion) => {
      const folder = folders.find(({ uri }) => uri.toString() === suggestion.environment);
      const isBlocked = suggestion.blocked === true;
      if (!folder || !(isBlocked || suggestion.state === 'pending')) {
        return [];
      }
      return [
        {
          label: (isBlocked ? '$(circle-slash) ' : '$(eye) ') + itemText(suggestion.workflowId),
          description: itemText(
            vscode.l10n.t('{0}, round {1}', suggestion.agent, suggestion.round),
          ),
          detail: [
            itemText(folder.name),
            itemText(shownPath(suggestion)),
            isBlocked
              ? vscode.l10n.t('Blocked: too many rounds')
              : vscode.l10n.t('Waiting for your review'),
          ].join(' - '),
          open: () => (isBlocked ? this.offerUnblock(suggestion, true) : this.open(suggestion.id)),
        },
      ];
    });
  }

  /**
   * The text has no round: VS Code replaces an older notification with the same text, so the ones of
   * several rounds never stack.
   */
  private async notify(suggestion: Suggestion): Promise<void> {
    const { id, agent, workflowId } = suggestion;
    if (suggestion.blocked) {
      this.close(id);
      await this.offerUnblock(suggestion, false);
      return;
    }
    if (await this.refresh(id)) {
      return;
    }
    const review = vscode.l10n.t('Review');
    const answer = await vscode.window.showInformationMessage(
      messageText(
        vscode.l10n.t(
          '{0} suggests the workflow "{1}" for {2}.',
          agent,
          workflowId,
          shownPath(suggestion),
        ),
      ),
      review,
    );
    if (answer === review) {
      await this.open(id);
    }
  }

  private async offerUnblock({ id, agent, workflowId }: Suggestion, modal: boolean): Promise<void> {
    const allow = vscode.l10n.t('Allow New Suggestions');
    const answer = await vscode.window.showWarningMessage(
      messageText(
        vscode.l10n.t(
          '{0} suggested the workflow "{1}" too often. New suggestions for it are blocked.',
          agent,
          workflowId,
        ),
      ),
      { modal },
      allow,
    );
    if (answer === allow) {
      await updateSuggestions(this.parts.context, (all) => unblockSuggestion(all, id, Date.now()));
      void vscode.window.showInformationMessage(
        messageText(vscode.l10n.t('The agent can suggest the workflow "{0}" again.', workflowId)),
      );
    }
  }

  // ----- the page -----

  private close(id: string): void {
    const tab = this.tabs.get(id);
    this.tabs.delete(id);
    tab?.close();
  }

  /** Shows a new round in an open page. false: there is no page, or it cannot show it. */
  private async refresh(id: string): Promise<boolean> {
    const suggestion = this.tabs.has(id) ? this.pending(id) : undefined;
    const loaded = suggestion && (await this.load(suggestion));
    const tab = this.tabs.get(id);
    if (!tab) {
      return false;
    }
    if (!loaded?.ok) {
      this.close(id);
      return false;
    }
    tab.show(loaded.target);
    return true;
  }

  private async open(id: string): Promise<void> {
    // It has the newest round, and a save reads the file again.
    const shown = this.tabs.get(id);
    if (shown) {
      shown.reveal();
      return;
    }
    if (!(await ensureTrusted(vscode.l10n.t('Trust this folder to review workflows.'), false))) {
      return;
    }
    const suggestion = this.pending(id);
    const loaded = suggestion && (await this.load(suggestion));
    if (suggestion && loaded?.ok === false) {
      await this.offerReject(suggestion, loaded.problem);
      return;
    }
    if (!loaded?.ok || !this.isOpen(loaded.target.suggestion)) {
      warn(vscode.l10n.t('This suggestion is not open anymore.'));
      return;
    }
    // Two clicks can wait for the file at the same time.
    const other = this.tabs.get(id);
    if (other) {
      other.reveal();
      return;
    }
    const tab: ReviewTab<SuggestionTarget> = new ReviewTab(
      {
        extensionUri: this.parts.context.extensionUri,
        isSame,
        viewOf,
        receive: async (message) => {
          if (message.type === 'decide') {
            await tab.decide(message.version, (target) => this.decide(tab, message, target));
          }
        },
        // It decides nothing: the command opens the page again.
        closed: () => {
          this.tabs.delete(id);
        },
      },
      loaded.target,
    );
    this.tabs.set(id, tab);
  }

  /** Without a page, the user can still reject: an open suggestion counts for the limit of the agent. */
  private async offerReject(suggestion: Suggestion, problem: string): Promise<void> {
    const reject = vscode.l10n.t('Reject');
    const answer = await vscode.window.showWarningMessage(
      messageText(
        vscode.l10n.t('The workflow "{0}" cannot be shown: {1}', suggestion.workflowId, problem),
      ),
      reject,
    );
    if (answer === reject) {
      await this.answer(suggestion, { state: 'rejected' });
    }
  }

  private pending(id: string): Suggestion | undefined {
    const suggestion = getSuggestions(this.parts.context)[id];
    return suggestion?.state === 'pending' ? suggestion : undefined;
  }

  /** The user can still decide about exactly this round. */
  private isOpen({ id, round }: Suggestion): boolean {
    return this.pending(id)?.round === round;
  }

  /** Reads the file, and builds the page from how the file would be after the save. */
  private async load(suggestion: Suggestion): Promise<Loaded> {
    const { path, workflow: data, workflowId } = suggestion;
    const file = shownPath(suggestion);
    const environment = vscode.Uri.parse(suggestion.environment, true);
    const place = await resolveWorkflowFile(environment, path, {
      ...{ mayBeNew: true, mustBeOpen: false },
    });
    if (!place.ok) {
      return {
        ok: false,
        problem: vscode.l10n.t(
          'Workflows cannot be saved in {0}, for example because it is a link.',
          file,
        ),
      };
    }
    const uri = place.value;
    const state = await this.parts.service.read(uri);
    if (!state.ok && state.reason !== 'missing') {
      return {
        ok: false,
        problem:
          state.reason === 'typing'
            ? vscode.l10n.t('{0} has unsaved changes. Save or undo them, then try again.', file)
            : vscode.l10n.t('{0} cannot be read. Correct the file, then try again.', file),
      };
    }
    const base = state.ok ? (workflowRevision(state.raw, workflowId) ?? null) : null;
    const openapi = state.ok ? undefined : suggestion.openapi;
    const applied = applySuggestion(state.ok ? state.text : '', data, base, openapi);
    const after = applied.ok ? readWorkflows(applied.text) : undefined;
    const workflow = after?.ok && after.file.workflows.find(({ id }) => id === workflowId);
    if (!after?.ok || !workflow) {
      const reason = !applied.ok && applied.reason === 'broken' ? problemLine(applied.problem) : '';
      return {
        ok: false,
        problem: vscode.l10n.t('The workflow does not fit into {0}. {1}', file, reason).trim(),
      };
    }
    const input = new WorkflowInput(this.parts.context, this.parts.secrets, uri, () => undefined);
    try {
      await input.loadFolders();
      const openApi = await this.finder.find(uri, after.file.openapi, input.root());
      const around = await input.surroundings(after.file, openApi);
      const server = await input.filledServer(workflow, around);
      const target = await reviewTargetOf(this.parts, uri, workflow, { ...after, around }, server);
      const inFile = state.ok && state.file.workflows.find(({ id }) => id === workflowId);
      const compared = inFile
        ? this.comparedWith(target, inFile, state, await input.filledServer(inFile, around))
        : { newHosts: [] };
      return {
        ok: true,
        target: {
          ...target,
          ...compared,
          ...{ suggestion, base, isNewFile: !state.ok },
        },
      };
    } finally {
      input.dispose();
    }
  }

  /**
   * An agent can write into the file. So the version there counts only when the user approved it: else its
   * changes would look like something that the user knows already.
   */
  private comparedWith(
    { key, hosts }: ReviewTarget,
    inFile: Workflow,
    { file, raw }: ReadFile,
    server: string | undefined,
  ): Compared {
    const { approvals } = this.parts;
    const { id } = inFile;
    const known = hostsOfWorkflow(inFile, server).hosts;
    const state = approvals.check(key, id, workflowHash(inFile, raw), known);
    const isApproved = state === 'approved';
    const saved = isApproved ? inFile : approvals.approved(key, id);
    const savedServer = isApproved
      ? coveredServer(inFile, file.server)
      : approvals.approvedServer(key, id);
    return {
      ...(saved ? { saved } : {}),
      ...(savedServer === undefined ? {} : { savedServer }),
      ...(isApproved ? {} : { unapproved: state === 'newHost' ? 'host' : 'content' }),
      newHosts: isApproved
        ? hosts.filter((host) => !known.includes(host))
        : // Before the first approval, all of them are new: a mark would say nothing.
          state === 'new'
          ? []
          : approvals.newHosts(key, id, hosts),
    };
  }

  // ----- decisions -----

  private async decide(
    tab: ReviewTab<SuggestionTarget>,
    message: DecideMessage,
    target: SuggestionTarget,
  ): Promise<void> {
    const comments = commentsOf(message, target);
    if (!comments) {
      tab.post();
    } else if (message.decision === 'save') {
      await this.save(tab, target, comments);
    } else {
      const state = message.decision === 'reject' ? 'rejected' : 'changesRequested';
      await this.answer(target.suggestion, { state, ...comments });
    }
  }

  private async save(
    tab: ReviewTab<SuggestionTarget>,
    target: SuggestionTarget,
    comments: Comments,
  ): Promise<void> {
    const { suggestion, uri, base, hosts, fileServer, isNewFile } = target;
    if (!this.isOpen(suggestion)) {
      this.ended(suggestion);
      return;
    }
    const reload = async (): Promise<SuggestionTarget | undefined> => {
      const loaded = await this.load(suggestion);
      return loaded.ok ? loaded.target : undefined;
    };
    const isCurrent = await tab.isCurrent(reload);
    // Reading takes time: the store can have changed. The service of the files does not know it.
    if (!this.isOpen(suggestion)) {
      this.ended(suggestion);
      return;
    }
    if (!isCurrent) {
      return;
    }
    const openapi = isNewFile ? suggestion.openapi : undefined;
    const { service } = this.parts;
    const result = await service.saveSuggestion(
      ...([uri, suggestion.workflow, base, hosts, openapi, fileServer] as const),
    );
    if (!result.ok) {
      if (result.stale) {
        const now = await reload();
        tab.show(now ?? target, now ? 'changed' : 'unreadable');
        return;
      }
      // The suggestion stays open, and the page can be used again.
      throw new Error(messageText(result.message));
    }
    void vscode.window.showInformationMessage(
      messageText(
        vscode.l10n.t(
          'The workflow "{0}" was saved in {1}. It did not run.',
          suggestion.workflowId,
          shownPath(suggestion),
        ),
      ),
    );
    await this.answer(suggestion, { state: 'saved', ...comments });
  }

  /** Stores the decision, closes the page and sends one text to the agent. */
  private async answer(suggestion: Suggestion, decision: Decision): Promise<void> {
    const { id } = suggestion;
    let isStored: boolean | undefined;
    await updateSuggestions(this.parts.context, (all) => {
      // Only a pending one of this round: checked here, no other change can come in between.
      isStored = all[id]?.state === 'pending' && all[id].round === suggestion.round;
      return isStored ? decideSuggestion(all, id, decision, Date.now()) : all;
    });
    // A saved workflow is in the file, so the agent must know it in every case.
    if (!isStored && decision.state !== 'saved') {
      this.ended(suggestion);
      return;
    }
    this.close(id);
    await this.tellAgent(
      vscode.Uri.parse(suggestion.environment, true),
      decidedText({ ...suggestion, ...decision }),
    );
  }

  private ended({ id, round }: Suggestion): void {
    // A page of a newer round stays, with its comments.
    if (this.tabs.get(id)?.current.suggestion.round === round) {
      this.close(id);
    }
    warn(
      vscode.l10n.t(
        'This suggestion is not open anymore: it was decided, it ended after 7 days, or the agent sent a new round. Nothing was saved, and nothing was sent to the agent.',
      ),
    );
  }
}
