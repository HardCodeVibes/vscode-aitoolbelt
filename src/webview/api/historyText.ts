// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { HistoryLine } from '../../api/types';

/** The address without the server of the request. An address of another server stays whole. */
export function shortUrl({ url, server = '' }: HistoryLine): string {
  const base = server.replace(/\/+$/, '');
  const rest = url.slice(base.length);
  return base !== '' && url.startsWith(base) && /^[/?]/.test(rest) ? rest : url;
}

/** The time. For older days with the date. */
export function formatWhen(at: number): string {
  const isToday = new Date(at).toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(
    document.documentElement.lang || undefined,
    isToday ? { timeStyle: 'medium' } : { dateStyle: 'short', timeStyle: 'short' },
  ).format(at);
}

/** Cancelled by the user is not an error. */
export function statusClass({ status, error }: HistoryLine): string {
  if (error?.id === 'cancelled') {
    return 'status';
  }
  return status !== undefined && status < 400 ? 'status is-ok' : 'status is-error';
}
