// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef } from 'react';

import { RemoteRequestError, type RemoteClient } from './client';
import { part } from './pagePart';
import { joinScreen, type ShownScreen } from './terminalScreen';
import { useLoaded, type Loaded } from './useLoaded';
import { isSameTerminal, type OpenTerminal } from './usePlace';
import type { Listen } from './useRemote';

/** Keeps the output coming, also when a program is quiet. The window stops reading after 60 s. */
const ASK_MS = 20_000;

export interface ShownTerminal {
  screen: ShownScreen;
  TerminalOutput: (typeof import('./TerminalOutput'))['TerminalOutput'];
}

const isVisible = (): boolean => document.visibilityState === 'visible';

/**
 * The screen of the open terminal. One request at a time, and none while the page is hidden.
 * `canAsk`: the window can show this terminal.
 */
export function useTerminalScreen(options: {
  client: RemoteClient;
  terminal: OpenTerminal;
  canAsk: boolean;
  isListed: boolean;
  listen: Listen;
  onSignedOut: () => void;
}): Loaded<ShownTerminal | undefined> & { retry: () => void } {
  const { client, terminal, canAsk, isListed, listen, onSignedOut } = options;
  const { windowId, terminalId } = terminal;
  /** The next update is joined with this one, also when React did not draw it yet. */
  const shown = useRef<ShownTerminal>(undefined);

  const load = useCallback(
    async (signal: AbortSignal) => {
      // A hidden page loads when the phone wakes up.
      if (canAsk && isVisible()) {
        const since = shown.current?.screen.version;
        const [update, output] = await Promise.all([
          client.screen(windowId, terminalId, since, signal),
          part(import('./TerminalOutput')),
        ]);
        // A newer request can have changed the lines.
        if (!signal.aborted) {
          const joined = joinScreen(shown.current?.screen, update);
          shown.current = { screen: joined, TerminalOutput: output.TerminalOutput };
        }
      }
      return shown.current;
    },
    [client, windowId, terminalId, canAsk],
  );
  const loaded = useLoaded(load, onSignedOut);
  const { reload, loadNow, error } = loaded;

  useEffect(
    () =>
      listen((news) => {
        if (!isVisible()) {
          return; // It loads when the phone wakes up.
        }
        if (news.kind === 'connected') {
          loadNow(); // Nobody told the page what changed before.
        } else if (news.kind === 'screen' && isSameTerminal(news, { windowId, terminalId })) {
          reload();
        }
      }),
    [listen, reload, loadNow, windowId, terminalId],
  );
  useEffect(() => {
    const onVisibility = (): void => {
      if (isVisible()) {
        loadNow(); // The running request can be dead.
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadNow]);

  const isOver = error instanceof RemoteRequestError && error.error === 'gone';
  useEffect(() => {
    if (isOver) {
      return undefined;
    }
    const timer = setInterval(() => {
      if (isVisible()) {
        reload();
      }
    }, ASK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [isOver, reload]);

  // The answer tells for sure if a terminal that left the list is closed. One that comes back works again.
  const wasListed = useRef(isListed);
  useEffect(() => {
    if (wasListed.current !== isListed && isVisible()) {
      reload();
    }
    wasListed.current = isListed;
  }, [isListed, reload]);
  return loaded;
}
