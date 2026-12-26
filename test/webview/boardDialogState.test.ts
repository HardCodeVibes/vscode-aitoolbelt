// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { applyOperations } from '../../src/boards/operations';
import { isBoardMessage, type BoardToWebview } from '../../src/boards/protocol';
import { boardRevision, cardRevision } from '../../src/boards/revision';
import type { Actor, Board, BoardOperation, Card, CardStatus } from '../../src/boards/types';
import {
  createDialogState,
  type BoardState,
  type Dialog,
  type Notice,
} from '../../src/webview/board/dialogState';
import { createRequests } from '../../src/webview/board/requests';

const AT = '2026-12-26T10:00:00Z';
const sam: Actor = { kind: 'user', name: 'Sam' };
const claude: Actor = { kind: 'agent', name: 'Claude Code' };
const CARD: Card = {
  id: 1,
  type: 'task',
  title: 'A',
  status: 'todo',
  priority: 'medium',
  description: 'D0',
  checklist: [{ text: 'x', done: false }],
  createdAt: AT,
  createdBy: sam,
};
const BOARD: Board = { version: 1, agentAccess: true, nextId: 3, cards: [CARD] };

const stateOf = (board: Board): BoardState => ({
  type: 'board',
  uri: 'file:///shop.ai-board',
  board: structuredClone(board),
  revisions: Object.fromEntries(board.cards.map((card) => [card.id, cardRevision(card)])),
  boardRevision: boardRevision(board),
  access: 'on',
  canSend: true,
  view: {
    filter: { text: '', types: [], priorities: [], blocked: false },
    collapsed: [],
    withoutEpicCollapsed: false,
  },
});
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) {
    await Promise.resolve();
  }
};

type Requests = ReturnType<typeof createRequests>;

function openPage(
  requests: Requests,
  storage: { value: unknown } = { value: undefined },
  isAlive = () => true,
) {
  const shown: { dialog: Dialog | undefined; notice: Notice | undefined } = {
    dialog: undefined,
    notice: undefined,
  };
  const actions = createDialogState({
    api: {
      postMessage: () => undefined,
      getState: () => storage.value,
      setState: (value) => {
        if (isAlive()) {
          storage.value = structuredClone(value);
        }
      },
    },
    requests,
    show: (dialog) => {
      shown.dialog = dialog;
    },
    notify: (notice) => {
      shown.notice = notice;
    },
    onEnd: () => undefined,
  });
  return { actions, shown, requests };
}

describe('the queue of the changes', () => {
  it('goes on after an error that nobody expects, and shows it', async () => {
    const sent: BoardOperation[] = [];
    const requests = createRequests(() => undefined);
    const { actions, shown } = openPage({
      ...requests,
      apply: ([operation]) => {
        if (operation) {
          sent.push(operation);
        }
        return sent.length === 1
          ? Promise.reject(new Error('Unexpected.'))
          : Promise.resolve({ type: 'applied', request: 1, ok: true, added: [] });
      },
    });
    actions.receive(stateOf(BOARD));
    actions.openCard(1);
    await actions.changeField('status', () => 'done');
    expect(shown.dialog?.error).toBe('The change failed. Look at the board and try again.');
    await actions.changeField('priority', () => 'high');
    expect(sent).toMatchObject([{ status: 'done' }, { priority: 'high' }]);
  });
});

/** The same numbers for the same seed (mulberry32). */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const RUNS = 300;
const STEPS = [
  ...['description', 'description', 'title', 'comment', 'send', 'status', 'check', 'save', 'save'],
  ...['agentText', 'agentText', 'agentField', 'mine', 'theirs', 'theirs', 'serve', 'serve'],
  ...['deliver', 'deliver', 'deliver', 'hide', 'delete', 'undo', 'new'],
  ...['notSaved', 'revert', 'saveFile'],
] as const;
type Step = (typeof STEPS)[number];
/** Ends with Use Theirs. By chance alone, two of them in one run are too rare. */
const CONFLICT: readonly Step[] = [
  ...(['description', 'agentText', 'save', 'serve', 'deliver', 'deliver', 'theirs'] as const),
];
const STATUSES: readonly CardStatus[] = ['todo', 'done', 'in-review'];

/**
 * A user, an agent and an extension that answers late, in a random order. The only promise that
 * counts: a typed text is in the dialog, on its way, or on the board. "problems" is empty then.
 */
