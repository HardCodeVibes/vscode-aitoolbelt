// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** A code editor (CodeMirror) with the colors of VS Code. */

import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands';
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  openSearchPanel,
  search,
} from '@codemirror/search';
import {
  Annotation,
  EditorState,
  type Extension,
  Prec,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  lineNumbers,
  WidgetType,
} from '@codemirror/view';
import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';

import { t } from '../strings';
import {
  httpColors,
  httpLanguage,
  type HttpLanguage,
  sentAsBase64Lines,
  sentAsMultipartLines,
} from './httpLanguage';
import { type ScriptEditorLanguage, scriptLanguage, type ScriptNames } from './scriptLanguage';

export interface CodeEditorHandle {
  /** One step for undo. It does not call "onChange". */
  replaceAll(text: string): void;
  focus(): void;
  goToLine(line: number): void;
}

export interface EditorProblem {
  /** The first one is 1. */
  line: number;
  message: string;
}

interface CodeEditorProps {
  /** The start text; later changes come through the handle. */
  text: string;
  language: HttpLanguage | ScriptEditorLanguage;
  readOnly?: boolean;
  /** For screen readers. */
  label: string;
  problems?: readonly EditorProblem[];
  /** For the completion of a script. */
  names?: ScriptNames;
  /** Only for changes of the user. */
  onChange?: (text: string) => void;
  /** Ctrl+Enter or Cmd+Enter. */
  onSubmit?: () => void;
  /** Ctrl+K, on a Mac Cmd+K: there, Ctrl+K deletes the rest of the line. */
  onOpenList?: () => void;
  ref?: Ref<CodeEditorHandle>;
}

const NO_PROBLEMS: readonly EditorProblem[] = [];
const NO_NAMES: ScriptNames = { steps: [], values: [], secrets: [] };

export function CodeEditor(props: CodeEditorProps) {
  const { problems = NO_PROBLEMS, names = NO_NAMES, onChange, onSubmit, onOpenList, ref } = props;
  const parent = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(undefined);
  const start = useRef(props);
  const handlers = useRef({ names, onChange, onSubmit, onOpenList });

  useLayoutEffect(() => {
    handlers.current = { names, onChange, onSubmit, onOpenList };
  }, [names, onChange, onSubmit, onOpenList]);

  // Before the effects of the parent: they can use the handle.
  useLayoutEffect(() => {
    const { text, language, readOnly = false, label } = start.current;
    if (!parent.current) {
      return undefined;
    }
    const handle = (name: 'onSubmit' | 'onOpenList') => (): boolean => {
      const handler = handlers.current[name];
      handler?.();
      return handler !== undefined;
    };
    const view = new EditorView({
      parent: parent.current,
      state: EditorState.create({
        doc: text,
        extensions: [
          EditorView.cspNonce.of(document.getElementById('root')?.dataset['nonce'] ?? ''),
          Prec.highest(
            keymap.of([
              { key: 'Mod-Enter', run: handle('onSubmit') },
              { key: 'Ctrl-Enter', run: handle('onSubmit') },
              { key: 'Ctrl-k', mac: 'Cmd-k', run: handle('onOpenList') },
            ]),
          ),
          readOnly ? EditorState.readOnly.of(true) : editing(),
          keymap.of([...SEARCH_KEYS, ...defaultKeymap]),
          lineNumbers(),
          search({ top: true }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': label }),
          EditorState.phrases.of(phrases()),
          EditorView.updateListener.of((update) => {
            if (
              update.docChanged &&
              !update.transactions.some((transaction) => transaction.annotation(replaced))
            ) {
              handlers.current.onChange?.(update.state.doc.toString());
            }
          }),
          language === 'http-request' || language === 'http-response'
            ? [httpLanguage(language), httpColors]
            : scriptLanguage(language, () => handlers.current.names),
          language === 'http-request' ? sendingHints : [],
          problemMarks,
          theme,
        ],
      }),
    });
    editor.current = view;
    return () => {
      editor.current = undefined;
      view.destroy();
    };
  }, []);

  useEffect(() => {
    editor.current?.dispatch({ effects: setProblems.of(problems) });
  }, [problems]);

  useImperativeHandle(
    ref,
    () => ({
      replaceAll: (text) => {
        const view = editor.current;
        const next = view?.state.toText(text);
        if (view && next && !next.eq(view.state.doc)) {
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: next },
            selection: { anchor: 0 },
            annotations: [replaced.of(true), isolateHistory.of('full')],
            scrollIntoView: true,
          });
        }
      },
      focus: () => {
        editor.current?.focus();
      },
      goToLine: (line) => {
        const view = editor.current;
        if (view) {
          const { from } = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
          view.dispatch({ selection: { anchor: from }, scrollIntoView: true });
          view.focus();
        }
      },
    }),
    [],
  );

  return <div className="code-editor" ref={parent} />;
}

