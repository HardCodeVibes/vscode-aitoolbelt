// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import {
  changesOf,
  hasText,
  isEmpty,
  isTyped,
  noteKey,
  placeOf,
  problemsOf,
  valuesOf,
  type CardFields,
  type Draft,
  type FieldName,
} from '../../boards/cardDraft';
import { childrenOf } from '../../boards/tree';
import { TYPE_LABELS } from '../../boards/types';
import { t } from '../strings';
import {
  CardProperties,
  Checklist,
  Children,
  Description,
  EditButton,
  TitleField,
} from './CardForm';
import { TypeIcon } from './CardTile';
import { Comments } from './Comments';
import { DialogContext, useDialog, type DialogView } from './dialogContext';
import { IconButton, MaybeSaved, shortTime, Time } from './dialogParts';
import type { BoardState, Dialog, DialogActions, Notice, Question } from './dialogState';
import { isLost } from './keptFocus';

interface CardDialogProps {
  state: BoardState;
  dialog: Dialog;
  actions: DialogActions;
  notice: Notice | undefined;
  onCloseNotice: () => void;
  images: ReadonlyMap<string, string>;
  onLink: (href: string) => void;
  onImage: (src: string) => void;
}

const isTextField = (target: EventTarget): boolean =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && target.type === 'text');

