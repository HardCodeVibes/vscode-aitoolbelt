// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

import type { BoardViewState } from '../../boards/protocol';
import type { BoardRow } from '../../boards/tree';
import {
  CARD_STATUSES,
  STATUS_LABELS,
  type Board,
  type BoardOperation,
  type Card,
  type CardStatus,
} from '../../boards/types';
import { t } from '../strings';
import { CardTile, Priority, TypeIcon } from './CardTile';
import { useDropCell, useDropMonitor, type DropPlace } from './dragAndDrop';
import { MoveMenu } from './MoveMenu';
import { useSentValue, type Applied } from './requests';
import { stopStepKeys } from './selectKeys';

/** So many cards a cell shows first. The user rarely needs old cards that are done. */
const FIRST_CARDS = 100;
const FIRST_DONE_CARDS = 20;
const MORE_CARDS = 100;

/** The cards of a row that match the filter, without the epic. */
export const cardsIn = ({ cells }: BoardRow): number =>
  Object.values(cells).reduce((sum, cell) => sum + cell.length, 0);

export function foundText(count: number): string {
  return count === 0
    ? t('No cards found.')
    : count === 1
      ? t('1 card found')
      : t('{0} cards found', count);
}

interface RowsProps {
  board: Board;
  rows: readonly BoardRow[];
  view: BoardViewState;
  /** A search or a filter is active. */
  isFiltered: boolean;
  isReadOnly: boolean;
  onOpen: (id: number) => void;
  onNew: (status: CardStatus, parent?: number) => void;
  /** Undefined: the row "Without epic". */
  onToggle: (epic: number | undefined) => void;
  apply: (operations: BoardOperation[]) => Promise<Applied>;
  /** Moves a card. Must not change: the cards are memos. */
  onMove: (id: number, place: DropPlace) => void;
}

export function Rows(props: RowsProps) {
  const { board, rows, view, isFiltered, isReadOnly, onOpen, onNew, onToggle, apply } = props;
  const onMove = isReadOnly ? undefined : props.onMove;
  const scroller = useRef<HTMLDivElement>(null);
  useDropMonitor(scroller, props.onMove);
  // Of the rows and not of the file: a move past an epic that a search hides changes nothing to see.
  const epics = rows.flatMap(({ epic }) => (epic ? [epic.id] : []));
  return (
    <div ref={scroller} className="board">
      <div className="lanes">
        <div className="columns column-heads">
          {CARD_STATUSES.map((status) => (
            <ColumnHead
              key={status}
              status={status}
              count={rows.reduce((sum, { cells }) => sum + cells[status].length, 0)}
              isReadOnly={isReadOnly}
              onNew={onNew}
            />
          ))}
        </div>
        {rows.map((row) => {
          const { epic, progress } = row;
          const found = cardsIn(row);
          const isCollapsed = epic ? view.collapsed.includes(epic.id) : view.withoutEpicCollapsed;
          return (
            <Lane
              key={epic?.id ?? 'rest'}
              board={board}
              row={row}
              isCollapsed={isCollapsed}
              onToggle={onToggle}
              onOpen={onOpen}
              onMove={onMove}
            >
              {epic ? (
                <>
                  <TypeIcon type="epic" />
                  <h2>
                    <button
                      type="button"
                      title={epic.title}
                      data-card={epic.id}
                      onClick={() => {
                        onOpen(epic.id);
                      }}
                    >
                      {epic.title}
                    </button>
                  </h2>
                  <span className="dim">#{epic.id}</span>
                  <Priority priority={epic.priority} />
                  <Progress {...progress} />
                  <EpicStatus epic={epic} isReadOnly={isReadOnly} apply={apply} />
                  {onMove && (
                    <MoveMenu
                      board={board}
                      card={epic}
                      previous={epics[epics.indexOf(epic.id) - 1]}
                      next={epics[epics.indexOf(epic.id) + 1]}
                      onMove={onMove}
                    />
                  )}
                </>
              ) : (
                <h2>{t('Without epic')}</h2>
              )}
              {isCollapsed && isFiltered && found > 0 && <span>{foundText(found)}</span>}
            </Lane>
          );
        })}
      </div>
    </div>
  );
}

