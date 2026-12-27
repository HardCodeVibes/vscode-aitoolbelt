// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** TypeScript, Python and JSON in the code editor, and the completion of "ctx" in scripts. */

import {
  acceptCompletion,
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { indentWithTab } from '@codemirror/commands';
import { typescriptLanguage } from '@codemirror/lang-javascript';
import { jsonLanguage } from '@codemirror/lang-json';
import { pythonLanguage } from '@codemirror/lang-python';
import {
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';

export type ScriptEditorLanguage = 'typescript' | 'python' | 'json';
type CodeLanguage = Exclude<ScriptEditorLanguage, 'json'>;

/** What a script can name. */
export interface ScriptNames {
  /** The ids of the earlier steps. */
  steps: readonly string[];
  /** The fields without secrets. */
  values: readonly string[];
  /** The secret and env fields. */
  secrets: readonly string[];
}

const LANGUAGES = {
  typescript: typescriptLanguage,
  python: pythonLanguage,
  json: jsonLanguage,
};

const color = (name: string): string => `var(--vscode-${name}, var(--vscode-editor-foreground))`;

/** The same colors as in the text of a request, see "httpColors". */
const scriptColors = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.keyword, tags.modifier], color: color('debugTokenExpression-boolean') },
    { tag: [tags.propertyName, tags.typeName], color: color('symbolIcon-variableForeground') },
    { tag: [tags.string, tags.regexp], color: color('debugTokenExpression-string') },
    { tag: [tags.number, tags.bool, tags.null], color: color('debugTokenExpression-number') },
    { tag: tags.comment, color: color('descriptionForeground') },
  ]),
);

const popupTheme = EditorView.theme({
  '.cm-tooltip.cm-tooltip-autocomplete': {
    border: '1px solid var(--vscode-contrastBorder, var(--vscode-editorSuggestWidget-border))',
    color: 'var(--vscode-editorSuggestWidget-foreground, var(--vscode-foreground))',
    backgroundColor: 'var(--vscode-editorSuggestWidget-background)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--vscode-editor-font-family)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '2px 8px' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    color:
      'var(--vscode-editorSuggestWidget-selectedForeground, var(--vscode-list-activeSelectionForeground))',
    backgroundColor:
      'var(--vscode-editorSuggestWidget-selectedBackground, var(--vscode-list-activeSelectionBackground))',
    outline: '1px solid var(--vscode-contrastActiveBorder, transparent)',
    outlineOffset: '-1px',
  },
  '.cm-completionMatchedText': {
    color: 'var(--vscode-editorSuggestWidget-highlightForeground, inherit)',
    textDecoration: 'none',
    fontWeight: '600',
  },
  '.cm-completionDetail': { color: 'inherit', fontStyle: 'normal', opacity: '0.8' },
  '.cm-tooltip.cm-completionInfo': {
    maxWidth: '300px',
    padding: '4px 8px',
    border: '1px solid var(--vscode-contrastBorder, var(--vscode-editorSuggestWidget-border))',
    color: 'var(--vscode-editorSuggestWidget-foreground, var(--vscode-foreground))',
    backgroundColor: 'var(--vscode-editorSuggestWidget-background)',
    fontFamily: 'var(--vscode-font-family)',
  },
});

/** "names" are asked for each time: they change while the editor is open. */
export function scriptLanguage(
  language: ScriptEditorLanguage,
  names: () => ScriptNames = () => ({ steps: [], values: [], secrets: [] }),
): Extension {
  const code = [LANGUAGES[language], scriptColors];
  return language === 'json'
    ? code
    : [
        ...code,
        popupTheme,
        // A "}" goes back to its place.
        indentOnInput(),
        indentUnit.of(language === 'python' ? '    ' : '  '),
        autocompletion({
          override: [completeScript(language, names)],
          icons: false,
        }),
        // Escape and then Tab leaves the editor. This is a part of CodeMirror.
        keymap.of([{ key: 'Tab', run: acceptCompletion }, indentWithTab]),
      ];
}

type Member = [name: string, type: string, typescript: string, python: string, info: string];

// Code: it is the same in all languages of the UI. The texts are in the documentation, too.
const MEMBERS: readonly Member[] = [
  ['steps', 'property', '', '', 'Results of earlier steps by ID'],
  ['values', 'property', '', '', 'Values of the fields, without secrets'],
  [
    'request',
    'method',
    '(method, address, { headers, body })',
    '(method, address, headers=None, body=None)',
    'Sends a request',
  ],
  ['secret', 'method', '(name)', '(name)', 'Stands for a secret in headers and body'],
  ['debug', 'method', '(name, value)', '(name, value)', 'Saves debug data'],
  ['fail', 'method', '(text)', '(text)', 'Ends the step as failed'],
  ['sleep', 'method', '(ms)', '(ms)', 'Waits'],
  ['uuid', 'method', '()', '()', 'Makes a random UUID'],
  ['base64', 'property', '', '', 'encode(text), decode(text)'],
  ['url', 'property', '', '', 'encode(text), decode(text)'],
  ['hash', 'method', '(algorithm, text)', '(algorithm, text)', '"sha256", "sha1", "sha512", "md5"'],
  [
    'hmac',
    'method',
    '(algorithm, { secret: name }, text)',
    '(algorithm, {"secret": name}, text)',
    'Signs a text with a secret',
  ],
];

const HELPERS: Completion[] = ['encode', 'decode'].map((label) => ({
  label,
  type: 'method',
  detail: '(text)',
}));

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** The members of "ctx", the ids of the steps, and the names of the fields. */
export function completeScript(
  language: CodeLanguage,
  names: () => ScriptNames,
): (context: CompletionContext) => CompletionResult | null {
  const members = MEMBERS.map(([label, type, typescript, python, info]) => ({
    label,
    type,
    detail: language === 'python' ? python : typescript,
    info,
  }));

  /** After a dot. The values are dicts in Python, so there the dot becomes brackets. */
  const afterDot = (label: string): Completion =>
    language === 'typescript' && IDENTIFIER.test(label)
      ? { label, type: 'property' }
      : {
          label,
          type: 'property',
          apply: (view, _completion, from, to) => {
            const insert = '[' + JSON.stringify(label) + ']';
            view.dispatch({
              changes: { from: from - 1, to, insert },
              selection: { anchor: from - 1 + insert.length },
              userEvent: 'input.complete',
            });
          },
        };

  return (context) => {
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);
    const quoted = /(?<![\w$.])ctx\.(?:(steps|values)\s*\[|(secret)\s*\()\s*["']([^"']*)$/.exec(
      before,
    );
    if (quoted) {
      const [, list, , typed = ''] = quoted;
      const { steps, values, secrets } = names();
      const labels = list === 'steps' ? steps : list === 'values' ? values : secrets;
      return {
        from: context.pos - typed.length,
        options: labels.map((label) => ({ label, type: 'property' })),
        validFor: /^[^"']*$/,
      };
    }
    const dotted = /(?<![\w$.])ctx\.(?:(steps|values|base64|url)\.)?([\w$]*)$/.exec(before);
    if (!dotted) {
      return null;
    }
    const [, object, typed = ''] = dotted;
    const { steps, values } = names();
    const options =
      object === undefined
        ? members
        : object === 'steps'
          ? steps.map(afterDot)
          : object === 'values'
            ? values.map(afterDot)
            : HELPERS;
    return { from: context.pos - typed.length, options, validFor: /^[\w$]*$/ };
  };
}
