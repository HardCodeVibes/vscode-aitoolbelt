// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useImperativeHandle, useLayoutEffect, useRef, type CSSProperties, type Ref } from 'react';
import type { ClipboardEvent, KeyboardEvent } from 'react';

import { MAX_CELL_LENGTH } from '../../tables/protocol';
import { t } from '../strings';
import type { Size } from './selection';
import type { EditorState } from './tableState';

export interface KeyFieldHandle {
  focus: () => void;
}

export interface KeyFieldProps {
  ref?: Ref<KeyFieldHandle>;
  /** Undefined: nothing is edited. The field waits for keys and is not visible. */
  editor: EditorState | undefined;
  style: CSSProperties;
  /** For screen readers, while nothing is edited: the active cell and its text. */
  cell?: { id: string | undefined; label: string };
  /** The first input. False: it is refused, and its text goes away. */
  onStart?: () => boolean;
  onPaste?: () => void;
  onCopy?: () => void;
  /** An input that cannot be used, because the text of the cell is not here yet. */
  onRefuse: () => void;
  /** Without a value: the user canceled. `by` is there when a key closed the editor. */
  onClose: (value: string | undefined, by: Size | undefined) => void;
}

/** A key that changes text in a field. */
function isInputKey(event: KeyboardEvent): boolean {
  const isCommand = (event.ctrlKey || event.metaKey) && !event.altKey;
  return isCommand
    ? ['v', 'x'].includes(event.key.toLowerCase())
    : event.key.length === 1 || ['Backspace', 'Delete', 'Dead', 'Process'].includes(event.key);
}

/**
 * The owner of the keys in Write mode. It lies over the active cell and always has the focus. The
 * first input makes it the cell editor. So the browser types into a real text field from the start,
 * and dead keys and input methods (IME) work.
 */
export function KeyField(props: KeyFieldProps) {
  const { ref, editor, cell, onStart, onRefuse, onClose } = props;
  const field = useRef<HTMLTextAreaElement>(null);
  const focus = (): void => {
    field.current?.focus({ preventScroll: true });
  };
  useImperativeHandle(ref, () => ({ focus }));

  const id = editor?.id;
  const isTyped = editor?.isTyped === true;
  const isWaiting = editor?.isWaiting === true;
  const text = editor?.text ?? '';
  useLayoutEffect(() => {
    const element = field.current;
    if (!element || isTyped) {
      return; // the text is in the field already, maybe in the middle of an IME input
    }
    element.value = text;
    if (id !== undefined) {
      focus();
      element.select();
    }
  }, [id, isTyped, isWaiting, text]);

  const start = (element: HTMLTextAreaElement): void => {
    if (!editor && onStart?.() !== true) {
      element.value = '';
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    const element = event.currentTarget;
    const key = event.key.toLowerCase();
    const isCommand = (event.ctrlKey || event.metaKey) && !event.altKey;
    const isUndo = isCommand && (key === 'z' || key === 'y');
    // Enter also ends the input of a Japanese or Chinese word.
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (!editor) {
      if (isUndo) {
        event.preventDefault(); // for the file, not for this field
      }
      return; // a key of the table
    }
    if (isUndo) {
      // For the text in this field, not for the file.
      event.stopPropagation();
    } else if (isCommand && key === 's') {
      // VS Code saves the file: the text in this field belongs to it.
      onClose(element.value, { rows: 0, columns: 0 });
    } else if (event.key === 'Enter' && event.altKey) {
      event.preventDefault();
      if (isWaiting) {
        onRefuse();
      } else {
        element.setRangeText('\n', element.selectionStart, element.selectionEnd, 'end');
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onClose(element.value, { rows: 1, columns: 0 });
    } else if (event.key === 'Tab') {
      event.preventDefault();
      onClose(element.value, { rows: 0, columns: event.shiftKey ? -1 : 1 });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose(undefined, { rows: 0, columns: 0 });
    } else if (isWaiting && isInputKey(event)) {
      event.preventDefault();
      onRefuse();
    }
  };

  /** The clipboard of the table goes through the extension, also from the menu of the system. */
  const onClipboard = (event: ClipboardEvent, action: (() => void) | undefined): void => {
    if (!editor) {
      event.preventDefault();
      action?.();
    }
  };

  const editorLabel = editor?.place === undefined ? t('Column name') : t('Cell value');
  return (
    <textarea
      ref={field}
      className={editor ? 'cell-editor' : 'cell-editor idle'}
      aria-label={editor ? editorLabel : cell?.label}
      aria-controls={editor ? undefined : GRID_ID}
      aria-activedescendant={editor ? undefined : cell?.id}
      aria-busy={isWaiting}
      style={props.style}
      rows={1}
      spellCheck={false}
      autoComplete="off"
      maxLength={MAX_CELL_LENGTH}
      readOnly={isWaiting}
      onKeyDown={onKeyDown}
      onCompositionStart={(event) => {
        start(event.currentTarget);
      }}
      onInput={(event) => {
        start(event.currentTarget);
      }}
      onPaste={(event) => {
        onClipboard(event, props.onPaste);
      }}
      onCopy={(event) => {
        onClipboard(event, props.onCopy);
      }}
      onBlur={(event) => {
        if (editor) {
          onClose(event.currentTarget.value, undefined);
        }
      }}
    />
  );
}

/** For `aria-controls`. */
export const GRID_ID = 'table-grid';
