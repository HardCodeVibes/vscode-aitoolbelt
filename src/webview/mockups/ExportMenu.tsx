// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeProgressRing } from '@vscode-elements/react-elements';
import { useRef, useState, type ComponentRef, type KeyboardEvent } from 'react';

import type { ExportFormat, MockupString } from '../../mockups/protocol';
import { t } from '../strings';

const ENTRIES: readonly (readonly [ExportFormat, MockupString])[] = [
  ['pngScreen', 'PNG (Screen)'],
  ['pngFull', 'PNG (Full Page)'],
  ['svg', 'SVG'],
  ['html', 'HTML'],
  ['zip', 'ZIP (All Designs)'],
  ['figmaClipboard', 'Copy for Figma'],
  ['figmaHtml', 'HTML for Figma'],
  ['figmaAgent', 'Send to Figma with Agent'],
];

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

export function ExportMenu(props: {
  busy: boolean;
  onExport: (format: ExportFormat) => void;
  /** Only when the running export can be cancelled. */
  onCancel?: (() => void) | undefined;
}) {
  const { busy, onExport, onCancel } = props;
  const [open, setOpen] = useState(false);
  const button = useRef<ComponentRef<typeof VscodeButton>>(null);
  const close = (): void => {
    // Before the menu goes away: the keyboard focus must not get lost.
    button.current?.focus();
    setOpen(false);
  };
  return (
    <div
      className="export"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      {busy && <VscodeProgressRing className="ring" />}
      {busy && onCancel && (
        <VscodeButton secondary onClick={onCancel}>
          {t('Cancel')}
        </VscodeButton>
      )}
      <VscodeButton
        ref={button}
        disabled={busy}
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
        {busy ? t('Exporting...') : t('Export')}{' '}
        <span className="codicon codicon-chevron-down" aria-hidden="true" />
      </VscodeButton>
      {open && !busy && (
        <div
          className="menu"
          role="menu"
          aria-label={t('Export')}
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
          {ENTRIES.map(([format, label], index) => (
            <button
              key={format}
              type="button"
              role="menuitem"
              autoFocus={index === 0}
              onClick={() => {
                close();
                onExport(format);
              }}
            >
              {t(label)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
