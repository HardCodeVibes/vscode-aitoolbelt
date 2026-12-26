// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { BoardFromWebview, BoardToWebview } from '../../boards/protocol';
import {
  changesOf,
  commentOf,
  emptyDraft,
  hasNewerText,
  hasText,
  isDraft,
  isEmpty,
  isTyped,
  movedPosition,
  noteKey,
  noteProblem,
  fieldOperation,
  createdCard,
  isPosted,
  nextCommentId,
  operationOf,
  pointsProblem,
  restOfNew,
  placeOf,
  problemsOf,
  valuesOf,
  withField,
  withOwnChange,
  withoutChanges,
  withoutKept,
  withoutSame,
  withoutSaved,
  withTheirs,
  type CardFields,
  type Draft,
  type EditorName,
  type FieldName,
  type InstantName,
  type Note,
  type Place,
  type Target,
} from '../../boards/cardDraft';
import { LIMITS, type BoardOperation } from '../../boards/types';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import type { Applied, createRequests } from './requests';

export type BoardState = Extract<BoardToWebview, { type: 'board' }>;

/** A question inside of the dialog. The first button of it does nothing. */
export type Question =
  /** "next" opens after the dialog is closed. */
  | { kind: 'close'; next?: Target }
  | { kind: 'discardChanges' }
  | { kind: 'discardNote'; key: string }
  | { kind: 'deleteCard' }
  | { kind: 'deleteComment'; id: number; createdAt: string; name: string }
  | { kind: 'send' };

export interface Dialog {
  /** Another one for each time that a dialog opens. */
  session: number;
  draft: Draft;
  isSaving: boolean;
  /** The card has changed since the user typed. */
  hasConflict: boolean;
  error: string | undefined;
  question: Question | undefined;
  /** The texts (see "textOf") that wait for the answer of the extension. */
  sending: readonly string[];
  attaching: readonly string[];
  /** The draft is too large to survive a hidden tab. */
  isTooLarge: boolean;
}

/** Something for the user that belongs to no field. "link" can be copied. */
export interface Notice {
  text: string;
  link?: string;
}

export type DialogActions = ReturnType<typeof createDialogState>;

/** The page is gone when its tab is hidden. */
const STORE_DELAY_MS = 300;
const MAX_STORED = 1_000_000;

/** The draft of the description has this key. All others are keys of notes. */
export const DESCRIPTION = 'description';

interface Anchor {
  session: number;
  key: string;
  position: number;
}

interface Stored {
  board: string;
  draft: Draft;
  /** A newer draft was too large to be stored. */
  isOld?: boolean;
}

function readStored(value: unknown, board: string): Stored | undefined {
  const stored = value as Partial<Stored> | null | undefined;
  return stored?.board === board && isDraft(stored.draft)
    ? { board, draft: stored.draft, isOld: stored.isOld === true }
    : undefined;
}

function withSent<T extends { sent?: number }>(value: T, sent: number | undefined): T {
  const next = { ...value };
  delete next.sent;
  return sent === undefined ? next : { ...next, sent };
}

/** What the user typed, to see if it is another text later. */
const typedOf = ({ changed, points, notes }: Draft): string =>
  JSON.stringify([changed, points, Object.entries(notes).map(([key, { text }]) => [key, text])]);

function readBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve((reader.result as string).replace(/^[^,]*,/, ''));
    };
    reader.onerror = () => {
      reject(new Error(t('The image could not be read.')));
    };
    reader.readAsDataURL(file);
  });
}

/**
 * The state of the dialog. It lives outside of the components, so a text survives a new board, a
 * broken file and a deleted card. One dialog is open at a time.
 */