/** The text comes from the extension, not from the user. */
const replaced = Annotation.define<boolean>();

const editing = (): Extension => [history(), keymap.of(historyKeymap)];

/** Not all keys of the package: VS Code needs some of them, for example Ctrl+Shift+G. */
const SEARCH_KEYS = [
  { key: 'Mod-f', run: openSearchPanel, scope: 'editor search-panel' },
  { key: 'F3', run: findNext, shift: findPrevious, scope: 'editor search-panel' },
  { key: 'Mod-g', run: findNext, scope: 'editor search-panel' },
  { key: 'Escape', run: closeSearchPanel, scope: 'editor search-panel' },
];

const phrases = (): Record<string, string> => ({
  Find: t('Find'),
  Replace: t('Replace'),
  next: t('Next'),
  previous: t('Previous'),
  all: t('All'),
  'match case': t('Match Case'),
  regexp: t('Regular Expression'),
  'by word': t('Whole Word'),
  replace: t('Replace'),
  'replace all': t('Replace All'),
  close: t('Close'),
});

// ---------- marks ----------

const setProblems = StateEffect.define<readonly EditorProblem[]>();

const problemMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (marks, transaction) => {
    let next = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setProblems)) {
        next = markLines(transaction.state, effect.value);
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function markLines(state: EditorState, problems: readonly EditorProblem[]): DecorationSet {
  const byLine = new Map<number, string>();
  for (const { line, message } of problems) {
    if (line >= 1 && line <= state.doc.lines) {
      const other = byLine.get(line);
      byLine.set(line, other === undefined ? message : other + '\n' + message);
    }
  }
  return Decoration.set(
    [...byLine].map(([line, title]) =>
      Decoration.line({ class: 'cm-problem', attributes: { title } }).range(
        state.doc.line(line).from,
      ),
    ),
    true,
  );
}

/** How the client changes what a header line says, before it sends it. */
class SendingHint extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }

  override eq(other: SendingHint): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const hint = document.createElement('span');
    hint.className = 'cm-hint';
    hint.textContent = this.text;
    return hint;
  }
}

const sendingHints = StateField.define<DecorationSet>({
  create: hintsOf,
  update: (hints, transaction) => (transaction.docChanged ? hintsOf(transaction.state) : hints),
  provide: (field) => EditorView.decorations.from(field),
});

function hintsOf({ doc }: EditorState): DecorationSet {
  const marks = (numbers: number[], text: string) => {
    const hint = Decoration.widget({ widget: new SendingHint(text), side: 1 });
    return numbers.map((number) => hint.range(doc.line(number).to));
  };
  return Decoration.set(
    [
      ...marks(sentAsBase64Lines(doc.iterLines()), t('Sent as Base64')),
      ...marks(sentAsMultipartLines(doc.iterLines()), t('Sent as multipart')),
    ],
    true,
  );
}

// ---------- look ----------

const INPUT_BORDER =
  '1px solid var(--vscode-contrastBorder, var(--vscode-input-border, transparent))';

