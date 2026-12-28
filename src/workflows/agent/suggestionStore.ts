// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the workflows that agents suggest (vscode_submit_workflow). The rules are like those of the reviews
// of apps (apps/reviewStore.ts), but the limit of open suggestions counts for each next round too. Every
// limit here stops a possible endless loop between an agent and VS Code.

import { isData, type Data } from '../../api/data';

/** workspaceState key of the suggestions. */
export const SUGGESTIONS_KEY = 'aitoolbelt.workflows.suggestions';
/** A round above this number is refused, and it closes and blocks the suggestion. */
export const MAX_SUGGESTION_ROUNDS = 20;
/** Suggestions per environment that wait for the user. At this number, no new round can start. */
export const MAX_OPEN_SUGGESTIONS = 3;
/** Suggestions end this long after their last change. */
export const SUGGESTION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const STATES = ['pending', 'changesRequested', 'rejected', 'saved'] as const;

/** "pending" waits for the user. */
export type SuggestionState = (typeof STATES)[number];

export interface StepComment {
  /** The id of the step. */
  step: string;
  text: string;
}

export interface Suggestion {
  id: string;
  /** The URI (toString) of the coding environment folder. */
  environment: string;
  /** For the user, for example "Claude Code". */
  agent: string;
  /** Normalized container path of the workflow file. */
  path: string;
  workflowId: string;
  /** Exactly what the agent sent. */
  workflow: Data;
  /** Of the workflow that the agent wants to change. undefined: a new workflow. */
  revision?: string;
  /** For a new file: the link to the OpenAPI file, relative to the workflow file. */
  openapi?: string;
  /** Text of the agent for this round. It can have line breaks and invisible characters. */
  message?: string;
  /** 1 for the first one. */
  round: number;
  state: SuggestionState;
  /** Of the user, about this round. */
  comment?: string;
  stepComments?: StepComment[];
  updatedAt: number;
  /** The round limit closed it. Every new round is refused until the user allows it again. */
  blocked?: boolean;
}

export type Suggestions = Readonly<Record<string, Suggestion>>;

export type NewSuggestion = Pick<
  Suggestion,
  'environment' | 'agent' | 'path' | 'workflowId' | 'workflow' | 'revision' | 'openapi' | 'message'
>;

export interface Decision {
  state: Exclude<SuggestionState, 'pending'>;
  comment?: string;
  stepComments?: StepComment[];
}

/**
 * Why a suggestion is refused. "open": the last round waits for the user. "tooMany": other suggestions
 * wait. "lastRound": this call closed the suggestion. "blocked": an earlier call did.
 */
export type SubmitRefusal = 'open' | 'tooMany' | 'lastRound' | 'blocked';

export type SubmitResult =
  | { ok: true; suggestions: Suggestions; suggestion: Suggestion }
  /** "suggestion" is the one of the same workflow, if there is one. */
  | { ok: false; suggestions: Suggestions; reason: SubmitRefusal; suggestion?: Suggestion };

const isOptional = (value: unknown, type: 'string' | 'boolean'): boolean =>
  value === undefined || typeof value === type;

function isSuggestion(value: unknown): value is Suggestion {
  if (!isData(value)) {
    return false;
  }
  const { round, state, workflow, workflowId, stepComments, updatedAt, blocked } = value;
  return (
    ['id', 'environment', 'agent', 'path', 'workflowId'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    isData(workflow) &&
    workflow['id'] === workflowId &&
    ['revision', 'openapi', 'message', 'comment'].every((key) =>
      isOptional(value[key], 'string'),
    ) &&
    Number.isInteger(round) &&
    (round as number) >= 1 &&
    STATES.some((known) => known === state) &&
    (stepComments === undefined ||
      (Array.isArray(stepComments) &&
        stepComments.every(
          (item) =>
            isData(item) && typeof item['step'] === 'string' && typeof item['text'] === 'string',
        ))) &&
    typeof updatedAt === 'number' &&
    isOptional(blocked, 'boolean')
  );
}

/** The suggestions of a stored value. Broken and ended ones are dropped. */
export function readSuggestions(value: unknown, now: number): Suggestions {
  if (!isData(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, Suggestion] =>
        isSuggestion(entry[1]) &&
        entry[1].id === entry[0] &&
        now - entry[1].updatedAt <= SUGGESTION_MAX_AGE_MS,
    ),
  );
}

const withSuggestion = (suggestions: Suggestions, suggestion: Suggestion): Suggestions => ({
  ...suggestions,
  [suggestion.id]: suggestion,
});

/**
 * One round of a workflow. Every new round needs a decision of the user first. After "changesRequested"
 * the next round starts, and after "rejected" or "saved" a new suggestion.
 */
export function submitSuggestion(
  suggestions: Suggestions,
  next: NewSuggestion,
  now: number,
  newId: () => string,
): SubmitResult {
  const ofEnvironment = Object.values(suggestions).filter(
    ({ environment }) => environment === next.environment,
  );
  const same = ofEnvironment.filter(
    ({ path, workflowId }) => path === next.path && workflowId === next.workflowId,
  );
  const refused = (reason: SubmitRefusal, suggestion?: Suggestion): SubmitResult => ({
    ...{ ok: false, suggestions, reason },
    ...(suggestion ? { suggestion } : {}),
  });

  const blocked = same.find((item) => item.blocked);
  if (blocked) {
    return refused('blocked', blocked);
  }
  const pending = same.find(({ state }) => state === 'pending');
  if (pending) {
    return refused('open', pending);
  }
  const last = same.find(({ state }) => state === 'changesRequested');
  if (last && last.round >= MAX_SUGGESTION_ROUNDS) {
    const closed: Suggestion = { ...last, state: 'rejected', blocked: true, updatedAt: now };
    return {
      ok: false,
      suggestions: withSuggestion(suggestions, closed),
      reason: 'lastRound',
      suggestion: closed,
    };
  }
  const open = ofEnvironment.filter(({ state }) => state === 'pending').length;
  if (open >= MAX_OPEN_SUGGESTIONS) {
    return refused('tooMany');
  }
  const suggestion: Suggestion = {
    ...next,
    id: last?.id ?? newId(),
    round: (last?.round ?? 0) + 1,
    state: 'pending',
    updatedAt: now,
  };
  return { ok: true, suggestions: withSuggestion(suggestions, suggestion), suggestion };
}

/** The decision of the user about the current round. Only a pending suggestion changes. */
export function decideSuggestion(
  suggestions: Suggestions,
  id: string,
  decision: Decision,
  now: number,
): Suggestions {
  const suggestion = suggestions[id];
  return suggestion?.state === 'pending'
    ? withSuggestion(suggestions, { ...suggestion, ...decision, updatedAt: now })
    : suggestions;
}

/** The user allows new suggestions for a workflow that the round limit blocked. The next one is new. */
export function unblockSuggestion(suggestions: Suggestions, id: string, now: number): Suggestions {
  const suggestion = suggestions[id];
  return suggestion?.blocked
    ? withSuggestion(suggestions, { ...suggestion, blocked: false, updatedAt: now })
    : suggestions;
}
