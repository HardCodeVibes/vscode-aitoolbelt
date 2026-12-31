// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent,
} from 'react';

import type { ScreenPart } from '../../remote/types';
import { Icon } from './Icon';
import { t } from './strings';
import { cellsOf, drawnColor, partStyle } from './terminalLook';
import type { ShownScreen } from './terminalScreen';

/** So close to the end counts as the end, in pixels. */
const NEAR = 24;

/** The lines of a terminal. It follows the end until the user scrolls up. */
export function TerminalOutput(props: {
  screen: ShownScreen;
  /** All columns fit into the page. */
  isWholeWidth: boolean;
  name: string;
}) {
  const { screen, isWholeWidth, name } = props;
  const { first, lines, cols } = screen;
  const { box, text, isAtEnd, toEnd, ...events } = useEnd(screen, isWholeWidth);
  return (
    <div className="term-area">
      {/* No live region: a screen reader would read each change of a program. */}
      <div
        className={isWholeWidth ? 'term is-whole' : 'term'}
        role="region"
        aria-label={t('Output of {0}', name)}
        tabIndex={0}
        ref={box}
        style={{ '--cols': cols } as CSSProperties}
        {...events}
      >
        <pre ref={text}>
          {lines.map((parts, index) => (
            <Line key={first + index} parts={parts} />
          ))}
        </pre>
      </div>
      {!isAtEnd && (
        <button
          className="to-end"
          onClick={() => {
            toEnd();
            box.current?.focus({ preventScroll: true }); // The button goes away.
          }}
        >
          <Icon name="arrow-down" />
          {t('To the End')}
        </button>
      )}
    </div>
  );
}

const Line = memo(function Line({ parts }: { parts: ScreenPart[] }) {
  return (
    <span className="term-line">
      {parts.map((part, index) => (
        <Part key={index} part={part} />
      ))}
      {/* Else a copy leaves out the empty line. */}
      {parts.length === 0 && <br />}
    </span>
  );
});

/** Always text, also when it looks like HTML or a link. */
function Part({ part }: { part: ScreenPart }) {
  const style = partStyle(part);
  return (
    <span {...(style.backgroundColor !== undefined && { className: 'is-filled' })} style={style}>
      {cellsOf(part.text).map((cell, index) =>
        typeof cell === 'string' ? (
          cell
        ) : (
          <span
            key={index}
            className={cell.drawing === undefined ? 'cell' : 'cell is-drawn'}
            style={{
              width: `${String(cell.width)}ch`,
              ...(cell.drawing !== undefined && {
                background: cell.drawing,
                color: drawnColor(part),
              }),
            }}
          >
            {cell.text}
          </span>
        ),
      )}
    </span>
  );
}

/** Follows the end, or keeps the lines that the user reads at their place. */
function useEnd(screen: ShownScreen, isWholeWidth: boolean) {
  const { first, lines } = screen;
  const count = lines.length;
  const box = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLPreElement>(null);
  const [isAtEnd, setIsAtEnd] = useState(true);
  /** What `settle` and the last scroll saw. */
  const seen = useRef({
    ...{ isAtEnd: true, top: 0, first, rowHeight: 0 },
    isTouched: false,
    /** The wheel or a key goes up: then also a small step leaves the end. */
    isGoingUp: false,
  });

  const follow = useCallback((next: boolean) => {
    seen.current.isAtEnd = next;
    if (next) {
      seen.current.isGoingUp = false;
    }
    setIsAtEnd(next);
  }, []);

  /** After each change of the lines or of the size. */
  const settle = useCallback(() => {
    const now = seen.current;
    if (!box.current || !text.current) {
      return;
    }
    const { current: area } = box;
    const rowHeight = text.current.getBoundingClientRect().height / Math.max(count, 1);
    const fromEnd = (): number => area.scrollHeight - area.clientHeight - area.scrollTop;
    if (!now.isAtEnd) {
      // Safari does not keep the place when lines above it go away or get another height. A smaller
      // number means that the lines are new.
      const gone = Math.max(first - now.first, 0);
      const isOtherSize = now.rowHeight > 0 && rowHeight > 0 && rowHeight !== now.rowHeight;
      if (isOtherSize) {
        area.scrollTop = (now.top / now.rowHeight - gone) * rowHeight;
      } else if (gone > 0) {
        area.scrollTop -= gone * rowHeight;
      }
      if (fromEnd() <= 1 && !now.isGoingUp) {
        follow(true);
      }
    } else if (!now.isTouched && fromEnd() > 1) {
      area.scrollTop = area.scrollHeight;
    }
    Object.assign(now, { top: area.scrollTop, first, rowHeight });
  }, [first, count, follow]);

  const latestSettle = useRef(settle);
  useLayoutEffect(() => {
    latestSettle.current = settle;
    settle();
  }, [settle, screen, isWholeWidth]);
  // The address bar, the keyboard, or a turned phone. The font of the whole width depends on it too.
  useEffect(() => {
    if (!box.current) {
      return undefined;
    }
    const observer = new ResizeObserver(settle);
    observer.observe(box.current);
    return () => {
      observer.disconnect();
    };
  }, [settle]);

  const onScroll = (): void => {
    const now = seen.current;
    const area = box.current;
    if (!area) {
      return;
    }
    const top = area.scrollTop;
    const fromEnd = area.scrollHeight - area.clientHeight - top;
    // Behind the end, the rubber band of iOS gives numbers below 0. Only a way up leaves the end: when the
    // lines or the page get another height, the place stays.
    if (now.isGoingUp && fromEnd > 1 && top <= now.top) {
      follow(false);
    } else if (fromEnd <= NEAR) {
      follow(true);
    } else if (top < now.top) {
      follow(false);
    }
    now.top = top;
  };
  const goUp = (): void => {
    if (box.current && box.current.scrollTop > 0) {
      follow(false);
      seen.current.isGoingUp = true;
    }
  };
  const onWheel = ({ deltaX, deltaY, ctrlKey, shiftKey }: WheelEvent): void => {
    // With these keys, the browser zooms or scrolls to the side. A swipe to the side is never exact.
    if (deltaY < 0 && Math.abs(deltaY) > Math.abs(deltaX) && !ctrlKey && !shiftKey) {
      goUp();
    }
  };
  const onKeyDown = ({ key }: KeyboardEvent): void => {
    if (key === 'ArrowUp' || key === 'PageUp' || key === 'Home') {
      goUp();
    }
  };
  /** After the last finger, not after the first of two. */
  const onTouchEnd = ({ touches }: { touches: { length: number } }): void => {
    if (touches.length === 0) {
      seen.current.isTouched = false;
      latestSettle.current();
    }
  };
  /** New lines must not pull at the finger. */
  const onTouchStart = ({ nativeEvent: { target } }: ReactTouchEvent): void => {
    seen.current.isTouched = true;
    // The end of a touch goes to the element where it started. When an update removed that one, the end
    // does not reach the box.
    const onEnd = (event: Event): void => {
      const { touches } = event as TouchEvent;
      if (touches.length === 0) {
        target?.removeEventListener('touchend', onEnd);
        target?.removeEventListener('touchcancel', onEnd);
      }
      onTouchEnd({ touches });
    };
    target?.addEventListener('touchend', onEnd);
    target?.addEventListener('touchcancel', onEnd);
  };
  const toEnd = (): void => {
    seen.current.isTouched = false;
    follow(true);
    settle();
  };
  return {
    ...{ box, text, isAtEnd, toEnd },
    ...{ onScroll, onWheel, onKeyDown },
    ...{ onTouchStart, onTouchEnd, onTouchCancel: onTouchEnd },
  };
}
