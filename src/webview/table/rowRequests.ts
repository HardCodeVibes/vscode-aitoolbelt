// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: which rows the view needs, and which ones are on their way.

import { MAX_ROWS_PER_ANSWER, type ReadyTableView } from '../../tables/protocol';
import type { LoadedRow, LoadedRows } from './localEdit';

/** Rows that are loaded above and below the drawn ones. */
const ROWS_AHEAD = 100;
/** Fast scrolling must not fill the queue of the extension. */
const MAX_OPEN_REQUESTS = 2;
const MAX_KEPT_ROWS = 2000;

/** `to` is not one of the places. */
export interface PlaceRange {
  from: number;
  to: number;
}

export class RowRequests {
  private drawn: PlaceRange = { from: 0, to: 0 };
  private open: PlaceRange[] = [];

  /** The view draws these places now. */
  draw(range: PlaceRange): void {
    this.drawn = range;
  }

  isDrawn(place: number): boolean {
    return place >= this.drawn.from && place < this.drawn.to;
  }

  clear(): void {
    this.open = [];
  }

  close(from: number): void {
    this.open = this.open.filter((request) => request.from !== from);
  }

  /** The ranges to ask for now. They are open until `close` or `clear`. */
  take(view: ReadyTableView, rows: LoadedRows): PlaceRange[] {
    const { drawn } = this;
    const taken: PlaceRange[] = [];
    const isMissing = (place: number): boolean =>
      place >= 0 &&
      place < view.shownRows &&
      rows.get(place)?.isLoaded !== true &&
      !this.open.some(({ from, to }) => place >= from && place < to);
    let place = drawn.from;
    while (this.open.length < MAX_OPEN_REQUESTS) {
      while (place < drawn.to && !isMissing(place)) {
        place++;
      }
      if (place >= drawn.to) {
        break;
      }
      let from = place;
      while (from > drawn.from - ROWS_AHEAD && isMissing(from - 1)) {
        from--;
      }
      let to = place + 1;
      const end = Math.min(drawn.to + ROWS_AHEAD, from + MAX_ROWS_PER_ANSWER);
      while (to < end && isMissing(to)) {
        to++;
      }
      this.open.push({ from, to });
      taken.push({ from, to });
    }
    return taken;
  }

  /** Forgets rows that are far away when there are too many. */
  trim(rows: Map<number, LoadedRow>): void {
    if (rows.size > MAX_KEPT_ROWS) {
      for (const place of rows.keys()) {
        if (Math.abs(place - this.drawn.from) > MAX_KEPT_ROWS / 2) {
          rows.delete(place);
        }
      }
    }
  }
}
