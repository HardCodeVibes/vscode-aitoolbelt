// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The progresses of the agents as cards for the phone. Pure. */

import type { ProgressRecord } from '../progress/types';
import { cardView } from '../progress/viewModel';
import type { RemoteCard } from './protocol';

function partOf({ closed, status }: RemoteCard): number {
  if (closed) {
    return 2;
  }
  return status === 'waiting' ? 0 : 1;
}

/** Waiting first, then running and queued, then closed ones. Newest first in each part. */
export function remoteCards(records: readonly ProgressRecord[], now: number): RemoteCard[] {
  return [...records]
    .sort((a, b) => b.openedAt - a.openedAt)
    .map((record) => ({ ...cardView(record, true, now), window: record.environment.name }))
    .sort((a, b) => partOf(a) - partOf(b));
}
