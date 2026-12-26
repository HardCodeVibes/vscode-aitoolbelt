// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useRef, useState } from 'react';

import { isBoardMessage, type BoardFromWebview, type BoardToWebview } from '../../boards/protocol';
import type { BoardOperation } from '../../boards/types';
import { t } from '../strings';

export type Applied = Extract<BoardToWebview, { type: 'applied' }>;
type Answer = Extract<BoardToWebview, { request: number }>;
type Question = Extract<BoardFromWebview, { request: number }>;

const ANSWER_MS = 30_000;
/** The user picks a file and maybe answers a question in this time. */
const PICK_MS = 10 * 60_000;

/** Sends the messages that get an answer. Each one ends, also without an answer. */
export function createRequests(post: (message: BoardFromWebview) => void): {
  /** Never fails: an error is a finished text for the user. */
  apply: (operations: BoardOperation[]) => Promise<Applied>;
  /** Undefined: the user did not attach a file, or VS Code showed why it was not possible. */
  attachFile: () => Promise<string | undefined>;
  /** "data" is base64. The same as attachFile. */
  pasteImage: (data: string) => Promise<string | undefined>;
  receive: (message: BoardToWebview) => void;
} {
  // Not from 1: an answer for the page before a reload must not fit.
  let last = Date.now();
  const waiting = new Map<number, (answer: Answer) => void>();

  /** Undefined: no answer came. */
  const ask = (question: Question, limit: number): Promise<Answer | undefined> =>
    new Promise((resolve) => {
      const { request } = question;
      const end = (answer?: Answer): void => {
        clearTimeout(timer);
        waiting.delete(request);
        resolve(answer);
      };
      const timer = setTimeout(end, limit);
      waiting.set(request, end);
      post(question);
    });
  const noAnswer = (): string =>
    t('No answer came. Look at the board before you try again: the change may be saved.');
  const link = async (question: Question, limit: number): Promise<string | undefined> => {
    const answer = await ask(question, limit);
    if (answer?.type !== 'attached') {
      throw new Error(noAnswer());
    }
    return answer.markdown;
  };

  return {
    async apply(operations) {
      const request = ++last;
      const failed = (error: string) => ({ type: 'applied', request, ok: false, error }) as const;
      const question: Question = { type: 'apply', request, operations };
      // The extension gives no answer to a wrong message.
      if (!isBoardMessage(question)) {
        return failed(t('This change is not possible. Maybe a text is too long.'));
      }
      const answer = await ask(question, ANSWER_MS);
      return answer?.type === 'applied' ? answer : { ...failed(noAnswer()), mayBeSaved: true };
    },
    attachFile: () => link({ type: 'attachFile', request: ++last }, PICK_MS),
    async pasteImage(data) {
      const question: Question = { type: 'pasteImage', request: ++last, data };
      if (!isBoardMessage(question)) {
        throw new Error(t('Only images up to 5 MB can be pasted.'));
      }
      return link(question, ANSWER_MS);
    },
    receive(message) {
      if (message.type === 'applied' || message.type === 'attached') {
        waiting.get(message.request)?.(message);
      }
    },
  };
}

/**
 * The value of a control that changes the board at once. It shows the new value while the change
 * runs, and then the real one again. The board with the change comes before the answer.
 */
export function useSentValue<T>(
  real: T,
  send: (value: T) => Promise<unknown>,
): [value: T, change: (value: T) => void] {
  const [sent, setSent] = useState<{ value: T }>();
  const latest = useRef<{ value: T }>(undefined);
  return [
    sent ? sent.value : real,
    (value) => {
      const change = { value };
      latest.current = change;
      setSent(change);
      void send(value).then(() => {
        // Not when the user has changed it again.
        if (latest.current === change) {
          setSent(undefined);
        }
      });
    },
  ];
}
