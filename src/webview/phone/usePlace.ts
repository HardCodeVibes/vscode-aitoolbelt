// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useState } from 'react';

import type { CloseKind } from '../../remote/types';

export interface OpenTab {
  windowId: string;
  tabId: string;
  label: string;
}

/** The warning before a close. It keeps the kind that it was made for, also when the tab changes. */
export interface CloseQuestion extends OpenTab {
  kind: CloseKind;
  windowName: string;
}

/** The user picks the language of the colors for a file. */
export interface LanguageQuestion {
  /** Key of the file in the settings of the reader. */
  file: string;
  /** What the page picks without the user. */
  automatic: string;
  current: string;
}

/** The diagram on the full screen. */
export interface DiagramQuestion {
  /** Its Mermaid text. */
  diagram: string;
}

/** A folder on the way to the shown one. Without a number: the list of the folders of the window. */
export interface Crumb {
  name: string;
  folder?: number;
  /** Below the folder of the window, with "/" between the parts. */
  path: string;
}

/** Each crumb is an entry of the history, the last one is shown. */
export interface OpenFolder {
  windowId: string;
  windowName: string;
  crumbs: Crumb[];
}

/** What the page shows. Each place is an entry of the history, so the back button of the phone works. */
export interface Place {
  area: 'windows' | 'agents';
  /** In the place of the windows. It stays below the agents. */
  files?: OpenFolder;
  tab?: OpenTab;
  sheet?: 'menu' | CloseQuestion | LanguageQuestion | DiagramQuestion;
}

/** Two windows can have tabs with the same id. */
export const isSameTab = (
  a: Pick<OpenTab, 'windowId' | 'tabId'> | undefined,
  b: Pick<OpenTab, 'windowId' | 'tabId'>,
): boolean => a?.windowId === b.windowId && a.tabId === b.tabId;

const START: Place = { area: 'windows' };

// The browser keeps the state of an entry, also when it loads the page again after a long time.
const placeOf = (state: unknown): Place =>
  typeof state === 'object' && state !== null && 'area' in state ? (state as Place) : START;

export function usePlace(): {
  place: Place;
  push: (next: Place) => void;
  replace: (next: Place) => void;
  /** `then` is put on top of the entry that it goes back to. */
  back: (steps?: number, then?: Place) => void;
} {
  const [place, setPlace] = useState(() => placeOf(history.state));
  /** The browser goes back a moment later. A second tap in this time must not leave the page. */
  const isLeaving = useRef(false);
  const onTop = useRef<Place>(undefined);

  useEffect(() => {
    const onPop = (event: PopStateEvent): void => {
      if (location.hash !== '') {
        return; // Not a step back, but a new code, see useNewCode.ts.
      }
      isLeaving.current = false;
      const next = onTop.current;
      onTop.current = undefined;
      if (next) {
        history.pushState(next, '');
      }
      setPlace(next ?? placeOf(event.state));
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
    };
  }, []);

  // The address stays the same: the server has the page only at "/".
  const push = useCallback((next: Place) => {
    history.pushState(next, '');
    setPlace(next);
  }, []);
  const replace = useCallback((next: Place) => {
    history.replaceState(next, '');
    setPlace(next);
  }, []);
  const back = useCallback((steps = 1, then?: Place) => {
    if (!isLeaving.current) {
      isLeaving.current = true;
      onTop.current = then;
      history.go(-steps);
    }
  }, []);
  return { place, push, replace, back };
}