/** The dialog of a card, of a new card and of the board. Needs a new "key" for each session. */
export function CardDialog(props: CardDialogProps) {
  const { state, dialog, actions, notice, onCloseNotice, images, onLink, onImage } = props;
  const { draft } = dialog;
  const { target } = draft;
  const box = useRef<HTMLDialogElement>(null);
  /** The last field that had the focus. */
  const lastField = useRef<string>(undefined);
  /** Only a click that starts on the backdrop is a click on it: a selection can end there. */
  const isOnBackdrop = useRef(false);

  useLayoutEffect(() => {
    if (box.current?.open === false) {
      box.current.showModal();
      const first =
        box.current.querySelector<HTMLElement>('[data-first] [data-field]') ??
        box.current.querySelector('h2');
      first?.focus();
    }
  }, []);
  useLayoutEffect(() => {
    const next = actions.takeFocus();
    const find = (selector: string) => box.current?.querySelector<HTMLElement>(selector);
    if (next !== undefined) {
      find(`[data-field="${CSS.escape(next)}"]`)?.focus();
    } else if (isLost(document.activeElement) && document.hasFocus()) {
      // Its field is gone, for example after a save.
      const last = lastField.current === undefined ? undefined : CSS.escape(lastField.current);
      (
        (last === undefined
          ? undefined
          : (find(`[data-field="${last}"]`) ?? find(`[data-edit="${last}"]:enabled`))) ??
        find('h2') ??
        find('[data-field="title"]')
      )?.focus({ preventScroll: true });
    }
  });

  const place = placeOf(target, state);
  const view = useMemo((): DialogView | undefined => {
    return (
      place && {
        state,
        dialog,
        actions,
        place,
        values: valuesOf(draft, place),
        problems: problemsOf(draft, place, state.board),
        readOnly: state.readOnly,
        images,
        onLink,
        onImage,
      }
    );
  }, [state, dialog, actions, place, draft, images, onLink, onImage]);
  const card = place?.card;
  const label =
    target.kind === 'new'
      ? t('New Card')
      : target.kind === 'board'
        ? t('Edit Board')
        : card
          ? `${t(TYPE_LABELS[card.type])} #${card.id}`
          : `#${target.id}`;

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    const isCtrl = event.ctrlKey || event.metaKey;
    if (event.key === 'Escape') {
      // Here and not in "cancel": the browser closes a dialog itself at the second Escape.
      event.preventDefault();
      actions.close();
    } else if (event.key === 'Enter' && isCtrl) {
      event.preventDefault();
      if (!event.repeat) {
        actions.save();
      }
    } else if (
      isCtrl &&
      ['z', 'y'].includes(event.key.toLowerCase()) &&
      isTextField(event.target)
    ) {
      // For the text in this field, not for the board.
      event.stopPropagation();
    }
  };

  return (
    <dialog
      ref={box}
      className={target.kind === 'board' ? 'dialog small' : 'dialog'}
      aria-label={card ? `${label}, ${card.title}` : label}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        const field = event.target.closest<HTMLElement>('[data-field], [data-edit]');
        if (field) {
          lastField.current = field.dataset['field'] ?? field.dataset['edit'];
        }
      }}
      onCancel={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          actions.close();
        }
      }}
      onClose={(event) => {
        // The browser closed it, but only the state decides that.
        if (event.target === event.currentTarget && event.currentTarget.isConnected) {
          event.currentTarget.showModal();
        }
      }}
      onMouseDown={(event) => {
        isOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (isOnBackdrop.current && event.target === event.currentTarget) {
          actions.close();
        }
      }}
    >
      {/* A click on a text keeps the focus in the dialog, so its keys go on working. */}
      <div className="dialog-box" tabIndex={-1}>
        <div className="dialog-head">
          {card && <TypeIcon type={card.type} isPlain />}
          <span className="dim">{target.kind === 'card' ? label : ''}</span>
          <span className="grow" />
          {card && state.canSend && (
            <IconButton
              icon="robot"
              label={t('Send to Agent')}
              onClick={() => {
                actions.sendToAgent();
              }}
            />
          )}
          {view && card && (
            <DialogContext value={view}>
              <MoreActions />
            </DialogContext>
          )}
          <IconButton
            icon="close"
            label={t('Close')}
            onClick={() => {
              actions.close();
            }}
          />
        </div>
        <div className="dialog-body">
          {state.readOnly !== undefined && (
            <p className="read-only">
              <span className="codicon codicon-lock" aria-hidden="true" />
              <span>{state.readOnly}</span>
            </p>
          )}
          {view ? (
            <DialogContext value={view}>
              <Content label={label} />
            </DialogContext>
          ) : (
            <Gone draft={draft} />
          )}
        </div>
        <div className="dialog-foot">
          {notice && <NoticeBox notice={notice} onClose={onCloseNotice} />}
          {draft.sent !== undefined && !dialog.isSaving && <MaybeSaved />}
          {dialog.isTooLarge && (
            <p className="message">
              <span className="codicon codicon-warning" aria-hidden="true" />
              <span>
                {t(
                  'Your texts are very long. Save or copy them before you go to another tab, or they are lost.',
                )}
              </span>
            </p>
          )}
          {dialog.error !== undefined && (
            <ErrorBox text={dialog.error} onClose={actions.clearError} />
          )}
          {draft.kept?.map((fields, index) => (
            <div key={index} className="message-box" role="status">
              <p>{t('This is your text. It is not saved. You can copy it.')}</p>
              <TextList fields={fields} />
              <div className="buttons">
                <VscodeButton
                  secondary
                  onClick={() => {
                    actions.closeKept(index);
                  }}
                >
                  {t('Close Message')}
                </VscodeButton>
              </div>
            </div>
          ))}
          {dialog.question ? (
            <QuestionBox
              question={dialog.question}
              id={target.kind === 'card' ? target.id : 0}
              isTextLost={hasText(draft, place)}
              actions={actions}
            />
          ) : (
            view && (
              <DialogContext value={view}>
                <SaveBar />
              </DialogContext>
            )
          )}
        </div>
      </div>
    </dialog>
  );
}

function Content({ label }: { label: string }) {
  const { dialog, place, values } = useDialog();
  const { target, open } = dialog.draft;
  const { card } = place;
  if (!card) {
    return (
      <>
        <h2 tabIndex={-1}>{label}</h2>
        <div data-first>
          <TitleField />
        </div>
        {target.kind === 'new' && <CardProperties />}
        <Description />
      </>
    );
  }
  return (
    <>
      {open.includes('title') ? (
        <TitleField />
      ) : (
        <div className="dialog-title">
          <h2 tabIndex={-1}>{values.title}</h2>
          <EditButton name="title" label={t('Edit Title')} />
        </div>
      )}
      <CardProperties />
      <Description />
      <Checklist />
      <Children card={card} />
      <Comments />
      <div className="stamps dim">
        <div>
          {t('Created by {0}', card.createdBy.name)}, <Time iso={card.createdAt} />
        </div>
        {card.updatedAt !== undefined && card.updatedBy && (
          <div>
            {t('Updated by {0}', card.updatedBy.name)}, <Time iso={card.updatedAt} />
          </div>
        )}
      </div>
    </>
  );
}

