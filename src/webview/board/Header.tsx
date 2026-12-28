// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeIcon, VscodeTextfield } from '@vscode-elements/react-elements';
import { useEffect, useRef, useState } from 'react';

import { MAX_SEARCH, type BoardToWebview } from '../../boards/protocol';
import type { BoardFilter } from '../../boards/tree';
import {
  CARD_PRIORITIES,
  PRIORITY_LABELS,
  TYPE_LABELS,
  type BoardOperation,
  type CardPriority,
  type CardType,
} from '../../boards/types';
import { t } from '../strings';
import { TypeIcon } from './CardTile';
import { IconButton } from './dialogParts';
import { MarkdownText } from './MarkdownText';
import { useSentValue, type Applied } from './requests';

/** Epics are the rows, so there is nothing to filter. */
const FILTER_TYPES: readonly CardType[] = ['story', 'bug', 'task'];

interface HeaderProps {
  state: Extract<BoardToWebview, { type: 'board' }>;
  images: ReadonlyMap<string, string>;
  filter: BoardFilter;
  onFilter: (filter: Partial<BoardFilter>) => void;
  onNew: () => void;
  /** Edits the title and the description. */
  onEdit: () => void;
  onLink: (href: string) => void;
  onImage: (src: string) => void;
  apply: (operations: BoardOperation[]) => Promise<Applied>;
}

export function Header(props: HeaderProps) {
  const { state, images, filter, onFilter, onNew, onEdit, onLink, onImage, apply } = props;
  const { board, readOnly, access } = state;
  return (
    <header>
      <div className="head">
        <h1>{board.title || t('Board')}</h1>
        <AccessSwitch access={access} isReadOnly={readOnly !== undefined} apply={apply} />
        <IconButton
          icon="edit"
          label={t('Edit Title and Description')}
          disabled={readOnly}
          onClick={onEdit}
        />
      </div>
      {board.description && (
        <Description text={board.description} images={images} onLink={onLink} onImage={onImage} />
      )}
      {readOnly !== undefined && (
        <p className="read-only">
          <span className="codicon codicon-lock" aria-hidden="true" />
          <span>{readOnly}</span>
        </p>
      )}
      {board.cards.length > 0 && (
        <div className="tools">
          <VscodeButton disabled={readOnly !== undefined} onClick={onNew}>
            <span className="codicon codicon-add" aria-hidden="true" />
            {t('New Card')}
          </VscodeButton>
          <VscodeTextfield
            className="search"
            type="search"
            label={t('Search cards')}
            placeholder={t('Search cards')}
            maxLength={MAX_SEARCH}
            value={filter.text}
            onInput={(event) => {
              const { value } = event.target as HTMLInputElement;
              onFilter({ text: value.slice(0, MAX_SEARCH) });
            }}
            onKeyDown={(event) => {
              const key = event.key.toLowerCase();
              if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(key)) {
                // For the text in this field, not for the board.
                event.stopPropagation();
              }
            }}
          >
            <VscodeIcon slot="content-before" name="search" />
          </VscodeTextfield>
          <Filters filter={filter} onFilter={onFilter} />
        </div>
      )}
    </header>
  );
}

function AccessSwitch(props: {
  access: HeaderProps['state']['access'];
  isReadOnly: boolean;
  apply: HeaderProps['apply'];
}) {
  const { access, isReadOnly, apply } = props;
  const [isOn, setIsOn] = useSentValue(access === 'on', (value) =>
    apply([{ op: 'access', value }]),
  );
  const isDisabled = isReadOnly || access === 'outside';
  return (
    <button
      type="button"
      className="access"
      role="switch"
      aria-checked={isOn}
      // Not "disabled": the keyboard must reach it, so that a screen reader reads the reason.
      aria-disabled={isDisabled}
      title={
        access === 'outside'
          ? t(
              'Agents cannot use this board. They can use boards in the ".aitools" folder of a coding environment, and boards that are open as tabs. Possible reasons: this window has no coding environment, the setting "aitoolbelt.openTabs.share" is off, the window is not trusted, or the path has a symbolic link.',
            )
          : t(
              'Agents find and change this board with the VS Code bridge. This is no protection for a file in the container: an agent can still read and change it there.',
            )
      }
      onClick={() => {
        if (!isDisabled) {
          setIsOn(!isOn);
        }
      }}
    >
      <span className="codicon codicon-robot" aria-hidden="true" />
      {t('Available to agents')}
      <span className="track" aria-hidden="true" />
    </button>
  );
}

/** A long text shows only its first lines. */
function Description(props: {
  text: string;
  images: ReadonlyMap<string, string>;
  onLink: (href: string) => void;
  onImage: (src: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isLong, setIsLong] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (!element || isOpen) {
      return;
    }
    // Calls it now, and when the width changes or an image comes.
    const observer = new ResizeObserver(() => {
      setIsLong(element.scrollHeight > element.clientHeight + 1);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [isOpen, props.text]);
  return (
    <div className="description">
      <div ref={box} className={isOpen ? 'is-open' : 'is-short'}>
        <MarkdownText {...props} />
      </div>
      {isLong && (
        <button
          type="button"
          className="link"
          aria-expanded={isOpen}
          onClick={() => {
            box.current?.scrollTo({ top: 0 });
            setIsOpen(!isOpen);
          }}
        >
          {isOpen ? t('Show Less') : t('Show More')}
        </button>
      )}
    </div>
  );
}

function Filters({ filter, onFilter }: Pick<HeaderProps, 'filter' | 'onFilter'>) {
  // An empty list means all types.
  const shown = filter.types.length === 0 ? FILTER_TYPES : filter.types;
  const toggle = (type: CardType): void => {
    const types = FILTER_TYPES.filter((other) => (other === type) !== shown.includes(other));
    onFilter({ types: types.length === FILTER_TYPES.length ? [] : types });
  };
  return (
    <div className="filters">
      {FILTER_TYPES.map((type) => {
        const label = t(TYPE_LABELS[type]);
        const isShown = shown.includes(type);
        return (
          <button
            key={type}
            type="button"
            className="chip"
            aria-pressed={isShown}
            aria-label={label}
            title={isShown ? t('Hide {0} cards', label) : t('Show {0} cards', label)}
            onClick={() => {
              toggle(type);
            }}
          >
            <TypeIcon type={type} isPlain />
            {label}
          </button>
        );
      })}
      <select
        className="select"
        aria-label={t('Priority')}
        title={t('Priority')}
        value={filter.priorities[0] ?? ''}
        onChange={(event) => {
          const { value } = event.target;
          onFilter({ priorities: value === '' ? [] : [value as CardPriority] });
        }}
      >
        <option value="">{t('All Priorities')}</option>
        {CARD_PRIORITIES.map((priority) => (
          <option key={priority} value={priority}>
            {t(PRIORITY_LABELS[priority])}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="chip only-blocked"
        aria-pressed={filter.blocked}
        title={t('Show only blocked cards')}
        onClick={() => {
          onFilter({ blocked: !filter.blocked });
        }}
      >
        <span className="codicon codicon-circle-slash" aria-hidden="true" />
        {t('Blocked')}
      </button>
    </div>
  );
}
