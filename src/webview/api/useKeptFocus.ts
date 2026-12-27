// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { type FocusEvent, useLayoutEffect, useRef } from 'react';

interface Last {
  element: Element;
  /** The value of "data-focus" around the element: a removed element does not know it any more. */
  area: string | undefined;
}

/**
 * The part with the focus can go away, for example with a new response. Then the browser moves the focus to
 * the page body. "restore" gives it a new place, but only when no other element has the focus.
 */
export function useKeptFocus(restore: (area: string | undefined) => void): {
  onFocus: (event: FocusEvent) => void;
  onBlur: (event: FocusEvent) => void;
} {
  const last = useRef<Last>(undefined);

  // After each change: any of them can remove the element.
  useLayoutEffect(() => {
    const lost = last.current;
    if (!lost || (lost.element.isConnected && !lost.element.matches(':disabled'))) {
      return undefined;
    }
    const run = (): void => {
      const { activeElement } = document;
      if (!activeElement || activeElement === document.body || activeElement === lost.element) {
        last.current = undefined;
        restore(lost.area);
      }
    };
    if (document.hasFocus()) {
      run();
      return undefined;
    }
    // The user is in another part of VS Code, or in a question of the extension. Do not pull the focus here.
    window.addEventListener('focus', run, { once: true });
    return () => {
      window.removeEventListener('focus', run);
    };
  });

  return {
    onFocus: ({ target }) => {
      last.current = {
        element: target,
        area: target.closest<HTMLElement>('[data-focus]')?.dataset['focus'],
      };
    },
    onBlur: ({ target }) => {
      // When only the window loses the focus, the element stays the active one.
      if (document.activeElement !== target && !target.matches(':disabled')) {
        last.current = undefined;
      }
    },
  };
}