export function createDialogState(options: {
  api: VsCodeApi<BoardFromWebview, unknown>;
  requests: ReturnType<typeof createRequests>;
  show: (dialog: Dialog | undefined) => void;
  notify: (notice: Notice | undefined) => void;
  /** The dialog is closed. The focus goes to the card, if there is one. */
  onEnd: (card: number | undefined) => void;
}) {
  const { api, requests, show, notify, onEnd } = options;
  let board: BoardState | undefined;
  let dialog: Dialog | undefined;
  let session = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextFocus: string | undefined;
  /** Where a link goes when its answer comes. The places move with the text. */
  const anchors = new Set<Anchor>();
  /** The last error that does not say if the change is saved. A new board can answer it. */
  let unclearError: string | undefined;
  /** Changes of a card run one after the other: each needs the revision of the one before. */
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (job: () => Promise<void>): Promise<void> => {
    const of = session;
    const next = queue.then(job).catch(() => {
      // The changes after this one must still run.
      fail(of, t('The change failed. Look at the board and try again.'));
    });
    queue = next;
    return next;
  };

  const store = (): void => {
    if (timer === undefined) {
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    if (!dialog || !board) {
      return;
    }
    const value: Stored = { board: board.uri, draft: dialog.draft };
    const isTooLarge = JSON.stringify(value).length > MAX_STORED;
    const stored = isTooLarge ? readStored(api.getState(), board.uri) : value;
    if (stored) {
      api.setState(isTooLarge ? { ...stored, isOld: true } : value);
    }
    if (isTooLarge !== dialog.isTooLarge) {
      dialog = { ...dialog, isTooLarge };
      show(dialog);
    }
  };
  const set = (next: Dialog | undefined): void => {
    const isNewDraft = next?.draft !== dialog?.draft;
    dialog = next;
    show(next);
    if (!next) {
      clearTimeout(timer);
      timer = undefined;
      api.setState(undefined);
    } else if (isNewDraft) {
      timer ??= setTimeout(store, STORE_DELAY_MS);
    }
  };
  const update = (part: Partial<Dialog>): void => {
    if (dialog) {
      set({ ...dialog, ...part });
    }
  };
  const setDraft = (draft: Draft): void => {
    update({ draft });
  };
  /** Undefined: no dialog, or its card is gone. */
  const place = (): Place | undefined => dialog && board && placeOf(dialog.draft.target, board);
  /** After an "await": the dialog can be closed, or another one can be open. */
  const isOpen = (of: number): boolean => dialog?.session === of;
  const isReadOnly = (): boolean => board?.readOnly !== undefined;

  const begin = (draft: Draft): void => {
    session += 1;
    set({
      session,
      draft,
      isSaving: false,
      hasConflict: false,
      error: undefined,
      question: undefined,
      sending: [],
      attaching: [],
      isTooLarge: false,
    });
  };
  const end = (card?: number): void => {
    const target = dialog?.draft.target;
    set(undefined);
    onEnd(
      card ??
        (target?.kind === 'card' ? target.id : target?.kind === 'new' ? target.parent : undefined),
    );
  };
  /**
   * What the typed text is compared with, to see if it is saved. Undefined for a read-only board:
   * it can come from a document that is not saved, and the user can still take that back.
   */
  const savedPlace = (): Place | undefined => (isReadOnly() ? undefined : place());
  const isTypedText = (): boolean => dialog !== undefined && hasText(dialog.draft, savedPlace());

  // ---------- texts that can get a link ----------

  /** Undefined: there is no such field now. */
  const textOf = (key: string): string | undefined => {
    const here = place();
    if (!dialog || !here) {
      return undefined;
    }
    const { draft } = dialog;
    if (key !== DESCRIPTION) {
      return key === 'new' && here.card ? (draft.notes[key]?.text ?? '') : draft.notes[key]?.text;
    }
    return draft.target.kind !== 'card' || draft.open.includes(DESCRIPTION)
      ? valuesOf(draft, here).description
      : undefined;
  };
  const setText = (key: string, text: string): void => {
    const before = textOf(key);
    if (before === undefined) {
      return;
    }
    for (const anchor of anchors) {
      if (anchor.session === session && anchor.key === key) {
        anchor.position = movedPosition(before, text, anchor.position, 'before');
      }
    }
    writeText(key, text);
  };
  /** Puts a link at its place. Links that were asked for later at the same place come behind it. */
  const putLink = (own: Anchor, text: string, link: string): void => {
    let isLater = false;
    for (const anchor of anchors) {
      if (anchor === own) {
        isLater = true;
      } else if (
        anchor.session === own.session &&
        anchor.key === own.key &&
        (anchor.position > own.position || (isLater && anchor.position === own.position))
      ) {
        anchor.position += link.length;
      }
    }
    writeText(own.key, text.slice(0, own.position) + link + text.slice(own.position));
  };
  /** Does not move the places of the links. */
  const writeText = (key: string, text: string): void => {
    const here = place();
    if (!dialog || !here) {
      return;
    }
    const { draft } = dialog;
    if (key === DESCRIPTION) {
      setDraft(withField(draft, here, DESCRIPTION, text));
    } else {
      const note: Note = { ...(draft.notes[key] ?? { kind: 'new' }), text };
      // What comes after an empty field is another text: it was not sent.
      setNote(key, text === '' ? withSent(note, undefined) : note);
    }
  };
  const attach = async (
    key: string,
    position: number,
    ask: () => Promise<string | undefined>,
  ): Promise<void> => {
    if (!dialog || isReadOnly()) {
      return;
    }
    const anchor = { session, key, position };
    anchors.add(anchor);
    update({ attaching: [...dialog.attaching, key], error: undefined });
    let link: string | undefined;
    try {
      link = await ask();
    } catch (error) {
      fail(anchor.session, error instanceof Error ? error.message : String(error));
    }
    const isHere = isOpen(anchor.session);
    if (isHere) {
      const attaching = [...dialog.attaching];
      attaching.splice(attaching.indexOf(key), 1);
      update({ attaching });
    }
    const text = isHere ? textOf(key) : undefined;
    if (link !== undefined && text !== undefined) {
      putLink(anchor, text, link);
    } else if (link !== undefined) {
      notify({
        text: t('The file is attached, but its text field is closed. This is the link:'),
        link,
      });
    }
    anchors.delete(anchor);
  };

  // ---------- changes of the board ----------

  /** An error of a dialog that is closed now is still shown. */
  function fail(of: number, text: string): void {
    if (isOpen(of)) {
      update({ error: text });
    } else {
      notify({ text });
    }
  }
  /** The text of a refused change. It remembers an unclear one. */
  const errorOf = (answer: Extract<Applied, { ok: false }>): string => {
    if (answer.mayBeSaved) {
      unclearError = answer.error;
    }
    return answer.stale === undefined
      ? answer.error
      : t('This card was changed meanwhile. Look at it and try again.');
  };
  /** The board shows now that the change is saved. */
  const clearUnclear = (): void => {
    if (dialog?.error !== undefined && dialog.error === unclearError) {
      update({ error: undefined });
    }
  };

  const save = (isMine = false): void => {
    const here = place();
    if (!dialog || !board || !here || dialog.isSaving || isReadOnly()) {
      return;
    }
    const { draft } = dialog;
    if (draft.target.kind !== 'new' && isEmpty(changesOf(draft, here))) {
      update({ draft: withoutChanges(draft), hasConflict: false });
      return;
    }
    if (!isEmpty(problemsOf(draft, here, board.board))) {
      return;
    }
    const of = session;
    update({
      isSaving: true,
      error: undefined,
      hasConflict: false,
      question: undefined,
      draft:
        draft.target.kind === 'new' ? { ...draft, sent: draft.sent ?? board.board.nextId } : draft,
    });
    // The page can go away at any time from now on.
    store();
    void enqueue(async () => {
      try {
        await sendDraft(of, isMine, draft.sent);
      } finally {
        // Also when the card was deleted before its turn: an undo can bring it back.
        if (isOpen(of) && dialog?.isSaving) {
          update({ isSaving: false });
        }
      }
    });
  };
  /** "sent" is the mark of an earlier try. A refusal of this one says nothing about it. */
  const sendDraft = async (
    of: number,
    isMine: boolean,
    sent: number | undefined,
  ): Promise<void> => {
    const before = place();
    if (!dialog || !before || !isOpen(of)) {
      return;
    }
    const saved = changesOf(dialog.draft, before);
    const rev = isMine ? before.rev : dialog.draft.rev;
    const answer = await requests.apply([operationOf(dialog.draft, before, rev)]);
    if (!isOpen(of)) {
      if (!answer.ok) {
        fail(of, errorOf(answer));
      }
      return;
    }
    const { draft } = dialog;
    if (!answer.ok) {
      const error = errorOf(answer);
      update({
        isSaving: false,
        draft: answer.mayBeSaved ? draft : withSent(draft, sent),
        ...(answer.stale === undefined ? { error } : { hasConflict: true }),
      });
      // The board can have come before the answer.
      dropSaved();
      return;
    }
    update({ isSaving: false });
    if (draft.target.kind === 'new') {
      const [id] = answer.added;
      if (hasNewerText(draft, saved) && !board?.board.cards.some((card) => card.id === id)) {
        // The view does not have the card yet, for example while the file is broken.
        setDraft(id === undefined ? draft : { ...draft, made: id });
      } else {
        created(id);
      }
      return;
    }
    const after = place();
    if (after) {
      setDraft(withoutSaved(draft, saved, before, after));
    }
    if (draft.target.kind === 'board' && !isTypedText()) {
      end();
    }
  };
  /** The new card is on the board. What the user typed after the click goes on in its dialog. */
  const created = (id: number | undefined): void => {
    const card = board?.board.cards.find((other) => other.id === id);
    if (dialog && board && card) {
      const target: Target = { kind: 'card', id: card.id, createdAt: card.createdAt };
      const now = placeOf(target, board);
      const rest = now && restOfNew(dialog.draft, target, now);
      if (rest && hasText(rest, now)) {
        begin(rest);
        return;
      }
    }
    end(id);
  };
  /** Drops texts whose answer never came or was not clear, when they are on the board. */
  const dropSaved = (): void => {
    // A read-only board does not prove that the file has the text. The next one can.
    if (!dialog || !board || isReadOnly()) {
      return;
    }
    const { draft, isSaving, sending } = dialog;
    const made = isSaving ? undefined : createdCard(draft, board.board);
    if (made) {
      created(made.id);
      return;
    }
    const here = place();
    if (!here) {
      return;
    }
    const { card } = here;
    for (const [key, note] of Object.entries(draft.notes)) {
      if (card && !sending.includes(key) && isPosted(note, card)) {
        dropNote(key);
        clearUnclear();
      }
    }
    const next = isSaving ? dialog.draft : withoutSame(dialog.draft, here);
    if (next !== dialog.draft) {
      update({ draft: next, hasConflict: false });
      clearUnclear();
    }
  };

  /** Sends one operation, and shows its error. */
  const run = async (of: number, operation: BoardOperation): Promise<Applied> => {
    const answer = await requests.apply([operation]);
    if (!answer.ok) {
      fail(of, errorOf(answer));
    }
    return answer;
  };

  /**
   * A change of the card that is saved at once, with the newest revision. It runs also when the
   * dialog is closed meanwhile. "build" gets what the board has then, and gives nothing when there
   * is nothing to do.
   */
  const change = (
    build: (
      before: Place,
      id: number,
    ) => { own: Partial<CardFields>; operation: BoardOperation } | undefined,
  ): Promise<void> => {
    const target = dialog?.draft.target;
    if (target?.kind !== 'card' || isReadOnly()) {
      return Promise.resolve();
    }
    const of = session;
    update({ error: undefined });
    return enqueue(async () => {
      const before = board && placeOf(target, board);
      if (!before) {
        fail(of, t('This card was deleted.'));
        return;
      }
      const next = build(before, target.id);
      if (!next || !(await run(of, next.operation)).ok) {
        return;
      }
      const now = board && placeOf(target, board);
      const there = dialog?.draft.target;
      // Maybe the user has closed the dialog and opened it again.
      if (
        dialog &&
        now &&
        there?.kind === 'card' &&
        there.id === target.id &&
        there.createdAt === target.createdAt
      ) {
        const draft = withOwnChange(dialog.draft, before, next.own, now);
        if (draft !== dialog.draft) {
          setDraft(draft);
        }
      }
    });
  };
  /** "value" gets the newest one: two quick changes of a list must not undo each other. */
  const changeField = <K extends InstantName>(
    name: K,
    value: (now: CardFields[K]) => CardFields[K],
  ): Promise<void> =>
    change((before, id) => {
      const own: Partial<CardFields> = { [name]: value(before.fields[name]) };
      return isEmpty(changesOf({ changed: own }, before))
        ? undefined
        : { own, operation: fieldOperation(id, before.rev, own) };
    });
  const check = (index: number, text: string, done: boolean): Promise<void> => {
    const of = session;
    return change(({ fields: { checklist }, rev }, id) => {
      if (checklist[index]?.text !== text) {
        fail(of, t('This card was changed meanwhile. Look at it and try again.'));
        return undefined;
      }
      return {
        own: {
          checklist: checklist.map((item, other) => (other === index ? { text, done } : item)),
        },
        operation: { op: 'check', id, rev, item: index + 1, done },
      };
    });
  };

  const sendNote = async (key: string, asNew: boolean): Promise<void> => {
    const card = place()?.card;
    const note = dialog?.draft.notes[key];
    if (!dialog || !card || !note || isReadOnly() || dialog.sending.includes(key)) {
      return;
    }
    const comment = commentOf(note, card);
    if (note.kind === 'edit' && comment && !isTyped(note, card) && note.text.trim() !== '') {
      dropNote(key);
      return;
    }
    if (
      note.text.trim() === '' ||
      noteProblem(note, card) ||
      // The comment went away just before the click. Now the dialog says it.
      (note.kind !== 'new' && !comment && !asNew)
    ) {
      return;
    }
    const { id } = card;
    const { text } = note;
    const of = session;
    const isEdit = note.kind === 'edit' && comment !== undefined;
    update({ sending: [...dialog.sending, key], error: undefined });
    if (!isEdit) {
      setNote(key, { ...note, sent: note.sent ?? nextCommentId(card) });
      // The page can go away at any time from now on.
      store();
    }
    const answer = await run(
      of,
      isEdit
        ? { op: 'editComment', id, comment: comment.id, text }
        : { op: 'comment', id, text, ...(comment ? { replyTo: comment.id } : {}) },
    );
    if (!isOpen(of)) {
      return;
    }
    update({ sending: dialog.sending.filter((other) => other !== key) });
    const now = dialog.draft.notes[key];
    if (answer.ok && now?.text === text) {
      dropNote(key);
    } else if (now && (answer.ok || !answer.mayBeSaved)) {
      // What the user typed after the click stays. A refusal says nothing about an earlier try.
      setNote(key, withSent(now, answer.ok || now.sent === undefined ? undefined : note.sent));
    }
    // The board can have come before the answer.
    dropSaved();
  };
  const setNote = (key: string, note: Note): void => {
    if (dialog) {
      setDraft({ ...dialog.draft, notes: { ...dialog.draft.notes, [key]: note } });
    }
  };
  const dropNote = (key: string): void => {
    if (dialog) {
      const notes = Object.entries(dialog.draft.notes).filter(([other]) => other !== key);
      setDraft({ ...dialog.draft, notes: Object.fromEntries(notes) });
    }
  };

  const deleteCard = (): void => {
    const of = session;
    const known = dialog && typedOf(dialog.draft);
    void enqueue(async () => {
      const here = place();
      if (!here?.card || !isOpen(of)) {
        return;
      }
      const answer = await run(of, { op: 'delete', id: here.card.id, rev: here.rev });
      if (!answer.ok || !dialog || !isOpen(of)) {
        return;
      }
      // The user agreed to lose only the text from before the click. The dialog shows a newer one.
      if (typedOf(dialog.draft) === known || !isTypedText()) {
        end();
      }
    });
  };

  const dropPoints = (): boolean => {
    if (dialog?.draft.points === undefined) {
      return false;
    }
    const draft = { ...dialog.draft };
    delete draft.points;
    setDraft(draft);
    return true;
  };

  const ask = (question: Question): void => {
    update({ question });
  };
  const close = (next?: Target): void => {
    if (isTypedText()) {
      ask({ kind: 'close', ...(next ? { next } : {}) });
    } else if (next) {
      begin(emptyDraft(next));
    } else {
      end();
    }
  };

  return {
    /** A new board. The first one brings back the dialog that the page had before. */
    receive(next: BoardState): void {
      const isFirst = board === undefined;
      board = next;
      const stored = isFirst ? readStored(api.getState(), next.uri) : undefined;
      if (stored) {
        begin(stored.draft);
      }
      if (stored?.isOld) {
        notify({
          text: t(
            'This text can be older than your last one: the last one was too long to be kept.',
          ),
        });
      }
      dropSaved();
    },
    /** Writes a waiting draft now, before the page goes away. */
    store,
    open(target: Target): void {
      if (dialog) {
        close(target);
      } else {
        begin(emptyDraft(target));
      }
    },
    openCard(id: number): void {
      const card = board?.board.cards.find((other) => other.id === id);
      if (card) {
        this.open({ kind: 'card', id, createdAt: card.createdAt });
      }
    },
    /** Escape and the close button. */
    close: (): void => {
      if (dialog?.question) {
        update({ question: undefined });
      } else {
        close();
      }
    },
    setField<K extends FieldName>(name: K, value: CardFields[K]): void {
      const here = place();
      if (dialog && here) {
        setDraft(withField(dialog.draft, here, name, value));
      }
    },
    setText,
    openEditor(name: EditorName): void {
      if (dialog && !dialog.draft.open.includes(name)) {
        setDraft({ ...dialog.draft, open: [...dialog.draft.open, name] });
      }
    },
    openNote(note: Note): void {
      const key = noteKey(note);
      if (dialog && !dialog.draft.notes[key]) {
        setDraft({ ...dialog.draft, notes: { ...dialog.draft.notes, [key]: note } });
      }
    },
    changeField,
    /** Story points are saved when the user is done with the field. */
    typePoints(points: string): void {
      if (dialog) {
        setDraft({ ...dialog.draft, points });
      }
    },
    /** Typed story points that can be saved now. A wrong number stays in the field. */
    takePoints(): string | undefined {
      const points = dialog?.draft.points;
      if (points === undefined || pointsProblem(points) || isReadOnly()) {
        return undefined;
      }
      dropPoints();
      return points;
    },
    /** True when there was something to take back. */
    dropPoints,
    save: (): void => {
      save();
    },
    keepMine: (): void => {
      save(true);
    },
    takeTheirs: (): void => {
      const here = savedPlace();
      if (dialog && here) {
        update({ draft: withTheirs(dialog.draft, here), hasConflict: false });
        // Says at once when all texts together are too large to survive a hidden tab.
        store();
      }
    },
    /** The user has copied this old text, or does not need it. */
    closeKept: (index: number): void => {
      if (dialog) {
        setDraft(withoutKept(dialog.draft, index));
      }
    },
    cancelChanges: (): void => {
      const here = savedPlace();
      if (!dialog) {
        return;
      }
      if (dialog.draft.target.kind !== 'card') {
        close();
      } else if (!isEmpty(here ? changesOf(dialog.draft, here) : dialog.draft.changed)) {
        ask({ kind: 'discardChanges' });
      } else {
        update({ draft: withoutChanges(dialog.draft), hasConflict: false });
      }
    },
    cancelNote(key: string): void {
      const note = dialog?.draft.notes[key];
      if (note && isTyped(note, savedPlace()?.card)) {
        ask({ kind: 'discardNote', key });
      } else {
        dropNote(key);
      }
    },
    sendNote,
    check,
    attachFile: (key: string, position: number) => attach(key, position, requests.attachFile),
    pasteImage(key: string, position: number, file: Blob): void {
      if (file.size > LIMITS.imageBytes) {
        update({ error: t('Only images up to 5 MB can be pasted.') });
        return;
      }
      void attach(key, position, async () => requests.pasteImage(await readBase64(file)));
    },
    sendToAgent(isSure = false): void {
      const card = place()?.card;
      if (card && !isSure && isTypedText()) {
        ask({ kind: 'send' });
      } else if (card) {
        api.postMessage({ type: 'sendToAgent', id: card.id });
      }
    },
    ask,
    /** Moves the focus to a "data-field" after the next render. */
    focusField(name: string): void {
      nextFocus = name;
    },
    takeFocus(): string | undefined {
      const name = nextFocus;
      nextFocus = undefined;
      return name;
    },
    /** Does what the open question asks. */
    confirm(): void {
      const question = dialog?.question;
      if (!dialog || !question) {
        return;
      }
      update({ question: undefined });
      switch (question.kind) {
        case 'close':
          if (question.next) {
            begin(emptyDraft(question.next));
          } else {
            end();
          }
          break;
        case 'discardChanges':
          update({ draft: withoutChanges(dialog.draft), hasConflict: false });
          break;
        case 'discardNote':
          dropNote(question.key);
          break;
        case 'deleteCard':
          deleteCard();
          break;
        case 'deleteComment': {
          const card = place()?.card;
          const note: Note = { kind: 'edit', text: '', comment: question };
          // Another comment can have the id now.
          if (card && commentOf(note, card)) {
            void run(session, { op: 'deleteComment', id: card.id, comment: question.id });
          }
          break;
        }
        case 'send':
          this.sendToAgent(true);
          break;
      }
    },
    clearError: (): void => {
      update({ error: undefined });
    },
  };
}
