// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Drag and drop of the cards. A card is draggable, each cell is one drop target, and one monitor
 * does the drop. The marks are attributes of the elements, so a drag renders nothing.
 */

import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {
  attachClosestEdge,
  extractClosestEdge,
} from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge';
import { useEffect, useRef, type RefObject } from 'react';

import type { CardStatus } from '../../boards/types';

export interface DropCell {
  /** Null: the row "Without epic". */
  epic: number | null;
  status: CardStatus;
}

export interface DropPlace extends DropCell {
  before?: number;
  after?: number;
}

export function dropTarget(data: {
  cell: DropCell;
  card?: { id: number; edge: 'top' | 'bottom' };
}): DropPlace {
  const { cell, card } = data;
  if (!card) {
    return { ...cell };
  }
  return { ...cell, ...(card.edge === 'top' ? { before: card.id } : { after: card.id }) };
}

/** The attribute of each card that the drag functions look for. */
const CARD = 'data-drag-card';
/** So near to an edge of the board it scrolls, and at most so far per event. */
const SCROLL_ZONE = 40;
const SCROLL_STEP = 24;

export function useDraggableCard(id: number, isEnabled: boolean): RefObject<HTMLLIElement | null> {
  const card = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const element = card.current;
    if (!element || !isEnabled) {
      return;
    }
    return draggable({
      element,
      // The button of the menu is not a place to start a drag.
      canDrag: ({ input }) =>
        !element.ownerDocument
          .elementFromPoint(input.clientX, input.clientY)
          ?.closest('.card-move'),
      getInitialData: () => ({ card: id }),
    });
  }, [id, isEnabled]);
  return card;
}

/** The card that is next to the pointer. The list can be changed or hidden by "Show More". */
function nearestCard(cell: Element, y: number): HTMLElement | undefined {
  let found: HTMLElement | undefined;
  let best = Infinity;
  for (const card of cell.querySelectorAll<HTMLElement>(`[${CARD}]`)) {
    const { top, bottom } = card.getBoundingClientRect();
    const distance = Math.max(top - y, y - bottom, 0);
    if (distance < best) {
      best = distance;
      found = card;
    }
  }
  return found;
}

/** Undefined epic: the row "Without epic". */
export function useDropCell(
  epic: number | undefined,
  status: CardStatus,
  isEnabled: boolean,
): RefObject<HTMLDivElement | null> {
  const cell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = cell.current;
    if (!element || !isEnabled) {
      return;
    }
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => typeof source.data['card'] === 'number',
      getData: ({ input }) => {
        const data = { epic: epic ?? null, status };
        const card = nearestCard(element, input.clientY);
        // The edge of the card that is nearer to the pointer: also below or between the cards.
        return card
          ? attachClosestEdge(
              { ...data, card: Number(card.getAttribute(CARD)) },
              { element: card, input, allowedEdges: ['top', 'bottom'] },
            )
          : data;
      },
    });
  }, [epic, status, isEnabled]);
  return cell;
}

/** The nearer to the edge, the faster. Negative goes back. */
function scrollStep(pointer: number, start: number, end: number): number {
  const depth = (distance: number): number =>
    Math.ceil(Math.min(1, Math.max(0, 1 - distance / SCROLL_ZONE)) * SCROLL_STEP);
  return depth(end - pointer) - depth(pointer - start);
}

/** The board scrolls when the pointer is near an edge of it, below the column heads. */
function scrollNearEdge(board: HTMLElement, x: number, y: number): void {
  const { left, right, top, bottom } = board.getBoundingClientRect();
  const heads = board.querySelector('.column-heads')?.getBoundingClientRect().height ?? 0;
  board.scrollLeft += scrollStep(x, left, right);
  board.scrollTop += scrollStep(y, top + heads, bottom);
}

/** Marks the cell and the place of the line. Without a target it removes the marks. */
function mark(
  board: HTMLElement,
  cell: Element | undefined,
  data?: Record<string | symbol, unknown>,
) {
  for (const element of board.querySelectorAll('[data-over], [data-drop]')) {
    element.removeAttribute('data-over');
    element.removeAttribute('data-drop');
  }
  if (cell && data) {
    cell.setAttribute('data-over', '');
    const edge = extractClosestEdge(data);
    if (edge) {
      cell.querySelector(`[${CARD}="${String(data['card'])}"]`)?.setAttribute('data-drop', edge);
    }
  }
}

/** A drag of a file or of text from outside does not come here: only cards of this page. */
export function useDropMonitor(
  board: RefObject<HTMLDivElement | null>,
  onDrop: (id: number, place: DropPlace) => void,
): void {
  const latest = useRef(onDrop);
  useEffect(() => {
    latest.current = onDrop;
  });
  useEffect(() => {
    let source: Element | undefined;
    const end = (): void => {
      source?.removeAttribute('data-dragging');
      source = undefined;
      if (board.current) {
        mark(board.current, undefined);
      }
    };
    return combine(
      monitorForElements({
        canMonitor: ({ source: dragged }) => typeof dragged.data['card'] === 'number',
        onDragStart: ({ source: dragged }) => {
          end();
          source = dragged.element;
          source.setAttribute('data-dragging', '');
        },
        onDrag: ({ location }) => {
          const element = board.current;
          if (element) {
            const [target] = location.current.dropTargets;
            mark(element, target?.element, target?.data);
            const { clientX, clientY } = location.current.input;
            scrollNearEdge(element, clientX, clientY);
          }
        },
        onDropTargetChange: ({ location }) => {
          const [target] = location.current.dropTargets;
          if (board.current) {
            mark(board.current, target?.element, target?.data);
          }
        },
        onDrop: ({ source: dragged, location }) => {
          end();
          const [target] = location.current.dropTargets;
          if (!target) {
            return;
          }
          const { epic, status, card } = target.data as unknown as DropCell & { card?: number };
          const edge = extractClosestEdge(target.data);
          const over = card !== undefined && (edge === 'top' || edge === 'bottom');
          latest.current(
            dragged.data['card'] as number,
            dropTarget({ cell: { epic, status }, ...(over ? { card: { id: card, edge } } : {}) }),
          );
        },
      }),
      end,
    );
  }, [board]);
}
