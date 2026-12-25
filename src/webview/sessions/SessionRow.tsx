// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { SESSION_AGENT_LABELS, type SessionView } from '../../sessions/model';
import { t } from '../strings';
import { formatDateTime, formatRelativeTime } from './relativeTime';

export interface SessionRowProps {
  session: SessionView;
  now: number;
  editing: boolean;
  onEdit: (editing: boolean) => void;
  onFavorite: (favorite: boolean) => void;
  onRename: (title: string) => void;
  onResetTitle: () => void;
  onResume: () => void;
  onCopyId: () => void;
}

/** One session in the list. */
export function SessionRow(props: SessionRowProps) {
  const { session } = props;
  const agent = SESSION_AGENT_LABELS[session.agent];

  const onRowKeyDown = (event: KeyboardEvent<HTMLLIElement>): void => {
    if (props.editing || event.target !== event.currentTarget) {
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      props.onResume();
    } else if (event.key === 'F2') {
      event.preventDefault();
      props.onEdit(true);
    }
  };

  return (
    <li
      className={`session${session.favorite ? ' favorite' : ''}`}
      tabIndex={0}
      aria-label={`${session.displayTitle}, ${agent}`}
      onKeyDown={onRowKeyDown}
      onDoubleClick={() => {
        if (!props.editing) {
          props.onResume();
        }
      }}
    >
      <IconButton
        icon={session.favorite ? 'star-full' : 'star-empty'}
        label={session.favorite ? t('Remove from favorites') : t('Add to favorites')}
        pressed={session.favorite}
        className="favorite-button"
        onClick={() => {
          props.onFavorite(!session.favorite);
        }}
      />

      <div className="session-main">
        {props.editing ? (
          <TitleEditor
            value={session.displayTitle}
            onSave={(title) => {
              props.onEdit(false);
              if (title !== session.displayTitle) {
                props.onRename(title);
              }
            }}
            onCancel={() => {
              props.onEdit(false);
            }}
          />
        ) : (
          <div className="session-title" title={session.displayTitle}>
            {session.displayTitle}
          </div>
        )}
        <div className="session-meta">
          <span className={`agent agent-${session.agent}`}>{agent}</span>
          {session.cwd && (
            <span className="folder" title={session.cwd}>
              <span className="codicon codicon-folder" aria-hidden="true" />
              {session.cwd}
            </span>
          )}
          <span className="time" title={formatDateTime(session.updatedAt, locale())}>
            {formatRelativeTime(session.updatedAt, props.now, locale())}
          </span>
          {session.hasCustomTitle && (
            <span className="original-title" title={t('Original title: {0}', session.title)}>
              <span className="codicon codicon-edit" aria-hidden="true" />
              {t('renamed')}
            </span>
          )}
        </div>
      </div>

      <div className="session-actions">
        <IconButton
          icon="edit"
          label={t('Rename (F2)')}
          onClick={() => {
            props.onEdit(true);
          }}
        />
        {session.hasCustomTitle && (
          <IconButton icon="discard" label={t('Reset title')} onClick={props.onResetTitle} />
        )}
        <IconButton icon="copy" label={t('Copy session ID')} onClick={props.onCopyId} />
        <button type="button" className="resume-button" onClick={props.onResume}>
          <span className="codicon codicon-play" aria-hidden="true" />
          {t('Resume')}
        </button>
      </div>
    </li>
  );
}

/** The language of VS Code (set as `lang` on the HTML element by the extension). */
function locale(): string | undefined {
  return document.documentElement.lang || undefined;
}

function IconButton(props: {
  icon: string;
  label: string;
  onClick: () => void;
  pressed?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`icon-button${props.className ? ` ${props.className}` : ''}`}
      title={props.label}
      aria-label={props.label}
      {...(props.pressed !== undefined ? { 'aria-pressed': props.pressed } : {})}
      onClick={(event) => {
        event.stopPropagation();
        props.onClick();
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
      }}
    >
      <span className={`codicon codicon-${props.icon}`} aria-hidden="true" />
    </button>
  );
}

function TitleEditor(props: {
  value: string;
  onSave: (title: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(props.value);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const save = (): void => {
    if (done.current) {
      return;
    }
    done.current = true;
    const title = value.trim();
    if (title === '') {
      props.onCancel();
    } else {
      props.onSave(title);
    }
  };

  return (
    <input
      ref={input}
      className="title-input"
      aria-label={t('Session title')}
      value={value}
      maxLength={200}
      onChange={(event) => {
        setValue(event.target.value);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          save();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          done.current = true;
          props.onCancel();
        }
      }}
      onBlur={save}
      onDoubleClick={(event) => {
        event.stopPropagation();
      }}
    />
  );
}
