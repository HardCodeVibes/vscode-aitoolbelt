// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

import { epicOf, type CardsById } from '../../boards/tree';
import {
  CARD_STATUSES,
  STATUS_LABELS,
  type Board,
  type Card,
  type CardStatus,
} from '../../boards/types';
import { t } from '../strings';
import type { DropPlace } from './dragAndDrop';

/** Free space between the menu and the edge of the window. */
const EDGE = 4;

function placeOf(element: HTMLElement | null): string {
  const rect = element?.getBoundingClientRect();
  return rect ? `${rect.left} ${rect.top}` : '';
}

export interface MoveMenuProps {
  board: Board;
  card: Card;
  /** The visible neighbors: cards of the same cell, or for an epic the epics of the file. */
  previous: number | undefined;
  next: number | undefined;
  /** Must not change: the cards are memos. */
  onMove: (id: number, place: DropPlace) => void;
}

/** The button of a card or of a row, with the menu that moves it without the mouse. */
export function MoveMenu(props: MoveMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { id } = props.card;
  const label = t('Move #{0}', id);
  return (
    // The menu is outside in the page, but its events still come here: no click opens the card.
    <span
      className="card-move"
      onClick={(event) => {
        event.stopPropagation();
      }}
    >
      <button
        ref={button}
        type="button"
        className="icon-button"
        data-menu={id}
        title={t('Move')}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => {
          setIsOpen(!isOpen);
        }}
      >
        <span className="codicon codicon-ellipsis" aria-hidden="true" />
      </button>
      {isOpen &&
        createPortal(
          <Menu
            {...props}
            label={label}
            button={button}
            onClose={(focus) => {
              setIsOpen(false);
              if (focus) {
                button.current?.focus();
              }
            }}
          />,
          document.body,
        )}
    </span>
  );
}

function Menu(
  props: MoveMenuProps & {
    label: string;
    button: { current: HTMLButtonElement | null };
    /** True: the focus goes back to the button. */
    onClose: (focus: boolean) => void;
  },
) {
  const { board, card, previous, next, onMove, label, button, onClose } = props;
  const menu = useRef<HTMLDivElement>(null);
  const items = (): HTMLElement[] => [
    ...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []),
  ];
  /** Where the button was when the menu took its place. */
  const anchorAt = useRef('');
  const isEpic = card.type === 'epic';
  const epics = board.cards.filter((other) => other.type === 'epic');
  const row = isEpic ? null : (epicOf(board, card)?.id ?? null);

  useLayoutEffect(() => {
    const element = menu.current;
    const anchor = button.current?.getBoundingClientRect();
    if (!element || !anchor) {
      return;
    }
    // Below the button, or above it, and never outside of the window.
    const { offsetWidth: width, offsetHeight: height } = element;
    const below = anchor.bottom + 2;
    const top =
      below + height <= window.innerHeight - EDGE ? below : Math.max(EDGE, anchor.top - height - 2);
    const left = Math.min(anchor.right - width, window.innerWidth - width - EDGE);
    element.style.top = `${top}px`;
    element.style.left = `${Math.max(EDGE, left)}px`;
    anchorAt.current = placeOf(button.current);
  });
  useLayoutEffect(() => {
    // All entries can be disabled.
    (items()[0] ?? menu.current)?.focus({ preventScroll: true });
  }, []);
  // The menu does not move with the board, so it closes.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const away = (): void => {
      close.current(menu.current?.contains(document.activeElement) === true);
    };
    const onScroll = (): void => {
      // Not for the menu itself, and not for a scroll that came before the menu was there.
      if (placeOf(button.current) !== anchorAt.current) {
        away();
      }
    };
    window.addEventListener('resize', away);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', away);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [button]);

  const move = (place: Partial<DropPlace>): void => {
    onClose(true);
    onMove(card.id, { epic: row, status: card.status, ...place });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const all = items();
    const index = all.findIndex((item) => item === document.activeElement);
    const last = all.length - 1;
    const to = {
      ArrowDown: index === last ? 0 : index + 1,
      ArrowUp: index <= 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to !== undefined) {
      all[to]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      onClose(true);
    } else if (!event.repeat || (event.key !== 'Enter' && event.key !== ' ')) {
      return; // else the user still holds the key that opened the menu
    }
    event.preventDefault();
  };
  const choice = (key: string, text: string, isChecked: boolean, place: Partial<DropPlace>) => (
    <button
      key={key}
      type="button"
      role="menuitemradio"
      aria-checked={isChecked}
      tabIndex={-1}
      onClick={() => {
        move(place);
      }}
    >
      <span
        className={`codicon ${isChecked ? 'codicon-check' : 'codicon-blank'}`}
        aria-hidden="true"
      />
      <span>{text}</span>
    </button>
  );
  const step = (text: string, neighbor: number | undefined, place: Partial<DropPlace>) => (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={neighbor === undefined}
      onClick={() => {
        move(place);
      }}
    >
      <span className="codicon codicon-blank" aria-hidden="true" />
      <span>{text}</span>
    </button>
  );

  return (
    <div
      ref={menu}
      className="menu"
      role="menu"
      data-of={card.id}
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        const to = event.relatedTarget;
        // The button closes the menu with its click.
        if (!event.currentTarget.contains(to) && to !== button.current) {
          onClose(false);
        }
      }}
    >
      {!isEpic && (
        <>
          <div role="group" aria-label={t('Status')}>
            {CARD_STATUSES.map((status: CardStatus) =>
              choice(status, t(STATUS_LABELS[status]), status === card.status, { status }),
            )}
          </div>
          <hr />
          <div role="group" aria-label={t('Epic')}>
            {epics.map((epic) =>
              choice(String(epic.id), epic.title, epic.id === row, { epic: epic.id }),
            )}
            {choice('none', t('Without epic'), row === null, { epic: null })}
          </div>
          <hr />
        </>
      )}
      {step(t('Move Up'), previous, previous === undefined ? {} : { before: previous })}
      {step(t('Move Down'), next, next === undefined ? {} : { after: next })}
    </div>
  );
}

/** Where the focus goes after a move: the card, else "Show More", else the row. */
export function focusMoved(main: HTMLElement, cards: CardsById, board: Board, id: number): void {
  const card = cards.get(id);
  if (!card) {
    return;
  }
  const epic = epicOf(board, card)?.id ?? 'none';
  const places =
    card.type === 'epic'
      ? [`[data-menu="${id}"]`]
      : [
          `[data-card="${id}"]`,
          `[data-cell="${epic}/${card.status}"] > .link`,
          `[data-row="${epic}"]`,
        ];
  for (const place of places) {
    const element = main.querySelector<HTMLElement>(place);
    if (element) {
      element.focus();
      return;
    }
  }
}
