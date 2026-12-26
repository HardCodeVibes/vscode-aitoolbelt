// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useId, useState, type ReactNode } from 'react';

import {
  parentChoices,
  pointsProblem,
  typeChoices,
  waitingFor,
  type CardFields,
  type EditorName,
  type InstantName,
  type Text,
} from '../../boards/cardDraft';
import { childrenOf } from '../../boards/tree';
import {
  CARD_PRIORITIES,
  CARD_STATUSES,
  LIMITS,
  PRIORITY_LABELS,
  STATUS_LABELS,
  TYPE_LABELS,
  type Card,
  type ChecklistItem,
} from '../../boards/types';
import { t } from '../strings';
import { TypeIcon } from './CardTile';
import { useDialog } from './dialogContext';
import { Counter, IconButton, Problem } from './dialogParts';
import { DESCRIPTION } from './dialogState';
import { MarkdownField } from './MarkdownField';
import { MarkdownText } from './MarkdownText';
import { useSentValue } from './requests';
import { stopStepKeys } from './selectKeys';

/** So many cards the search for a blocker shows. */
const MAX_FOUND = 8;

const nameOf = (card: Card): string => `#${card.id} ${card.title}`;
const say = (text: Text): string => t(text.text, ...text.values);

export function TitleField() {
  const { dialog, actions, values, problems, readOnly } = useDialog();
  const id = useId();
  const problem = dialog.draft.changed.title === undefined ? undefined : problems.title;
  return (
    <div className="title-field">
      <input
        type="text"
        className="input"
        data-field="title"
        aria-label={t('Title')}
        aria-invalid={problem !== undefined}
        aria-describedby={problem && id}
        placeholder={t('Title')}
        readOnly={readOnly !== undefined}
        title={readOnly}
        value={values.title}
        onChange={(event) => {
          actions.setField('title', event.target.value);
        }}
      />
      <Counter length={values.title.length} max={LIMITS.title} />
      <Problem id={id} problem={problem} />
    </div>
  );
}

/**
 * The value of a field and how it changes. On a card it is saved at once, and the new value shows
 * while the change runs. The form of a new card keeps it until Create.
 */
function useField<K extends InstantName>(
  name: K,
): [value: CardFields[K], change: (value: CardFields[K]) => void] {
  const { dialog, actions, values } = useDialog();
  const sent = useSentValue(values[name], (value) => actions.changeField(name, () => value));
  return dialog.draft.target.kind === 'card'
    ? sent
    : [
        values[name],
        (value) => {
          actions.setField(name, value);
        },
      ];
}

/** What all selects need. The values of a new card stay as they were sent with Create. */
function useSelectProps() {
  const { dialog, readOnly } = useDialog();
  return {
    className: 'select',
    disabled: readOnly !== undefined || dialog.isSaving,
    title: readOnly,
    onKeyDown: dialog.draft.target.kind === 'card' ? stopStepKeys : undefined,
  };
}

/** Type, status and all other short fields. A new card has no blockers yet. */
export function CardProperties() {
  const { state, dialog, actions, values, place, problems } = useDialog();
  const { board } = state;
  const { card } = place;
  const { type } = values;
  const [parent, setParent] = useField('parent');
  const select = useSelectProps();
  const parents = parentChoices(board, card?.id, type);
  const isKnown = parent === null || parents.some(({ id }) => id === parent);
  const above = board.cards.find(({ id }) => id === parent);
  const isEpic = type === 'epic';
  return (
    <div className="properties">
      <SelectField
        name="type"
        label={t('Type')}
        options={typeChoices(board, card?.id, parent).map((choice) => ({
          value: choice.type,
          label: t(TYPE_LABELS[choice.type]),
          reason: choice.reason && say(choice.reason),
        }))}
      />
      <SelectField
        name="status"
        label={t('Status')}
        options={CARD_STATUSES.map((value) => ({ value, label: t(STATUS_LABELS[value]) }))}
      />
      <SelectField
        name="priority"
        label={t('Priority')}
        options={CARD_PRIORITIES.map((value) => ({ value, label: t(PRIORITY_LABELS[value]) }))}
      />
      {type === 'story' && <StoryPoints />}
      <Property label={t('Parent')} problem={problems.parent}>
        {(id) => (
          <>
            <select
              {...select}
              id={id}
              data-field="parent"
              value={parent ?? ''}
              disabled={select.disabled || (isEpic && parent === null)}
              onChange={(event) => {
                const { value } = event.target;
                setParent(value === '' ? null : Number(value));
              }}
            >
              <option value="">{t('None')}</option>
              {!isKnown && <option value={parent}>{above ? nameOf(above) : `#${parent}`}</option>}
              {parents.map((other) => (
                <option key={other.id} value={other.id}>
                  {nameOf(other)}
                </option>
              ))}
            </select>
            {above && dialog.draft.target.kind === 'card' && (
              <IconButton
                icon="arrow-right"
                label={t('Open #{0}', above.id)}
                onClick={() => {
                  actions.openCard(above.id);
                }}
              />
            )}
            {isEpic && <span className="dim">{t('An epic has no parent.')}</span>}
          </>
        )}
      </Property>
      {card && <Blockers card={card} />}
    </div>
  );
}

