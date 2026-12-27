// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { CompletionContext, completionStatus, startCompletion } from '@codemirror/autocomplete';
import { defaultKeymap } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';

import {
  completeScript,
  type ScriptEditorLanguage,
  scriptLanguage,
} from '../../src/webview/shared/scriptLanguage';

const NAMES = {
  steps: ['login', 'createCart'],
  values: ['user'],
  secrets: ['password', 'API_KEY'],
};

function complete(language: 'typescript' | 'python', text: string) {
  const state = EditorState.create({ doc: text });
  return completeScript(language, () => NAMES)(new CompletionContext(state, text.length, false));
}
const labels = (language: 'typescript' | 'python', text: string): string[] | undefined =>
  complete(language, text)?.options.map(({ label }) => label);

/** The text after the user chose this option. */
function choose(language: 'typescript' | 'python', text: string, label: string): string {
  const result = complete(language, text);
  const option = result?.options.find((item) => item.label === label);
  const view = new EditorView({ state: EditorState.create({ doc: text }) });
  if (!result || !option) {
    throw new Error('No option ' + label);
  }
  if (typeof option.apply === 'function') {
    option.apply(view, option, result.from, text.length);
  } else {
    view.dispatch({
      changes: { from: result.from, to: text.length, insert: option.apply ?? option.label },
    });
  }
  return view.state.doc.toString();
}

describe('completion', () => {
  it.each(['typescript', 'python'] as const)('offers the members of ctx in %s', (language) => {
    expect(labels(language, '  x = ctx.')).toEqual([
      'steps',
      'values',
      'request',
      'secret',
      'debug',
      'fail',
      'sleep',
      'uuid',
      'base64',
      'url',
      'hash',
      'hmac',
    ]);
    expect(complete(language, 'ctx.re')?.from).toBe(4);
  });

  it('offers the ids of the earlier steps after "ctx.steps."', () => {
    expect(labels('typescript', 'const a = ctx.steps.')).toEqual(['login', 'createCart']);
    expect(labels('python', 'a = ctx.steps.')).toEqual(['login', 'createCart']);
    expect(choose('typescript', 'ctx.steps.cr', 'createCart')).toBe('ctx.steps.createCart');
    // The results are dicts in Python.
    expect(choose('python', 'ctx.steps.cr', 'createCart')).toBe('ctx.steps["createCart"]');
  });

  it('offers names inside of brackets and quotes', () => {
    expect(labels('python', 'ctx.steps["')).toEqual(['login', 'createCart']);
    expect(labels('typescript', "ctx.values['")).toEqual(['user']);
    expect(labels('python', 'ctx.values.')).toEqual(['user']);
    expect(labels('typescript', "'Bearer ' + ctx.secret('")).toEqual(['password', 'API_KEY']);
    expect(labels('python', 'ctx.secret("API')).toEqual(['password', 'API_KEY']);
  });

  it('writes a value that is no name of JavaScript in brackets', () => {
    const state = EditorState.create({ doc: 'ctx.values.' });
    const source = completeScript('typescript', () => ({ ...NAMES, values: ['user name'] }));
    const result = source(new CompletionContext(state, 11, false));
    const view = new EditorView({ state });
    const [option] = result?.options ?? [];
    if (option && typeof option.apply === 'function') {
      option.apply(view, option, 11, 11);
    }
    expect(view.state.doc.toString()).toBe('ctx.values["user name"]');
  });

  it('has the helpers, and nothing for other objects', () => {
    expect(labels('typescript', 'ctx.base64.')).toEqual(['encode', 'decode']);
    expect(labels('python', 'ctx.url.')).toEqual(['encode', 'decode']);
    expect(complete('typescript', 'list.')).toBeNull();
    expect(complete('typescript', 'myctx.')).toBeNull();
    expect(complete('python', 'ctx')).toBeNull();
  });
});

it.each(['Enter', 'Tab'])('takes the completion with %s, and not a new line', async (key) => {
  const doc = 'ctx.steps.log';
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      // The code editor has its own keys first.
      extensions: [keymap.of(defaultKeymap), scriptLanguage('typescript', () => NAMES)],
    }),
  });
  startCompletion(view);
  await vi.waitFor(() => {
    expect(completionStatus(view.state)).toBe('active');
  });
  // CodeMirror ignores a key right after the list opens.
  await new Promise((resolve) => setTimeout(resolve, 100));
  runScopeHandlers(view, new KeyboardEvent('keydown', { key }), 'editor');
  expect(view.state.doc.toString()).toBe('ctx.steps.login');
  view.destroy();
});

it.each<[ScriptEditorLanguage, string]>([
  ['typescript', 'const a: number = 1;'],
  ['python', 'def execute(ctx): return 1'],
  ['json', '{ "a": 1 }'],
])('has colors for %s', (language, text) => {
  const parent = document.createElement('div');
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc: text, extensions: scriptLanguage(language) }),
  });
  expect(parent.querySelectorAll('.cm-line span').length).toBeGreaterThan(0);
  view.destroy();
});
