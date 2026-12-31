// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useLayoutEffect, useRef, type RefObject } from 'react';

/** One line, and the space around the text, see `.ask .field` in phone.css. */
const LINE = 24;
const SPACE = 22;
const MAX_LINES = 5;
/** About two lines of the output stay visible. */
const MIN_OUTPUT = 48;

/** `room` is for the field and nothing else. Only whole lines, at least one. */
export function fieldHeight(content: number, room: number): number {
  const lines = Math.min(MAX_LINES, Math.max(1, Math.floor((room - SPACE) / LINE)));
  return Math.min(content, lines * LINE + SPACE);
}

/**
 * The field grows with its text, as far as the output leaves room. `inputs` is all that changes the
 * height of the text or of the parts around it.
 */
export function useFieldHeight(...inputs: unknown[]): RefObject<HTMLTextAreaElement | null> {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const area = field.current;
    const row = area?.parentElement;
    const input = area?.closest('.term-input');
    const reader = area?.closest('.reader');
    if (!row || !input || !reader) {
      return undefined;
    }
    const fit = (): void => {
      const output = reader.querySelector('.term-area')?.clientHeight ?? 0;
      // When the keyboard opens, there can be less than no room for the output.
      const over = input.getBoundingClientRect().bottom - reader.getBoundingClientRect().bottom;
      const room = area.offsetHeight + output - Math.max(0, over) - MIN_OUTPUT;
      const text = reader.querySelector('.term');
      const isAtEnd = text && text.scrollHeight - text.clientHeight - text.scrollTop <= 1;
      // The row keeps its height meanwhile. Else the output gets higher for a moment, the browser
      // moves its text, and it does not follow the end any more.
      row.style.height = `${String(row.offsetHeight)}px`;
      area.style.height = 'auto';
      area.style.height = `${String(fieldHeight(area.scrollHeight, room))}px`;
      row.style.height = '';
      // Other parts can go away while the field grows, for example the keys. The output is higher for a
      // moment then, so its text moved.
      if (isAtEnd) {
        text.scrollTop = text.scrollHeight;
      }
    };
    fit();
    // The keyboard, or a turned phone. The field does not change the height of the reader.
    const observer = new ResizeObserver(fit);
    observer.observe(reader);
    return () => {
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller knows what changes the height
  }, inputs);
  return field;
}