async function play(
  seed: number,
): Promise<{ problems: string[]; keptTwice: boolean; notSaved: boolean }> {
  const random = randomOf(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const problems: string[] = [];
  const log: string[] = [];
  const storage: { value: unknown } = { value: undefined };
  /** All texts that were on the board at any time. */
  const history = new Set<string>();
  const seen = new Set<string>();
  const agentTexts = new Set<string>();
  const pending: { request: number; operations: BoardOperation[]; page: number }[] = [];
  let outbox: { page: number; message: BoardToWebview }[] = [];
  let typed: Partial<Record<'title' | 'description' | 'comment', string>> = {};
  const given: string[] = [];
  let board = BOARD;
  /** The document has this change, but the file does not. The view is read-only then. */
  let unsaved: Board | undefined;
  let willNotSave = false;
  let removed: Card | undefined;
  let count = 0;
  let page = 0;
  let keptTwice = false;
  let notSaved = false;

  const textsOf = ({ cards }: Board): string[] =>
    cards.flatMap(({ title, description = '', comments = [] }) => [
      title,
      description,
      ...comments.map(({ text }) => text),
    ]);
  const latest = (): BoardState =>
    unsaved ? { ...stateOf(unsaved), readOnly: 'Unsaved.' } : stateOf(board);
  const setBoard = (next: Board): void => {
    board = next;
    unsaved = undefined;
    textsOf(next).forEach((text) => history.add(text));
    outbox.push({ page, message: stateOf(next) });
  };
  const change = (operations: BoardOperation[], actor: Actor) => {
    const now = new Date(Date.parse(AT) + ++count * 1000).toISOString();
    return applyOperations(board, operations, { actor, now });
  };
  const load = () => {
    const own = ++page;
    const requests = createRequests((message) => {
      if (!isBoardMessage(message)) {
        problems.push('a wrong message');
      } else if (message.type === 'apply') {
        pending.push({ ...message, page: own });
      }
    });
    outbox = [{ page, message: latest() }];
    return openPage(requests, storage, () => own === page);
  };
  const deliver = async (): Promise<void> => {
    const next = outbox.shift();
    if (next?.page === page) {
      if (next.message.type === 'board') {
        textsOf(next.message.board).forEach((text) => seen.add(text));
        view.actions.receive(next.message);
      } else {
        view.requests.receive(next.message);
      }
      await settle();
    }
  };
  const serve = (): void => {
    const next = pending.shift();
    if (!next) {
      return;
    }
    const { request, operations } = next;
    const refuse = (error: string, more: { mayBeSaved?: true } = {}): void => {
      const message = { type: 'applied', request, ok: false, error, ...more } as const;
      outbox.push({ page: next.page, message });
    };
    if (unsaved) {
      refuse('The board has unsaved changes.');
      return;
    }
    const old = board.cards[0]?.description ?? '';
    const result = change(operations, sam);
    if (result.ok && willNotSave) {
      willNotSave = false;
      unsaved = result.board;
      refuse('It is not clear.', { mayBeSaved: true });
      outbox.push({ page, message: latest() });
      notSaved = true;
      return;
    }
    if (result.ok) {
      const [operation] = operations;
      const isText = operation?.op === 'edit' && operation.description !== undefined;
      if (isText && agentTexts.has(old) && !seen.has(old)) {
        problems.push('a text of the agent is gone that the user never saw');
      }
      setBoard(result.board);
    }
    outbox.push({
      page: next.page,
      message: result.ok
        ? { type: 'applied', request, ok: true, added: result.added.map(({ id }) => id) }
        : {
            type: 'applied',
            request,
            ok: false,
            error: result.error,
            ...(result.stale === undefined ? {} : { stale: result.stale }),
          },
    });
  };
  const agentEdits = (part: { description: string } | { priority: 'high' | 'low' }): void => {
    const [card] = unsaved ? [] : board.cards;
    const result =
      card && change([{ op: 'edit', id: card.id, rev: cardRevision(card), ...part }], claude);
    if (result?.ok) {
      setBoard(result.board);
    }
  };

  let view = load();
  await deliver();
  view.actions.openCard(1);
  const steps = 10 + Math.floor(random() * 40);
  const plan = seed % 3 === 0 ? [...CONFLICT, ...CONFLICT] : [];
  for (let index = 0; index < steps; index += 1) {
    const step = (random() < 0.8 ? plan.shift() : undefined) ?? pick(STEPS);
    log.push(step);
    const { actions, shown } = view;
    const text = `${step} ${++count};`;
    switch (step) {
      case 'description':
      case 'title':
        actions.openEditor(step);
        actions.setField(step, text);
        if (view.shown.dialog?.draft.changed[step] === text) {
          typed[step] = text;
        }
        break;
      case 'comment':
        actions.setText('new', text);
        if (view.shown.dialog?.draft.notes['new']?.text === text) {
          typed.comment = text;
        }
        break;
      case 'send':
        // With this mark, the dialog says that the user looks at the board first.
        if (shown.dialog?.draft.notes['new']?.sent === undefined) {
          void actions.sendNote('new', false);
        }
        break;
      case 'status': {
        const status = pick(STATUSES);
        void actions.changeField('status', () => status);
        break;
      }
      case 'check':
        void actions.check(0, 'x', random() < 0.5);
        break;
      case 'save':
        if (shown.dialog?.draft.sent === undefined) {
          actions.save();
        }
        break;
      case 'mine':
        if (shown.dialog?.hasConflict) {
          actions.keepMine();
        }
        break;
      case 'theirs':
        // Nothing happens when the card is deleted: then the button is not there.
        if (shown.dialog?.hasConflict) {
          const before = shown.dialog.draft.kept?.length ?? 0;
          actions.takeTheirs();
          const after = view.shown.dialog?.draft.kept?.length ?? 0;
          if (after > before) {
            given.push(...[typed.title, typed.description].filter((value) => value !== undefined));
            typed = typed.comment === undefined ? {} : { comment: typed.comment };
          }
          keptTwice ||= after > 1;
        }
        break;
      case 'agentText':
        agentTexts.add(text);
        agentEdits({ description: text });
        break;
      case 'agentField':
        agentEdits({ priority: pick(['high', 'low'] as const) });
        break;
      case 'serve':
        serve();
        break;
      case 'deliver':
        await deliver();
        break;
      case 'hide':
        actions.store();
        view = load();
        await deliver();
        break;
      case 'delete':
        if (!unsaved && board.cards.some(({ id }) => id === 1)) {
          removed = board.cards.find(({ id }) => id === 1);
          setBoard({ ...board, cards: board.cards.filter(({ id }) => id !== 1) });
        }
        break;
      case 'undo':
        if (!unsaved && removed) {
          setBoard({ ...board, cards: [removed, ...board.cards] });
          removed = undefined;
        }
        break;
      case 'notSaved':
        willNotSave = true;
        break;
      case 'revert':
      case 'saveFile':
        if (unsaved) {
          setBoard(step === 'revert' ? board : unsaved);
        }
        break;
      case 'new':
        if (!shown.dialog) {
          actions.open({ kind: 'new', status: 'todo' });
        }
        break;
    }
    await settle();
    const places = JSON.stringify([view.shown.dialog?.draft, pending]);
    for (const value of [...given, ...Object.values(typed)]) {
      if (!places.includes(value) && !history.has(value)) {
        problems.push(`lost: ${value}`);
      }
    }
    if (problems.length > 0) {
      break;
    }
  }
  if (unsaved) {
    setBoard(board);
  }
  willNotSave = false;
  while (pending.length > 0 || outbox.length > 0) {
    serve();
    await deliver();
    await settle();
  }
  const comments = board.cards.flatMap((card) => card.comments ?? []).map(({ text }) => text);
  if (new Set(comments).size !== comments.length) {
    problems.push('a comment is there twice');
  }
  const { dialog } = view.shown;
  if (dialog?.isSaving || (dialog?.sending.length ?? 0) > 0) {
    problems.push('the dialog waits for ever');
  }
  // Stops the timer of the page.
  view.actions.store();
  return {
    problems: problems.map((problem) => `${seed}: ${problem} (${log.join()})`),
    keptTwice,
    notSaved,
  };
}

describe('a random order of clicks, answers and changes of an agent', () => {
  it('loses no typed text', async () => {
    const problems: string[] = [];
    let keptTwice = 0;
    let notSaved = 0;
    for (let seed = 1; seed <= RUNS; seed += 1) {
      const result = await play(seed);
      problems.push(...result.problems);
      keptTwice += result.keptTwice ? 1 : 0;
      notSaved += result.notSaved ? 1 : 0;
    }
    expect(problems.slice(0, 3)).toEqual([]);
    // Else the test does not try what it should.
    expect(keptTwice).toBeGreaterThan(10);
    expect(notSaved).toBeGreaterThan(10);
  });
});
