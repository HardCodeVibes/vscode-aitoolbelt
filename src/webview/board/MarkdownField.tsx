// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useId, useLayoutEffect, useRef, useState, type ClipboardEvent } from 'react';

import { movedPosition, type Text } from '../../boards/cardDraft';
import { t } from '../strings';
import { useDialog } from './dialogContext';
import { Counter, Problem } from './dialogParts';
import { MarkdownText } from './MarkdownText';

/** Pasted text is text, also when the clipboard has a picture of it too (Excel and Word do that). */
function imagesOf({ clipboardData }: ClipboardEvent): File[] {
  return clipboardData.types.includes('text/plain')
    ? []
    : [...clipboardData.files].filter((file) => file.type.startsWith('image/'));
}

/** A text field for Markdown. A link of a file goes to the place of the cursor. */
export function MarkdownField(props: {
  /** The key of the text in the state of the dialog. */
  field: string;
  label: string;
  text: string;
  max: number;
  problem: Text | undefined;
  placeholder?: string;
  /** With the tabs Write and Preview. */
  hasPreview?: boolean;
  /** Why the user cannot write here. */
  disabled?: string | undefined;
}) {
  const { field, label, text, max, problem, placeholder, hasPreview = false, disabled } = props;
  const { dialog, actions, images, onLink, onImage } = useDialog();
  const [isPreview, setIsPreview] = useState(false);
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<readonly [number, number]>([text.length, text.length]);
  const shown = useRef(text);
  // A link that comes while the user types: the browser would move the cursor to the end.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = text;
    if (before !== text && area.current) {
      const [start, end] = selection.current;
      area.current.setSelectionRange(
        movedPosition(before, text, start, 'after'),
        movedPosition(before, text, end, 'after'),
      );
    }
  }, [text]);

  const position = (): number => area.current?.selectionEnd ?? text.length;
  const isAttaching = dialog.attaching.includes(field);
  return (
    <div className="markdown-field">
      {hasPreview && (
        <div className="tabs" role="tablist" aria-label={label}>
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              role="tab"
              aria-selected={isPreview === value}
              onClick={() => {
                setIsPreview(value);
              }}
            >
              {value ? t('Preview') : t('Write')}
            </button>
          ))}
        </div>
      )}
      {isPreview ? (
        <div className="preview" role="tabpanel" aria-label={t('Preview')}>
          {text.trim() === '' ? (
            <p className="dim">{t('Nothing to show.')}</p>
          ) : (
            <MarkdownText text={text} images={images} onLink={onLink} onImage={onImage} />
          )}
        </div>
      ) : (
        <>
          <textarea
            ref={area}
            className="input"
            data-field={field}
            aria-label={label}
            aria-invalid={problem !== undefined}
            aria-describedby={problem && id}
            placeholder={placeholder}
            title={disabled}
            readOnly={disabled !== undefined}
            value={text}
            onChange={(event) => {
              const { value, selectionStart, selectionEnd } = event.target;
              shown.current = value;
              selection.current = [selectionStart, selectionEnd];
              actions.setText(field, value);
            }}
            onSelect={(event) => {
              const { selectionStart, selectionEnd } = event.currentTarget;
              selection.current = [selectionStart, selectionEnd];
            }}
            onPaste={(event) => {
              const files = imagesOf(event);
              if (files.length > 0 && disabled === undefined) {
                event.preventDefault();
                for (const file of files) {
                  actions.pasteImage(field, position(), file);
                }
              }
            }}
          />
          <div className="field-tools">
            <button
              type="button"
              className="link"
              disabled={disabled !== undefined || isAttaching}
              title={disabled}
              onClick={() => {
                void actions.attachFile(field, position());
              }}
            >
              <span className="codicon codicon-attach" aria-hidden="true" />
              {isAttaching ? t('Attaching...') : t('Attach File')}
            </button>
            <Counter length={text.length} max={max} />
          </div>
        </>
      )}
      <Problem id={id} problem={problem} />
    </div>
  );
}