/** Save and Cancel, or the choice after somebody else changed the same card. */
function SaveBar() {
  const { dialog, actions, place, problems, readOnly } = useDialog();
  const { draft, isSaving } = dialog;
  const { target } = draft;
  const changes = changesOf(draft, place);
  const isChanged = !isEmpty(changes);
  if (target.kind === 'card' && !isChanged && draft.open.length === 0) {
    return null;
  }
  const [problem] = Object.values(problems);
  const reason = readOnly ?? (problem && t(problem.text, ...problem.values));
  const isDisabled = reason !== undefined || isSaving || !(isChanged || target.kind === 'new');
  if (dialog.hasConflict && isChanged) {
    const { updatedAt, updatedBy } = place.card ?? {};
    return (
      <div className="message-box" role="alert">
        <p>
          {target.kind === 'board'
            ? t('The title or the description of the board was changed meanwhile.')
            : t('This card was changed meanwhile.')}{' '}
          {updatedAt !== undefined &&
            updatedBy &&
            t('Last change: {0}, {1}.', updatedBy.name, shortTime(updatedAt))}
        </p>
        <p>{t('Keep Mine replaces this:')}</p>
        <TextList
          fields={Object.fromEntries(
            Object.keys(changes).map((name) => [name, place.fields[name as FieldName]]),
          )}
        />
        {reason !== undefined && <p className="dim">{reason}</p>}
        <div className="buttons">
          <VscodeButton disabled={isDisabled} title={reason} onClick={actions.keepMine}>
            {t('Keep Mine')}
          </VscodeButton>
          <VscodeButton
            secondary
            disabled={readOnly !== undefined}
            title={readOnly}
            onClick={actions.takeTheirs}
          >
            {t('Use Theirs')}
          </VscodeButton>
        </div>
      </div>
    );
  }
  return (
    <div className="buttons save-bar">
      {/* An empty title is no error before the user has typed. */}
      {reason !== undefined && (
        <span className="reason" role="status">
          {reason}
        </span>
      )}
      <VscodeButton secondary onClick={actions.cancelChanges}>
        {t('Cancel')}
      </VscodeButton>
      <VscodeButton
        disabled={isDisabled}
        title={reason ?? t('Ctrl+Enter or Cmd+Enter')}
        onClick={actions.save}
      >
        {target.kind === 'new' ? t('Create') : t('Save')}
      </VscodeButton>
    </div>
  );
}

function QuestionBox(props: {
  question: Question;
  id: number;
  isTextLost: boolean;
  actions: DialogActions;
}) {
  const { question, id, isTextLost, actions } = props;
  const first = useRef<ComponentRef<typeof VscodeButton>>(null);
  useEffect(() => {
    const button = first.current;
    // The web component can take the focus only after its first render.
    void Promise.resolve(button?.updateComplete).then(() => {
      button?.focus();
    });
  }, [question]);
  const [text, no, yes] = ((): [string, string, string] => {
    switch (question.kind) {
      case 'deleteCard':
        return [
          t('Delete card #{0}? Undo brings it back.', id) +
            (isTextLost ? ` ${t('Your text that is not saved is lost.')}` : ''),
          t('Cancel'),
          t('Delete Card'),
        ];
      case 'deleteComment':
        return [
          t('Delete the comment of {0}? Undo brings it back.', question.name),
          t('Cancel'),
          t('Delete Comment'),
        ];
      case 'send':
        return [
          t('Your text is not saved, so the agent does not see it. Send the card without it?'),
          t('Cancel'),
          t('Send to Agent'),
        ];
      default:
        return [
          t('You have changes that are not saved. Throw them away?'),
          t('Keep Editing'),
          t('Throw Away'),
        ];
    }
  })();
  return (
    <div className="message-box" role="alertdialog" aria-label={text}>
      <p>{text}</p>
      <div className="buttons">
        <VscodeButton ref={first} onClick={actions.close}>
          {no}
        </VscodeButton>
        <VscodeButton
          secondary
          onClick={() => {
            actions.confirm();
          }}
        >
          {yes}
        </VscodeButton>
      </div>
    </div>
  );
}

