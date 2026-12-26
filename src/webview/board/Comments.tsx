// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';

import {
  commentOf,
  commentRows,
  commentsProblem,
  noteKey,
  noteProblem,
  type CommentRow,
  type Note,
} from '../../boards/cardDraft';
import { LIMITS } from '../../boards/types';
import { t } from '../strings';
import { useDialog } from './dialogContext';
import { ActorIcon, MaybeSaved, Time } from './dialogParts';
import { MarkdownField } from './MarkdownField';
import { MarkdownText } from './MarkdownText';

/** Deeper replies stay on this level and say whom they answer. */
const MAX_LEVEL = 3;
const NEW_NOTE: Note = { kind: 'new', text: '' };

export function Comments() {
  const { dialog, place } = useDialog();
  const { card } = place;
  const { notes } = dialog.draft;
  const lost = Object.values(notes).filter(
    (note) => note.kind !== 'new' && commentOf(note, card) === undefined,
  );
  return (
    <section aria-label={t('Comments')}>
      <h3>{t('Comments')}</h3>
      <ul className="comments">
        {commentRows(card).map((row) => (
          <CommentItem key={`${row.comment.id}:${row.comment.createdAt}`} row={row} />
        ))}
      </ul>
      {lost.map((note) => (
        <NoteEditor key={noteKey(note)} note={note} isLost />
      ))}
      <NoteEditor note={notes['new'] ?? NEW_NOTE} />
    </section>
  );
}

function CommentItem({ row }: { row: CommentRow }) {
  const { dialog, actions, readOnly, place, images, onLink, onImage } = useDialog();
  const { comment, level, parent } = row;
  const { id, createdAt, createdBy, updatedAt, text } = comment;
  const className = `comment level-${Math.min(level, MAX_LEVEL)}`;
  if (comment.deleted) {
    return <li className={`${className} dim`}>{t('Deleted comment')}</li>;
  }
  const target = { id, createdAt };
  const reply: Note = { kind: 'reply', text: '', comment: target };
  // A text field in the browser has no other line ends.
  const edit: Note = { kind: 'edit', text: text.replace(/\r\n?/g, '\n'), comment: target };
  const { notes } = dialog.draft;
  const openReply = notes[noteKey(reply)];
  const openEdit = notes[noteKey(edit)];
  const limit = commentsProblem(place.card);
  const noReply = readOnly ?? (limit && t(limit.text, ...limit.values));
  const action = (label: string, disabled: string | undefined, onClick: () => void) => (
    <button
      type="button"
      className="link"
      aria-label={t('{0}: comment of {1}', label, createdBy.name)}
      disabled={disabled !== undefined}
      title={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const open = (note: Note): void => {
    actions.openNote(note);
    actions.focusField(noteKey(note));
  };
  return (
    <li className={className}>
      <div className="comment-head">
        <ActorIcon actor={createdBy} />
        <b>{createdBy.name}</b>
        <span className="dim">
          <Time iso={createdAt} />
          {updatedAt !== undefined && <> · {t('edited')}</>}
        </span>
      </div>
      {level > MAX_LEVEL && parent && (
        <div className="dim">{t('Reply to {0}', parent.createdBy.name)}</div>
      )}
      {openEdit ? (
        <NoteEditor note={openEdit} />
      ) : (
        <>
          <MarkdownText text={text} images={images} onLink={onLink} onImage={onImage} />
          <div className="comment-actions">
            {action(t('Reply'), noReply, () => {
              open(reply);
            })}
            {action(t('Edit'), readOnly, () => {
              open(edit);
            })}
            {action(t('Delete'), readOnly, () => {
              actions.ask({ kind: 'deleteComment', ...target, name: createdBy.name });
            })}
          </div>
        </>
      )}
      {openReply && <NoteEditor note={openReply} name={createdBy.name} />}
    </li>
  );
}

/** The text field of a new comment, a reply or an edit. "isLost": its comment is gone. */
function NoteEditor(props: { note: Note; name?: string; isLost?: boolean }) {
  const { note, name = '', isLost = false } = props;
  const { dialog, actions, place, readOnly } = useDialog();
  const key = noteKey(note);
  const { kind, text } = note;
  const problem = noteProblem(note, place.card);
  const isSending = dialog.sending.includes(key);
  const isDisabled =
    readOnly !== undefined || problem !== undefined || isSending || text.trim() === '';
  const send = (): void => {
    if (!isDisabled) {
      void actions.sendNote(key, isLost);
    }
  };
  const label =
    kind === 'new'
      ? t('New comment')
      : kind === 'reply'
        ? isLost
          ? t('Reply')
          : t('Reply to {0}', name)
        : t('Edit comment');
  return (
    <div
      className="note"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          // Not a save of the card.
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) {
            send();
          }
        }
      }}
    >
      {isLost && (
        <p className="message">
          <span className="codicon codicon-warning" aria-hidden="true" />
          <span>{t('This comment was deleted. Your text is still here.')}</span>
        </p>
      )}
      {note.sent !== undefined && !isSending && <MaybeSaved />}
      <MarkdownField
        field={key}
        label={label}
        text={text}
        max={LIMITS.comment}
        problem={problem}
        placeholder={t('Write a comment (Markdown)')}
        disabled={readOnly}
      />
      <div className="buttons">
        <VscodeButton
          disabled={isDisabled}
          title={readOnly ?? t('Ctrl+Enter or Cmd+Enter')}
          onClick={send}
        >
          {isLost
            ? t('Post as New Comment')
            : kind === 'edit'
              ? t('Save Comment')
              : kind === 'reply'
                ? t('Reply')
                : t('Comment')}
        </VscodeButton>
        {kind !== 'new' && (
          <VscodeButton
            secondary
            onClick={() => {
              actions.cancelNote(key);
            }}
          >
            {t('Cancel')}
          </VscodeButton>
        )}
      </div>
    </div>
  );
}
