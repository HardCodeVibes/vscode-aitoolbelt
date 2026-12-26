// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * A disabled control can still be the active element for a moment. The property and not ":disabled",
 * because the elements of VS Code Elements change their state a little later.
 */
export const isLost = (element: Element | null): boolean =>
  element === null ||
  element === document.body ||
  ('disabled' in element && element.disabled === true);

/** The card of a title, of the button of a menu, or of an entry of an open menu. */
const cardOf = (element: HTMLElement): string | undefined =>
  element.dataset['card'] ??
  element.dataset['menu'] ??
  element.closest<HTMLElement>('[data-of]')?.dataset['of'];

interface Focus {
  element: HTMLElement;
  card: string | undefined;
}

/**
 * Keeps the focus when a new state comes. React moves elements in the page, or makes a card new in
 * another cell, and then the browser drops the focus. Call the result before the change.
 */
export function useKeptFocus(state: unknown): () => void {
  const kept = useRef<Focus>(undefined);
  useLayoutEffect(() => {
    const focus = kept.current;
    kept.current = undefined;
    // Without the focus on the page, focus() could take it away from another part of VS Code.
    if (!focus || !isLost(document.activeElement) || !document.hasFocus()) {
      return;
    }
    const { element, card } = focus;
    const next = element.isConnected
      ? element
      : card !== undefined && document.querySelector<HTMLElement>(`[data-card="${card}"]`);
    if (next) {
      next.focus({ preventScroll: true });
    }
    // The element is gone, or disabled because the board is read-only now.
    if (isLost(document.activeElement)) {
      document.querySelector('main')?.focus({ preventScroll: true });
    }
  }, [state]);
  return useCallback(() => {
    const element = document.activeElement;
    kept.current =
      element instanceof HTMLElement && element !== document.body
        ? { element, card: cardOf(element) }
        : undefined;
  }, []);
}
