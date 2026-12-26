// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useState } from 'react';

import type { BoardFromWebview, BoardViewState } from '../../boards/protocol';
import type { VsCodeApi } from '../vscodeApi';

const SEND_DELAY_MS = 300;

/** Search, filters and collapsed rows. The extension stores them for the next time. */
export function useViewState(api: VsCodeApi<BoardFromWebview, unknown>): {
  view: BoardViewState | undefined;
  /** Only the first one counts: the same board can be open in two groups. */
  start: (stored: BoardViewState) => void;
  change: (next: (view: BoardViewState) => BoardViewState) => void;
} {
  const [view, setView] = useState<BoardViewState>();
  const current = useRef<BoardViewState>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const send = useCallback(() => {
    if (timer.current !== undefined && current.current) {
      clearTimeout(timer.current);
      timer.current = undefined;
      api.postMessage({ type: 'view', view: current.current });
    }
  }, [api]);

  useEffect(() => {
    // VS Code ends the page when its tab is hidden. A message in "pagehide" can come too late, but
    // the focus leaves the page before.
    const events = ['blur', 'pagehide'];
    events.forEach((name) => {
      window.addEventListener(name, send);
    });
    return () => {
      events.forEach((name) => {
        window.removeEventListener(name, send);
      });
    };
  }, [send]);

  const start = useCallback((stored: BoardViewState) => {
    if (!current.current) {
      current.current = stored;
      setView(stored);
    }
  }, []);
  const change = useCallback(
    (next: (view: BoardViewState) => BoardViewState) => {
      if (current.current) {
        current.current = next(current.current);
        setView(current.current);
        clearTimeout(timer.current);
        timer.current = setTimeout(send, SEND_DELAY_MS);
      }
    },
    [send],
  );
  return { view, start, change };
}
