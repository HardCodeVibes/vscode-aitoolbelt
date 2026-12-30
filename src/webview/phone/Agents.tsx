// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useId, useState } from 'react';

import type { RemoteCard } from '../../remote/protocol';
import { StatusIcon, statusLabel } from '../StatusIcon';
import { t } from './strings';

/** With more tasks, the parts of the bar would be too small. */
const MAX_BAR_PARTS = 30;

export const isWaiting = ({ status, closed }: RemoteCard): boolean =>
  status === 'waiting' && !closed;

export function Agents({ cards }: { cards: RemoteCard[] }) {
  if (cards.length === 0) {
    return <p className="empty">{t('No AI agent reports progress yet.')}</p>;
  }
  return cards.map((card) => <Card key={card.id} card={card} />);
}

function Card({ card }: { card: RemoteCard }) {
  const { title, status, closed, finished, total, tasks, current, url, staleMinutes } = card;
  const [isOpen, setIsOpen] = useState(false);
  const listId = useId();
  const isStill = staleMinutes !== undefined;
  // The question of a waiting agent, or why it failed. Not every agent writes one.
  const note = status === 'running' ? undefined : current?.note;
  const now = closed ? undefined : (note ?? current?.title);
  const facts = [
    card.agent,
    t('{0} min', card.minutes),
    card.window && t('window {0}', card.window),
  ];
  return (
    <article className={isWaiting(card) ? 'card is-waiting' : 'card'}>
      <button
        className="card-head"
        aria-expanded={isOpen}
        aria-controls={listId}
        onClick={() => {
          setIsOpen(!isOpen);
        }}
      >
        <StatusIcon status={status} still={isStill} />
        <span className="card-title">{title}</span>
        <span className="dim">{t('{0} of {1}', finished, total)}</span>
      </button>
      <Bar card={card} />
      <div className={`status-${status}`}>{statusLabel(status)}</div>
      {isStill && <div className="dim">{t('No update for {0} min', staleMinutes)}</div>}
      {now !== undefined && <div className="now">{now}</div>}
      <div className="dim">{facts.filter(Boolean).join(', ')}</div>
      <ul id={listId} className="tasks" hidden={!isOpen}>
        {isOpen &&
          tasks.map((task) => (
            <li key={task.id}>
              <StatusIcon status={task.status} still={isStill} />
              <div>
                <Link url={task.url} text={task.title} />
                {task.note !== undefined && <div className="dim">{task.note}</div>}
              </div>
            </li>
          ))}
      </ul>
      {isWebLink(url) && <Link url={url} text={t('Open Link')} />}
    </article>
  );
}

/** Agents write these addresses, and "javascript:" would run in this page. */
const isWebLink = (url: string | undefined): url is string => /^https?:\/\//i.test(url ?? '');

/** Without a web address, only the text. */
function Link({ url, text }: { url: string | undefined; text: string }) {
  return isWebLink(url) ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {text}
    </a>
  ) : (
    <span>{text}</span>
  );
}

/** Only for the eye: the numbers beside the title say the same. */
function Bar({ card: { tasks, finished, total } }: { card: RemoteCard }) {
  return (
    <div className="bar" aria-hidden="true">
      {total > MAX_BAR_PARTS ? (
        <span className="part is-whole">
          <span style={{ width: `${(finished / total) * 100}%` }} />
        </span>
      ) : (
        tasks.map((task) => <span key={task.id} className={`part is-${task.status}`} />)
      )}
    </div>
  );
}
