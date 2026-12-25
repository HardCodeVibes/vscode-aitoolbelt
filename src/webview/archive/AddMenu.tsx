// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useRef, useState, type ComponentRef, type KeyboardEvent } from 'react';

import { t } from '../strings';

function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const index = items.findIndex((item) => item === document.activeElement);
  const last = items.length - 1;
  const next = {
    ArrowDown: index === last ? 0 : index + 1,
    ArrowUp: index <= 0 ? last : index - 1,
    Home: 0,
    End: last,
  }[event.key];
  if (next !== undefined) {
    event.preventDefault();
    items[next]?.focus();
  }
}

/** The **Add...** button. Windows and Linux cannot pick files and folders in one dialog. */
export function AddMenu(props: { onAdd: (type: 'addFiles' | 'addFolder') => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<ComponentRef<typeof VscodeButton>>(null);
  const close = (): void => {
    // Before the menu goes away: the keyboard focus must not get lost.
    button.current?.focus();
    setOpen(false);
  };
  return (
    <div
      className="add"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      <VscodeButton
        ref={button}
        secondary
        title={t('Add...')}
        aria-haspopup="menu"
        aria-expanded={open}
        onKeyDown={(event) => {
          // The button opens the menu on keydown. The rest of this key press must not reach the
          // first entry, which has the focus then.
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
          }
        }}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span className="codicon codicon-add" aria-hidden="true" />{' '}
        <span className="text">{t('Add...')}</span>
      </VscodeButton>
      {open && (
        <div
          className="menu"
          role="menu"
          aria-label={t('Add...')}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
              // The user still holds the key that opened the menu.
              event.preventDefault();
            } else if (event.key === 'Escape') {
              close();
            } else {
              moveFocus(event);
            }
          }}
        >
          {(['addFiles', 'addFolder'] as const).map((type, index) => (
            <button
              key={type}
              type="button"
              role="menuitem"
              autoFocus={index === 0}
              onClick={() => {
                close();
                props.onAdd(type);
              }}
            >
              {type === 'addFiles' ? t('Add Files...') : t('Add Folder...')}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
