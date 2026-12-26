// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { Text } from '../../boards/cardDraft';
import type { Actor } from '../../boards/types';
import { formatDateTime, formatRelativeTime } from '../sessions/relativeTime';
import { t } from '../strings';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** The counter shows from this part of the limit on. */
const NEAR_LIMIT = 0.9;

const language = (): string | undefined => document.documentElement.lang || undefined;

/** "2 hours ago", and the date for older times. */
export function shortTime(iso: string): string {
  const time = Date.parse(iso);
  const now = Date.now();
  return Math.abs(now - time) < WEEK_MS
    ? formatRelativeTime(time, now, language())
    : new Intl.DateTimeFormat(language(), { dateStyle: 'medium' }).format(time);
}

/** The full time is in the tooltip. */
export function Time({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={formatDateTime(Date.parse(iso), language())}>
      {shortTime(iso)}
    </time>
  );
}

export function ActorIcon({ actor }: { actor: Actor }) {
  const isAgent = actor.kind === 'agent';
  const label = isAgent ? t('AI agent') : t('User');
  return (
    <span
      className={`codicon codicon-${isAgent ? 'robot' : 'account'}`}
      role="img"
      aria-label={label}
      title={label}
    />
  );
}

export function IconButton(props: {
  icon: string;
  label: string;
  onClick: () => void;
  /** Why it is disabled. */
  disabled?: string | undefined;
  /** Where the focus goes when its text field closes. */
  editOf?: string;
}) {
  const { icon, label, onClick, disabled, editOf } = props;
  return (
    <button
      type="button"
      className="icon-button"
      title={disabled ?? label}
      aria-label={label}
      disabled={disabled !== undefined}
      data-edit={editOf}
      onClick={onClick}
    >
      <span className={`codicon codicon-${icon}`} aria-hidden="true" />
    </button>
  );
}

export function Problem({ id, problem }: { id?: string; problem: Text | undefined }) {
  return (
    problem && (
      <p className="field-problem" id={id}>
        <span className="codicon codicon-error" aria-hidden="true" />
        <span>{t(problem.text, ...problem.values)}</span>
      </p>
    )
  );
}

/** The page went away before the answer came. A second click could make a second card or comment. */
export function MaybeSaved() {
  return (
    <p className="message">
      <span className="codicon codicon-warning" aria-hidden="true" />
      <span>
        {t('This text may be saved already. Look at the board before you send it again.')}
      </span>
    </p>
  );
}

/** Only near the limit. Above it, the problem has the numbers. */
export function Counter({ length, max }: { length: number; max: number }) {
  return length >= max * NEAR_LIMIT && length <= max ? (
    <span className="dim">{t('{0} of {1} characters', length, max)}</span>
  ) : null;
}
