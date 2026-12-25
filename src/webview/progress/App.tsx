// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useEffect, useId, useState } from 'react';

import type {
  CardView,
  EnvironmentView,
  ProgressFromWebview,
  ProgressToWebview,
  TaskView,
} from '../../progress/protocol';
import { StatusIcon, statusLabel } from '../StatusIcon';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';

/** With more tasks, the parts of the bar would be too small. */
const MAX_BAR_PARTS = 30;

type Send = (message: ProgressFromWebview) => void;

export function App({ api }: { api: VsCodeApi<ProgressFromWebview, { open: string[] }> }) {
  const [state, setState] = useState<Extract<ProgressToWebview, { type: 'state' }>>();
  /** Ids of the cards with an open task list. */
  const [open, setOpen] = useState<readonly string[]>(() => api.getState()?.open ?? []);

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      const message = event.data as ProgressToWebview | null;
      if (message?.type === 'state') {
        setState(message);
      } else if (message?.type === 'collapseAll') {
        setOpen([]);
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [api]);

  useEffect(() => {
    api.setState({ open: [...open] });
  }, [api, open]);

  if (!state) {
    return null;
  }
  const send: Send = (message) => {
    api.postMessage(message);
  };
  const toggle = (id: string): void => {
    setOpen((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]));
  };
  if (state.environments.length === 0) {
    return <EmptyView canOpenEnvironment={state.canOpenEnvironment} send={send} />;
  }
  return (
    <main>
      {state.environments.map((environment) => (
        <Environment
          key={environment.key}
          environment={environment}
          open={open}
          toggle={toggle}
          send={send}
        />
      ))}
    </main>
  );
}

function EmptyView({ canOpenEnvironment, send }: { canOpenEnvironment: boolean; send: Send }) {
  return (
    <main className="empty">
      <p>{t('No AI agent reports progress yet.')}</p>
      <p className="dim">
        {t('Ask your agent to report its tasks with the progress tools of the VS Code bridge.')}
      </p>
      {canOpenEnvironment && (
        <VscodeButton
          onClick={() => {
            send({ type: 'openEnvironment' });
          }}
        >
          {t('Open Coding Environment')}
        </VscodeButton>
      )}
    </main>
  );
}

function Environment(props: {
  environment: EnvironmentView;
  open: readonly string[];
  toggle: (id: string) => void;
  send: Send;
}) {
  const { environment, open, toggle, send } = props;
  const { key, name, agents, here, cards } = environment;
  const agentText = agents.join(', ');
  const hereText = agentText === '' ? t('this window') : t('{0}, this window', agentText);
  return (
    <section className="environment" aria-label={name}>
      <button
        className="environment-title"
        title={t('Show Window')}
        onClick={() => {
          send({ type: 'focusEnvironment', key });
        }}
      >
        <span className="codicon codicon-window" aria-hidden="true" />
        <span className="name">{name}</span>
        <span className="dim">{here ? hereText : agentText}</span>
      </button>
      {cards.map((card) => (
        <Card
          key={card.id}
          card={card}
          isOpen={open.includes(card.id)}
          toggle={toggle}
          send={send}
        />
      ))}
    </section>
  );
}

