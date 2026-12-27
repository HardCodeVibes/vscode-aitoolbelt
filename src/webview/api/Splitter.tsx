// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { KeyboardEvent, PointerEvent } from 'react';
import { useSyncExternalStore } from 'react';

const MIN = 10;
const MAX = 80;
const STEP = 2;

const narrow = window.matchMedia('(max-width: 699px)');

/** Below 700 pixels the request is above the response. */
export function useIsNarrow(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      narrow.addEventListener('change', onChange);
      return () => {
        narrow.removeEventListener('change', onChange);
      };
    },
    () => narrow.matches,
  );
}

interface Props {
  label: string;
  /** The line itself: "vertical" is between two parts side by side. */
  orientation: 'vertical' | 'horizontal';
  /** Percent of the parent. */
  value: number;
  start: number;
  /** The value is the size of the part after the line. */
  isReversed?: boolean;
  onChange: (value: number) => void;
}

export function Splitter({ label, orientation, value, start, isReversed, onChange }: Props) {
  const set = (next: number): void => {
    onChange(Math.round(Math.min(Math.max(next, MIN), MAX) * 10) / 10);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const [less, more] =
      orientation === 'vertical' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    const step = isReversed === true ? -STEP : STEP;
    const next = { [less]: value - step, [more]: value + step, Home: MIN, End: MAX }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      set(next);
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>): void => {
    const area = event.currentTarget.parentElement?.getBoundingClientRect();
    if (area && event.currentTarget.hasPointerCapture(event.pointerId)) {
      const share =
        orientation === 'vertical'
          ? (event.clientX - area.left) / area.width
          : (event.clientY - area.top) / area.height;
      set((isReversed === true ? 1 - share : share) * 100);
    }
  };

  return (
    <div
      className={'splitter is-' + orientation}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={value}
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={onPointerMove}
      onDoubleClick={() => {
        set(start);
      }}
    />
  );
}
