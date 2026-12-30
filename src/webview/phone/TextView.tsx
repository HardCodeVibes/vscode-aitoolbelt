// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The text of a tab with colors, only to read. Load it with `import()`: CodeMirror is large. */

import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, type Extension, type StateEffect } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useLayoutEffect, useRef } from 'react';

import { changesOf } from './textChanges';

interface TextViewProps {
  text: string;
  language: Extension | undefined;
  isWrapped: boolean;
  isLarge: boolean;
  /** For screen readers. */
  label: string;
}

export function TextView(props: TextViewProps) {
  const { text, language, isWrapped, isLarge } = props;
  const parent = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor>(undefined);
  const start = useRef(props);

  useLayoutEffect(() => {
    if (!parent.current) {
      return undefined;
    }
    const own = new Editor(parent.current, start.current);
    editor.current = own;
    return () => {
      own.view.destroy();
    };
  }, []);

  useEffect(() => {
    editor.current?.setText(text);
  }, [text]);
  useEffect(() => {
    editor.current?.setLook({ language, isWrapped, isLarge });
  }, [language, isWrapped, isLarge]);

  return <div className="code" ref={parent} />;
}

type Look = Pick<TextViewProps, 'language' | 'isWrapped' | 'isLarge'>;

const lookOf = ({ language, isWrapped, isLarge }: Look): Extension => [
  language ?? [],
  isWrapped ? EditorView.lineWrapping : [],
  isLarge ? largeText : [],
];

class Editor {
  readonly view: EditorView;
  private readonly look = new Compartment();

  constructor(parent: HTMLElement, props: TextViewProps) {
    this.view = new EditorView({
      parent,
      doc: props.text,
      extensions: [
        EditorView.cspNonce.of(document.getElementById('root')?.dataset['nonce'] ?? ''),
        EditorState.readOnly.of(true),
        // Else a tap opens the keyboard of the phone.
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({
          'aria-label': props.label,
          'aria-readonly': 'true',
          tabindex: '0',
        }),
        lineNumbers(),
        syntaxHighlighting(codeColors),
        theme,
        this.look.of(lookOf(props)),
      ],
    });
  }

  setLook(look: Look): void {
    const { view } = this;
    const first = view.scrollDOM.scrollTop > 0 ? this.firstVisible() : undefined;
    view.dispatch({ effects: this.look.reconfigure(lookOf(look)) });
    if (first !== undefined) {
      this.afterMeasure(EditorView.scrollIntoView(first, { y: 'start', yMargin: 0 }));
    }
  }

  /**
   * The heights of many lines can change, and in a long text the place would then be far away. The editor
   * must measure the new lines before: it does that in the same frame, but earlier.
   */
  private afterMeasure(place: StateEffect<unknown>): void {
    const { view } = this;
    const { doc } = view.state;
    requestAnimationFrame(() => {
      if (view.dom.isConnected && view.state.doc === doc) {
        view.dispatch({ effects: place });
      }
    });
  }

  private firstVisible(): number {
    const { view } = this;
    const { left, top } = view.scrollDOM.getBoundingClientRect();
    // Right of the line numbers, and a bit below the edge.
    return view.posAtCoords({ x: left + view.contentDOM.offsetLeft + 1, y: top + 4 }, false);
  }

  /** The first line on the screen stays there. */
  setText(text: string): void {
    const { view } = this;
    const next = view.state.toText(text);
    if (next.eq(view.state.doc)) {
      return;
    }
    const changes = view.state.changes(changesOf(view.state.doc.toString(), next.toString()));
    // Without this, the editor would follow the end of the text when the user is there.
    const place = view.scrollDOM.scrollTop > 0 ? view.scrollSnapshot().map(changes) : undefined;
    view.dispatch({ changes, effects: place ?? [] });
    if (place) {
      this.afterMeasure(place);
    }
  }
}

// ---------- look ----------

/** The colors are in phone.css, for light and dark. */
export const codeColors = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.self, tags.bool, tags.null],
    color: 'var(--code-keyword)',
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp, tags.inserted, tags.quote],
    color: 'var(--code-string)',
  },
  { tag: [tags.comment, tags.meta], color: 'var(--code-comment)' },
  {
    tag: [tags.number, tags.unit, tags.color, tags.atom, tags.escape, tags.attributeName],
    color: 'var(--code-number)',
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.definition(tags.propertyName),
      tags.typeName,
      tags.className,
      tags.namespace,
      tags.tagName,
      tags.labelName,
      tags.macroName,
      tags.standard(tags.name),
    ],
    color: 'var(--code-name)',
  },
  { tag: tags.deleted, color: 'var(--bad)' },
  { tag: tags.heading, color: 'var(--code-name)', fontWeight: '700' },
  { tag: tags.link, color: 'var(--code-name)', textDecoration: 'underline' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
]);

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '13.5px' },
  '&.cm-focused': { outline: 'none' },
  '&:has(.cm-content:focus-visible)': {
    outline: '2px solid var(--accent)',
    outlineOffset: '-2px',
  },
  '.cm-scroller': {
    fontFamily: 'var(--mono)',
    lineHeight: '1.62',
    overscrollBehavior: 'contain',
  },
  '.cm-content': { padding: '10px 0', outline: 'none' },
  '.cm-line': { padding: '0 16px 0 0' },
  '&.cm-editor .cm-lineWrapping .cm-line': { overflowWrap: 'anywhere' },
  '.cm-gutters': { border: '0', color: 'var(--muted)', backgroundColor: 'var(--raise)' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '42px', padding: '0 12px 0 8px' },
});

const largeText = EditorView.theme({ '&.cm-editor': { fontSize: '16px' } });
