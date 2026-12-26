// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { memo, type ReactNode } from 'react';

import { blockersIn, cardsById, writtenComments, type CardsById } from '../../boards/tree';
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  TYPE_LABELS,
  type Board,
  type Card,
  type CardPriority,
  type CardType,
} from '../../boards/types';
import { t } from '../strings';
import { useDraggableCard, type DropPlace } from './dragAndDrop';
import { MoveMenu } from './MoveMenu';

const TYPE_ICONS: Record<CardType, string> = {
  epic: 'layers',
  story: 'bookmark',
  bug: 'bug',
  task: 'tasklist',
};
/** Medium is the normal priority, so nobody has to see it. */
const PRIORITY_ICONS: Partial<Record<CardPriority, string>> = {
  urgent: 'flame',
  high: 'arrow-up',
  low: 'arrow-down',
};
/** Cards with more blockers show only the number of the others. */
const MAX_BLOCKERS = 3;

/** A board of the view never changes: each message brings a new one. */
const indexes = new WeakMap<Board, CardsById>();
function indexOf(board: Board): CardsById {
  const known = indexes.get(board) ?? cardsById(board);
  indexes.set(board, known);
  return known;
}

/** With "isPlain" the type is in a text next to the icon. */
export function TypeIcon({ type, isPlain = false }: { type: CardType; isPlain?: boolean }) {
  const label = t(TYPE_LABELS[type]);
  return (
    <span
      className={`codicon codicon-${TYPE_ICONS[type]} type-${type}`}
      {...(isPlain ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label, title: label })}
    />
  );
}

export function Priority({ priority }: { priority: CardPriority }) {
  const icon = PRIORITY_ICONS[priority];
  return icon === undefined ? null : (
    <Fact icon={icon} className={`priority-${priority}`} title={t('Priority')}>
      {t(PRIORITY_LABELS[priority])}
    </Fact>
  );
}

function Fact(props: { icon?: string; className?: string; title?: string; children: ReactNode }) {
  const { icon, className = '', title, children } = props;
  return (
    <span className={`fact ${className}`} title={title}>
      {icon !== undefined && <span className={`codicon codicon-${icon}`} aria-hidden="true" />}
      <span>{children}</span>
    </span>
  );
}

function blockedText(blockers: readonly number[]): string {
  const shown = blockers.slice(0, MAX_BLOCKERS).map((id) => `#${id}`);
  const more = blockers.length - shown.length;
  return t('Blocked by {0}', shown.join(', ') + (more > 0 ? ` +${more}` : ''));
}

/** One card in a list. A click anywhere on it opens the card. */
export const CardTile = memo(function CardTile(props: {
  board: Board;
  card: Card;
  onOpen: (id: number) => void;
  /** Undefined: the board is read only, so there is no menu and no dragging. */
  onMove: ((id: number, place: DropPlace) => void) | undefined;
  /** The visible cards before and after this one in its cell. */
  previous: number | undefined;
  next: number | undefined;
}): ReactNode {
  const { board, card, onOpen, onMove, previous, next } = props;
  const { id, type, title, status, priority, storyPoints, checklist = [] } = card;
  const cards = indexOf(board);
  const item = useDraggableCard(id, onMove !== undefined);
  const parent = card.parent === undefined ? undefined : cards.get(card.parent)?.title;
  const blockers = blockersIn(cards, card);
  const blocked = blockers.length > 0 ? blockedText(blockers) : undefined;
  const comments = writtenComments(card);
  const name = [
    `#${id}`,
    t(TYPE_LABELS[type]),
    title,
    t(STATUS_LABELS[status]),
    priority === 'medium' ? undefined : t(PRIORITY_LABELS[priority]),
    blocked,
  ];
  const hasFacts =
    priority !== 'medium' ||
    storyPoints !== undefined ||
    checklist.length > 0 ||
    comments > 0 ||
    blocked !== undefined;
  return (
    <li
      ref={item}
      className="card"
      data-drag-card={id}
      // The click of the button comes here too.
      onClick={() => {
        onOpen(id);
      }}
    >
      <div className="card-top">
        <TypeIcon type={type} />
        <span>#{id}</span>
        {parent !== undefined && (
          <span className="parent" title={parent}>
            {parent}
          </span>
        )}
      </div>
      <button
        type="button"
        className="card-title"
        data-card={id}
        aria-label={name.filter((part) => part !== undefined).join(', ')}
      >
        {title}
      </button>
      {hasFacts && (
        <div className="meta">
          <Priority priority={priority} />
          {storyPoints !== undefined && (
            <Fact title={t('Story points')}>
              {storyPoints === 1 ? t('1 pt') : t('{0} pts', storyPoints)}
            </Fact>
          )}
          {checklist.length > 0 && (
            <Fact icon="checklist" title={t('Checklist')}>
              {`${checklist.filter((item) => item.done).length}/${checklist.length}`}
            </Fact>
          )}
          {comments > 0 && (
            <Fact icon="comment" title={t('Comments')}>
              {comments}
            </Fact>
          )}
          {blocked !== undefined && (
            <Fact icon="circle-slash" className="blocked">
              {blocked}
            </Fact>
          )}
        </div>
      )}
      {/* Last, so the title comes first with the Tab key. */}
      {onMove && (
        <MoveMenu board={board} card={card} previous={previous} next={next} onMove={onMove} />
      )}
    </li>
  );
});