const theme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--vscode-editor-foreground)',
    backgroundColor: 'var(--vscode-editor-background)',
    fontSize: 'var(--vscode-editor-font-size)',
  },
  '&.cm-focused': {
    outline: '1px solid var(--vscode-focusBorder)',
    outlineOffset: '-1px',
  },
  '.cm-scroller': {
    fontFamily: 'var(--vscode-editor-font-family)',
    lineHeight: '1.46',
  },
  '.cm-content': { padding: '8px 0', caretColor: 'var(--vscode-editorCursor-foreground)' },
  '.cm-line': { padding: '0 14px 0 8px', overflowWrap: 'anywhere' },
  '.cm-content ::selection, .cm-content::selection': {
    color: 'var(--vscode-editor-selectionForeground)',
    backgroundColor: 'var(--vscode-editor-selectionBackground)',
  },
  '.cm-gutters': {
    border: '0',
    color: 'var(--vscode-editorLineNumber-foreground)',
    backgroundColor: 'transparent',
  },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '36px', padding: '0 8px 0 4px' },
  '.cm-placeholder-name': {
    borderRadius: '3px',
    color:
      'var(--vscode-gitDecoration-modifiedResourceForeground, var(--vscode-editor-foreground))',
    backgroundColor:
      'color-mix(in srgb, var(--vscode-gitDecoration-modifiedResourceForeground, transparent) 16%, transparent)',
  },
  '.cm-problem': {
    textDecoration: 'underline wavy var(--vscode-editorError-foreground)',
    textUnderlineOffset: '3px',
    textDecorationSkipInk: 'none',
  },
  '.cm-hint': {
    display: 'inline-block',
    marginLeft: '14px',
    color: 'var(--vscode-descriptionForeground)',
    fontFamily: 'var(--vscode-font-family)',
    fontSize: '0.9em',
    userSelect: 'none',
  },
  '.cm-panels': {
    border: '0',
    color: 'var(--vscode-editorWidget-foreground, var(--vscode-foreground))',
    backgroundColor: 'var(--vscode-editorWidget-background)',
  },
  '.cm-panels-top': {
    borderBottom: '1px solid var(--vscode-contrastBorder, var(--vscode-editorWidget-border))',
  },
  '.cm-panel.cm-search': {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px 6px',
    alignItems: 'center',
    padding: '6px 30px 6px 10px',
    fontFamily: 'var(--vscode-font-family)',
    fontSize: 'var(--vscode-font-size)',
  },
  '.cm-panel.cm-search br': { flexBasis: '100%', height: '0' },
  '.cm-panel.cm-search label': {
    display: 'inline-flex',
    gap: '4px',
    alignItems: 'center',
    fontSize: '1em',
  },
  '.cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label': {
    margin: '0',
  },
  '.cm-textfield': {
    padding: '2px 6px',
    border: INPUT_BORDER,
    borderRadius: '2px',
    color: 'var(--vscode-input-foreground)',
    backgroundColor: 'var(--vscode-input-background)',
    fontSize: '1em',
  },
  '.cm-button': {
    padding: '2px 8px',
    border: '1px solid var(--vscode-button-border, transparent)',
    borderRadius: '2px',
    color: 'var(--vscode-button-secondaryForeground)',
    background: 'var(--vscode-button-secondaryBackground)',
    fontSize: '1em',
  },
  '.cm-panel.cm-search [name=close]': {
    top: '6px',
    right: '6px',
    width: '20px',
    height: '20px',
    color: 'inherit',
    cursor: 'pointer',
  },
  '.cm-panels :is(input, button):focus-visible': {
    outline: '1px solid var(--vscode-focusBorder)',
    outlineOffset: '-1px',
  },
  '.cm-searchMatch': { backgroundColor: 'var(--vscode-editor-findMatchHighlightBackground)' },
  '.cm-searchMatch-selected': {
    outline: '1px solid var(--vscode-contrastActiveBorder, transparent)',
    backgroundColor: 'var(--vscode-editor-findMatchBackground)',
  },
});