function ColumnHead(props: {
  status: CardStatus;
  count: number;
  isReadOnly: boolean;
  onNew: RowsProps['onNew'];
}) {
  const { status, count, isReadOnly, onNew } = props;
  const label = t(STATUS_LABELS[status]);
  return (
    <div className="column-head">
      <span>{label}</span>
      <span className="count">{count}</span>
      <button
        type="button"
        className="icon-button"
        title={t('Add Card')}
        aria-label={t('Add a card to {0}', label)}
        disabled={isReadOnly}
        onClick={() => {
          onNew(status);
        }}
      >
        <span className="codicon codicon-add" aria-hidden="true" />
      </button>
    </div>
  );
}

function Lane(props: {
  board: Board;
  row: BoardRow;
  isCollapsed: boolean;
  onToggle: RowsProps['onToggle'];
  onOpen: RowsProps['onOpen'];
  onMove: RowsProps['onMove'] | undefined;
  /** What the header shows after the button. */
  children: ReactNode;
}) {
  const { board, row, isCollapsed, onToggle, onOpen, onMove, children } = props;
  const { epic, cells } = row;
  const title = epic?.title ?? t('Without epic');
  return (
    <section className="lane" aria-label={title}>
      <div className="lane-head">
        <button
          type="button"
          className="icon-button"
          data-row={epic?.id ?? 'none'}
          title={isCollapsed ? t('Expand') : t('Collapse')}
          aria-label={t('Cards of {0}', title)}
          aria-expanded={!isCollapsed}
          onClick={() => {
            onToggle(epic?.id);
          }}
        >
          <span
            className={`codicon codicon-chevron-${isCollapsed ? 'right' : 'down'}`}
            aria-hidden="true"
          />
        </button>
        {children}
      </div>
      {!isCollapsed && (
        <div className="columns">
          {CARD_STATUSES.map((status) => (
            <Cell
              key={status}
              board={board}
              epic={epic?.id}
              status={status}
              cards={cells[status]}
              onOpen={onOpen}
              onMove={onMove}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function Progress({ done, total }: { done: number; total: number }) {
  return (
    <span className="progress">
      <span className="bar" aria-hidden="true">
        <span style={{ width: `${total === 0 ? 0 : (done / total) * 100}%` }} />
      </span>
      <span className="dim">{t('{0} of {1} done', done, total)}</span>
    </span>
  );
}

function EpicStatus(props: { epic: Card; isReadOnly: boolean; apply: RowsProps['apply'] }) {
  const { epic, isReadOnly, apply } = props;
  const [status, setStatus] = useSentValue(epic.status, (value) =>
    apply([{ op: 'move', id: epic.id, status: value }]),
  );
  const label = t('Status of {0}', epic.title);
  return (
    <select
      className="select"
      aria-label={label}
      title={label}
      value={status}
      disabled={isReadOnly}
      onKeyDown={stopStepKeys}
      onChange={(event) => {
        setStatus(event.target.value as CardStatus);
      }}
    >
      {CARD_STATUSES.map((value) => (
        <option key={value} value={value}>
          {t(STATUS_LABELS[value])}
        </option>
      ))}
    </select>
  );
}

function Cell(props: {
  board: Board;
  /** Undefined: the row "Without epic". */
  epic: number | undefined;
  status: CardStatus;
  cards: readonly Card[];
  onOpen: RowsProps['onOpen'];
  onMove: RowsProps['onMove'] | undefined;
}) {
  const { board, epic, status, cards, onOpen, onMove } = props;
  const cell = useDropCell(epic, status, onMove !== undefined);
  const [limit, setLimit] = useState(status === 'done' ? FIRST_DONE_CARDS : FIRST_CARDS);
  const list = useRef<HTMLUListElement>(null);
  const hidden = cards.length - limit;
  const showMore = (): void => {
    flushSync(() => {
      setLimit(limit + MORE_CARDS);
    });
    // The button can be gone now, so the first new card gets the focus.
    list.current?.children[limit]?.querySelector('button')?.focus();
  };
  return (
    <div ref={cell} className="cell" data-cell={`${epic ?? 'none'}/${status}`}>
      <ul ref={list} aria-label={t(STATUS_LABELS[status])}>
        {cards.slice(0, limit).map((card, index) => (
          <CardTile
            key={card.id}
            board={board}
            card={card}
            onOpen={onOpen}
            onMove={onMove}
            previous={cards[index - 1]?.id}
            next={cards[index + 1]?.id}
          />
        ))}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          className="link"
          title={hidden === 1 ? t('1 more card') : t('{0} more cards', hidden)}
          onClick={showMore}
        >
          {t('Show More')}
        </button>
      )}
    </div>
  );
}