/** One row: the label and the control. */
function Property(props: {
  label: string;
  problem?: Text | undefined;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <>
      <label htmlFor={id}>{props.label}</label>
      <div className="property">
        {props.children(id)}
        <Problem problem={props.problem} />
      </div>
    </>
  );
}

function SelectField<K extends 'type' | 'status' | 'priority'>(props: {
  name: K;
  label: string;
  options: readonly { value: CardFields[K]; label: string; reason?: string | undefined }[];
}) {
  const { name, label, options } = props;
  const [shown, change] = useField(name);
  const select = useSelectProps();
  return (
    <Property label={label}>
      {(id) => (
        <select
          {...select}
          id={id}
          data-field={name}
          value={shown}
          onChange={(event) => {
            change(event.target.value as CardFields[K]);
          }}
        >
          {options.map(({ value, label: text, reason }) => (
            <option key={value} value={value} disabled={reason !== undefined}>
              {reason === undefined ? text : `${text} (${reason})`}
            </option>
          ))}
        </select>
      )}
    </Property>
  );
}

/** On a card they are saved with Enter or when the field loses the focus. */
function StoryPoints() {
  const { dialog, actions, problems, readOnly } = useDialog();
  const [shown, change] = useField('storyPoints');
  const { target, points } = dialog.draft;
  const isCard = target.kind === 'card';
  const commit = (): void => {
    const text = actions.takePoints();
    if (text !== undefined) {
      change(text);
    }
  };
  return (
    <Property
      label={t('Story points')}
      problem={points === undefined ? problems.storyPoints : pointsProblem(points)}
    >
      {(id) => (
        <input
          id={id}
          type="text"
          inputMode="decimal"
          className="input points"
          data-field="storyPoints"
          placeholder={t('None')}
          readOnly={readOnly !== undefined || dialog.isSaving}
          title={readOnly}
          value={points ?? shown}
          onChange={(event) => {
            if (isCard) {
              actions.typePoints(event.target.value);
            } else {
              change(event.target.value);
            }
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commit();
            } else if (event.key === 'Escape' && actions.dropPoints()) {
              // Only the number goes back. The dialog stays.
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        />
      )}
    </Property>
  );
}

function Blockers({ card }: { card: Card }) {
  const { state, actions, values, readOnly } = useDialog();
  const [search, setSearch] = useState('');
  const { cards } = state.board;
  const [{ blockedBy }, change] = useSentValue<{ blockedBy: number[]; id?: number }>(
    values,
    ({ blockedBy: next, id = 0 }) =>
      actions.changeField('blockedBy', (now) => {
        const others = now.filter((other) => other !== id);
        return next.includes(id) ? [...others, id] : others;
      }),
  );
  const text = search.trim().toLowerCase();
  const found =
    text === ''
      ? []
      : cards
          .filter(
            (other) =>
              other.id !== card.id &&
              !blockedBy.includes(other.id) &&
              nameOf(other).toLowerCase().includes(text),
          )
          // The card with this id first.
          .sort((a, b) => Number(`#${b.id}` === text) - Number(`#${a.id}` === text))
          .slice(0, MAX_FOUND);
  const waiting = found.length > 0 ? waitingFor(state.board, card.id) : new Set<number>();
  const add = (id: number): void => {
    change({ blockedBy: [...blockedBy, id], id });
    setSearch('');
    actions.focusField('blockedBy');
  };
  return (
    <Property label={t('Blocked by')}>
      {(id) => (
        <div className="blockers">
          {blockedBy.length > 0 && (
            <ul>
              {blockedBy.map((blocker) => {
                const other = cards.find((item) => item.id === blocker);
                return (
                  <li key={blocker} className="row">
                    {other ? (
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          actions.openCard(blocker);
                        }}
                      >
                        {nameOf(other)}
                      </button>
                    ) : (
                      <span>#{blocker}</span>
                    )}
                    {other?.status === 'done' && <span className="dim">{t('Done')}</span>}
                    <IconButton
                      icon="close"
                      label={t('Remove #{0}', blocker)}
                      disabled={readOnly}
                      onClick={() => {
                        change({
                          blockedBy: blockedBy.filter((item) => item !== blocker),
                          id: blocker,
                        });
                        actions.focusField('blockedBy');
                      }}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          <input
            id={id}
            type="text"
            className="input"
            data-field="blockedBy"
            placeholder={t('Add a card: #id or title')}
            readOnly={readOnly !== undefined}
            title={readOnly}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && search !== '') {
                // Only the search ends, not the dialog.
                event.preventDefault();
                event.stopPropagation();
                setSearch('');
              } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
                const first = found.find((other) => !waiting.has(other.id));
                if (first && !event.nativeEvent.isComposing) {
                  add(first.id);
                }
              }
            }}
          />
          {text !== '' && (
            <ul className="found" aria-label={t('Found cards')}>
              {found.map((other) => {
                const isCircle = waiting.has(other.id);
                return (
                  <li key={other.id}>
                    <button
                      type="button"
                      className="row"
                      disabled={isCircle}
                      onClick={() => {
                        add(other.id);
                      }}
                    >
                      <TypeIcon type={other.type} />
                      <span>{nameOf(other)}</span>
                      {isCircle && <span className="dim">{t('This would make a circle.')}</span>}
                    </button>
                  </li>
                );
              })}
              {found.length === 0 && <li className="dim">{t('No cards found.')}</li>}
            </ul>
          )}
        </div>
      )}
    </Property>
  );
}

/** The button of a part that shows its text first. */
export function EditButton({ name, label }: { name: EditorName; label: string }) {
  const { actions, readOnly } = useDialog();
  return (
    <IconButton
      icon="edit"
      label={label}
      disabled={readOnly}
      editOf={name}
      onClick={() => {
        actions.openEditor(name);
        actions.focusField(name);
      }}
    />
  );
}

export function Description() {
  const { dialog, values, problems, readOnly, images, onLink, onImage } = useDialog();
  const { draft } = dialog;
  const isOpen = draft.target.kind !== 'card' || draft.open.includes(DESCRIPTION);
  const { description } = values;
  return (
    <section aria-label={t('Description')}>
      <h3>
        {t('Description')}
        {!isOpen && <EditButton name={DESCRIPTION} label={t('Edit Description')} />}
      </h3>
      {isOpen ? (
        <MarkdownField
          field={DESCRIPTION}
          label={t('Description')}
          text={description}
          max={LIMITS.description}
          problem={problems.description}
          hasPreview
          disabled={readOnly}
        />
      ) : description.trim() === '' ? (
        <p className="dim">{t('No description.')}</p>
      ) : (
        <MarkdownText text={description} images={images} onLink={onLink} onImage={onImage} />
      )}
    </section>
  );
}

export function Checklist() {
  const { dialog, values } = useDialog();
  const isOpen = dialog.draft.open.includes('checklist');
  const { checklist } = values;
  const done = checklist.filter((item) => item.done).length;
  return (
    <section aria-label={t('Checklist')}>
      <h3>
        {t('Checklist')}
        {checklist.length > 0 && <span className="dim">{`${done}/${checklist.length}`}</span>}
        {!isOpen && <EditButton name="checklist" label={t('Edit Checklist')} />}
      </h3>
      {isOpen ? (
        <ChecklistEditor />
      ) : (
        checklist.length > 0 && (
          <ul>
            {checklist.map((item, index) => (
              <li key={`${index} ${item.text}`}>
                <CheckItem item={item} index={index} />
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  );
}

/** A click is saved at once. */
function CheckItem({ item, index }: { item: ChecklistItem; index: number }) {
  const { actions, readOnly } = useDialog();
  const [isDone, setIsDone] = useSentValue(item.done, (value) =>
    actions.check(index, item.text, value),
  );
  return (
    <label className="row" title={readOnly}>
      <input
        type="checkbox"
        checked={isDone}
        disabled={readOnly !== undefined}
        onChange={(event) => {
          setIsDone(event.target.checked);
        }}
      />
      <span>{item.text}</span>
    </label>
  );
}

const itemField = (index: number): string => (index === 0 ? 'checklist' : `checklist-${index}`);

function ChecklistEditor() {
  const { actions, values, problems, readOnly } = useDialog();
  const { checklist } = values;
  const change = (index: number, part: Partial<ChecklistItem>): void => {
    actions.setField(
      'checklist',
      checklist.map((item, other) => (other === index ? { ...item, ...part } : item)),
    );
  };
  const isFull = checklist.length >= LIMITS.checklist;
  return (
    <div className="checklist-editor">
      <ul>
        {checklist.map((item, index) => (
          <li key={index} className="row">
            <input
              type="checkbox"
              aria-label={t('Item {0} is done', index + 1)}
              checked={item.done}
              disabled={readOnly !== undefined}
              onChange={(event) => {
                change(index, { done: event.target.checked });
              }}
            />
            <input
              type="text"
              className="input"
              data-field={itemField(index)}
              aria-label={t('Item {0}', index + 1)}
              readOnly={readOnly !== undefined}
              title={readOnly}
              value={item.text}
              onChange={(event) => {
                change(index, { text: event.target.value });
              }}
            />
            <IconButton
              icon="trash"
              label={t('Remove item {0}', index + 1)}
              disabled={readOnly}
              onClick={() => {
                actions.setField(
                  'checklist',
                  checklist.filter((_, other) => other !== index),
                );
                actions.focusField(itemField(Math.min(index, checklist.length - 2)));
              }}
            />
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="link"
        // Without an item, this is where the user starts.
        data-field={checklist.length === 0 ? 'checklist' : undefined}
        disabled={readOnly !== undefined || isFull}
        title={
          readOnly ??
          (isFull ? t('A checklist can have at most {0} items.', LIMITS.checklist) : undefined)
        }
        onClick={() => {
          actions.setField('checklist', [...checklist, { text: '', done: false }]);
          actions.focusField(itemField(checklist.length));
        }}
      >
        <span className="codicon codicon-add" aria-hidden="true" />
        {t('Add Item')}
      </button>
      <Problem problem={problems.checklist} />
    </div>
  );
}

export function Children({ card }: { card: Card }) {
  const { state, actions, readOnly } = useDialog();
  const children = childrenOf(state.board, card.id);
  if (card.type !== 'epic' && card.type !== 'story') {
    return null;
  }
  return (
    <section aria-label={t('Children')}>
      <h3>
        {t('Children')}
        <IconButton
          icon="add"
          label={t('Add Child')}
          disabled={readOnly}
          onClick={() => {
            actions.open({ kind: 'new', status: 'todo', parent: card.id });
          }}
        />
      </h3>
      <ul>
        {children.map((child) => (
          <li key={child.id}>
            <button
              type="button"
              className="row child"
              onClick={() => {
                actions.openCard(child.id);
              }}
            >
              <TypeIcon type={child.type} />
              <span>{child.title}</span>
              <span className="dim">{t(STATUS_LABELS[child.status])}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
