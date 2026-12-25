// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { TaskStatus } from '../progress/types';
import { t } from './strings';

type Status = TaskStatus | 'cancelled';

const ICONS: Record<Status, string> = {
  waiting: 'bell-dot',
  running: 'sync',
  failed: 'error',
  queued: 'circle-large-outline',
  done: 'pass-filled',
  skipped: 'circle-slash',
  cancelled: 'circle-slash',
};

const LABELS = {
  waiting: 'Waiting for you',
  running: 'Running',
  failed: 'Failed',
  queued: 'Queued',
  done: 'Done',
  skipped: 'Skipped',
  cancelled: 'Cancelled',
} as const satisfies Record<Status, string>;

export const statusLabel = (status: Status): string => t(LABELS[status]);

/** Each status has its own shape, not only a color. `still`: a running icon does not turn. */
export function StatusIcon({ status, still = false }: { status: Status; still?: boolean }) {
  const turning = status === 'running' && !still ? ' is-turning' : '';
  return (
    <span
      className={`codicon codicon-${ICONS[status]} status-${status}${turning}`}
      role="img"
      aria-label={statusLabel(status)}
      title={statusLabel(status)}
    />
  );
}