/** The menu with Delete Card. */
function MoreActions() {
  const { state, actions, place, readOnly } = useDialog();
  const [isOpen, setIsOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const item = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (isOpen) {
      item.current?.focus();
    }
  }, [isOpen]);
  const id = place.card?.id ?? 0;
  const reason =
    readOnly ??
    (childrenOf(state.board, id).length > 0
      ? t('This card has children. Move or delete them first.')
      : undefined);
  return (
    <span
      className="more"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setIsOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (isOpen && (event.key === 'Escape' || event.key === 'Tab')) {
          event.preventDefault();
          event.stopPropagation();
          button.current?.focus();
          setIsOpen(false);
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className="icon-button"
        title={t('More Actions')}
        aria-label={t('More Actions')}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => {
          setIsOpen(!isOpen);
        }}
      >
        <span className="codicon codicon-ellipsis" aria-hidden="true" />
      </button>
      {isOpen && (
        <div className="menu" role="menu" aria-label={t('More Actions')}>
          <button
            ref={item}
            type="button"
            role="menuitem"
            // Not "disabled": the focus must reach it, so that a screen reader reads the reason.
            aria-disabled={reason !== undefined}
            onClick={() => {
              if (reason === undefined) {
                setIsOpen(false);
                actions.ask({ kind: 'deleteCard' });
              }
            }}
          >
            <span className="codicon codicon-trash" aria-hidden="true" />
            <span>
              {t('Delete Card')}
              {reason !== undefined && <span className="menu-reason">{reason}</span>}
            </span>
          </button>
        </div>
      )}
    </span>
  );
}

/** The fields that wait for Save, and typed story points. Only they can be lost. */
const FIELD_LABELS = {
  title: 'Title',
  description: 'Description',
  checklist: 'Checklist',
  storyPoints: 'Story points',
} as const;
type TextFields = Partial<Pick<CardFields, keyof typeof FIELD_LABELS>>;

/** A field as a text that can be read and copied. */
function fieldText(fields: TextFields, name: keyof TextFields): string {
  return name === 'checklist'
    ? (fields.checklist ?? []).map(({ text, done }) => `- [${done ? 'x' : ' '}] ${text}`).join('\n')
    : (fields[name] ?? '');
}

function TextList({ fields }: { fields: TextFields }) {
  return (
    <>
      {(Object.keys(fields) as (keyof TextFields)[]).map((name) => (
        <CopyText key={name} label={t(FIELD_LABELS[name])} text={fieldText(fields, name)} />
      ))}
    </>
  );
}

/** Long texts and texts with several lines get a field, so that Ctrl+A selects only them. */
function CopyText({ label, text }: { label: string; text: string }): ReactNode {
  return (
    <label className="copy-text">
      <span className="dim">{label}</span>
      {text === '' ? (
        <span>{t('None')}</span>
      ) : (
        <textarea
          className="input"
          readOnly
          rows={Math.min(6, text.split('\n').length + Math.floor(text.length / 90))}
          value={text}
        />
      )}
    </label>
  );
}

/** The card is deleted, but nothing that the user typed is lost. */
function Gone({ draft }: { draft: Draft }) {
  const notes = Object.values(draft.notes).filter((note) => isTyped(note, undefined));
  const { changed, points } = draft;
  const fields = points === undefined ? changed : { ...changed, storyPoints: points };
  const hasTyped = !isEmpty(fields) || notes.length > 0;
  return (
    <>
      <h2 tabIndex={-1}>{t('This card was deleted.')}</h2>
      {hasTyped && <p>{t('Your text is still here. You can copy it.')}</p>}
      <TextList fields={fields} />
      {notes.map((note) => (
        <CopyText key={noteKey(note)} label={t('Comment')} text={note.text} />
      ))}
    </>
  );
}

function ErrorBox({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <div className="error" role="alert">
      <span className="codicon codicon-error" aria-hidden="true" />
      <span>{text}</span>
      <IconButton icon="close" label={t('Close Message')} onClick={onClose} />
    </div>
  );
}

/** In the dialog, or on the board when the dialog is closed. */
export function NoticeBox({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  const { text, link } = notice;
  return (
    <div className="notice" role="alert">
      <span className="codicon codicon-info" aria-hidden="true" />
      <span>
        {text} {link !== undefined && <code>{link}</code>}
      </span>
      <IconButton icon="close" label={t('Close Message')} onClick={onClose} />
    </div>
  );
}