function Card(props: {
  card: CardView;
  isOpen: boolean;
  toggle: (id: string) => void;
  send: Send;
}) {
  const { card, isOpen, toggle, send } = props;
  const { id, title, status, finished, total, current, url } = card;
  const listId = useId();
  const focus = (): void => {
    send({ type: 'focusCard', id });
  };
  const still = card.staleMinutes !== undefined;
  return (
    <article className={`card is-${status}`}>
      <div className="card-title">
        <StatusIcon status={status} still={still} />
        <button className="name" title={title} onClick={focus}>
          {title}
        </button>
        <span className="dim" title={t('{0} of {1} tasks finished', finished, total)}>
          {`${String(finished)}/${String(total)}`}
        </span>
        <button
          className="icon-button remove"
          title={t('Remove from List')}
          aria-label={t('Remove from List')}
          onClick={() => {
            send({ type: 'remove', id });
          }}
        >
          <span className="codicon codicon-close" aria-hidden="true" />
        </button>
        <button
          className="icon-button"
          title={isOpen ? t('Hide Tasks') : t('Show Tasks')}
          aria-label={isOpen ? t('Hide Tasks') : t('Show Tasks')}
          aria-expanded={isOpen}
          aria-controls={listId}
          onClick={() => {
            toggle(id);
          }}
        >
          <span
            className={`codicon codicon-chevron-${isOpen ? 'down' : 'right'}`}
            aria-hidden="true"
          />
        </button>
      </div>
      <Bar card={card} />
      <div className="now">
        {current && (
          <button className="link-like" title={t('Show Window')} onClick={focus}>
            {current.title}
          </button>
        )}
        <div className="dim">{statusText(card)}</div>
        {card.agent !== undefined && <div className="dim">{card.agent}</div>}
      </div>
      {isOpen && (
        <ul id={listId}>
          {card.tasks.map((task) => (
            <li key={task.id}>
              <StatusIcon status={task.status} still={still} />
              <Task task={task} isCurrent={task.id === current?.id} cardId={id} send={send} />
            </li>
          ))}
        </ul>
      )}
      {(url !== undefined || card.hasHandover) && (
        <div className="card-links">
          {url !== undefined && (
            <button
              className="link"
              title={url}
              onClick={() => {
                send({ type: 'openLink', id });
              }}
            >
              {t('Open Link')}
            </button>
          )}
          {card.hasHandover && (
            <button
              className="link"
              onClick={() => {
                send({ type: 'openHandover', id });
              }}
            >
              {t('Open Handover')}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

function statusText({ status, closed, minutes, staleMinutes, current }: CardView): string {
  if (closed) {
    return status === 'done'
      ? t('Done in {0} min', minutes)
      : status === 'failed'
        ? t('Failed after {0} min', minutes)
        : t('Cancelled after {0} min', minutes);
  }
  if (staleMinutes !== undefined) {
    return t('No update for {0} min', staleMinutes);
  }
  const { note, minutes: taskMinutes = 0 } = current ?? {};
  if (status === 'waiting' && note !== undefined) {
    return t('Waiting for you: {0}', note);
  }
  if (status === 'failed' && note !== undefined) {
    return t('Failed: {0}', note);
  }
  return status === 'running' && taskMinutes > 0
    ? t('Running: {0} min', taskMinutes)
    : statusLabel(status);
}

function Bar({ card: { tasks, finished, total } }: { card: CardView }) {
  return (
    <div
      className="bar"
      role="progressbar"
      aria-label={t('{0} of {1} tasks finished', finished, total)}
      aria-valuemin={0}
      aria-valuenow={finished}
      aria-valuemax={total}
    >
      {total > MAX_BAR_PARTS ? (
        <span className="part is-whole">
          <span style={{ width: `${String((finished / total) * 100)}%` }} />
        </span>
      ) : (
        tasks.map((task) => <span key={task.id} className={`part is-${task.status}`} />)
      )}
    </div>
  );
}

function Task(props: { task: TaskView; isCurrent: boolean; cardId: string; send: Send }) {
  const { task, isCurrent, cardId, send } = props;
  const { id, title, note, url } = task;
  const openLink = (): void => {
    send({ type: 'openLink', id: cardId, taskId: id });
  };
  return (
    <div className="task">
      {isCurrent ? (
        <button
          className="link-like"
          title={t('Show Window')}
          onClick={() => {
            send({ type: 'focusCard', id: cardId });
          }}
        >
          {title}
        </button>
      ) : url !== undefined ? (
        <button className="link" title={url} onClick={openLink}>
          {title}
        </button>
      ) : (
        <span>{title}</span>
      )}
      {isCurrent && url !== undefined && (
        <button className="link" title={url} onClick={openLink}>
          {t('Open Link')}
        </button>
      )}
      {note !== undefined && <div className="dim">{note}</div>}
    </div>
  );
}
