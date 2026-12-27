// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { CallWindow } from '../src/bridge/callWindow';
import {
  CLIPBOARD_LIMIT_TEXT,
  GET_LANGUAGES_TOOL,
  LANGUAGES_LIMIT_TEXT,
  OPEN_EDITOR_TOOL,
  SUBMIT_TO_CLIPBOARD_TOOL,
  TABS_LIMIT_TEXT,
  parseClipboardArgs,
  parseLanguagesArgs,
  parseOpenEditorArgs,
  previewOf,
  textStats,
  unknownLanguageText,
} from '../src/bridge/textTools';

describe('definitions of the text tools', () => {
  it('has names, examples and required parameters', () => {
    const tools = [SUBMIT_TO_CLIPBOARD_TOOL, GET_LANGUAGES_TOOL, OPEN_EDITOR_TOOL];
    expect(tools.map((tool) => [tool.name, tool.inputSchema.required])).toEqual([
      ['vscode_submit_to_clipboard', ['data']],
      ['vscode_get_supported_languages', []],
      ['vscode_open_editor', []],
    ]);
    for (const tool of tools) {
      expect(tool.description).toContain('Example');
      expect(tool.description).toContain('->');
      for (const [name, property] of Object.entries(tool.inputSchema.properties)) {
        if (!tool.inputSchema.required.includes(name)) {
          expect(property.description).toContain('Optional');
          expect(property.description).toContain('Default');
        }
      }
    }
  });

  it('says when the agent must stop', () => {
    expect(SUBMIT_TO_CLIPBOARD_TOOL.description).toContain(
      'Do not call this tool again for the same text',
    );
  });
});

describe('arguments of the text tools', () => {
  it('keeps the text for the clipboard exactly', () => {
    const data = '  a\r\n\tb\n';
    expect(parseClipboardArgs({ data })).toEqual({ ok: true, value: { data } });
  });

  it.each([undefined, null, {}, { data: 1 }, { data: '' }, { data: ' \n' }, { data: 'a', x: 1 }])(
    'refuses %j for the clipboard',
    (args) => {
      expect(parseClipboardArgs(args).ok).toBe(false);
    },
  );

  it('has defaults for the editor', () => {
    expect(parseOpenEditorArgs({})).toEqual({
      ok: true,
      value: { content: '', language: 'plaintext' },
    });
    const value = { content: 'x', language: 'sql' };
    expect(parseOpenEditorArgs(value)).toEqual({ ok: true, value });
  });

  it.each([undefined, { content: 1 }, { language: 1 }, { language: '' }, { path: '/workspace/a' }])(
    'refuses %j for the editor',
    (args) => {
      expect(parseOpenEditorArgs(args).ok).toBe(false);
    },
  );

  it('takes no arguments for the languages', () => {
    expect(parseLanguagesArgs({}).ok).toBe(true);
    expect(parseLanguagesArgs({ filter: 'a' }).ok).toBe(false);
  });

  it('shortens a long unknown language', () => {
    expect(unknownLanguageText('Python')).toContain('"Python"');
    expect(unknownLanguageText('x'.repeat(51))).not.toContain('x'.repeat(51));
  });
});

describe('texts of the popup', () => {
  it('counts lines and characters', () => {
    expect(textStats('a')).toEqual({ lines: 1, characters: 1 });
    // One line break at the end adds no line.
    expect(textStats('a\r\nb\n')).toEqual({ lines: 2, characters: 5 });
    expect(textStats('😀')).toEqual({ lines: 1, characters: 1 });
  });

  it('makes one short line', () => {
    expect(previewOf('  git add .\n\tgit status ')).toBe('git add . git status');
    expect(previewOf('x'.repeat(100))).toBe('x'.repeat(100));
    expect(previewOf('x'.repeat(101))).toBe('x'.repeat(100) + '…');
    expect(previewOf('😀'.repeat(101))).toBe('😀'.repeat(100) + '…');
  });

  it('shows no links and no hidden characters', () => {
    expect(previewOf('[a](command:x)')).toBe('[a] (command:x)');
    expect(previewOf('a\u{202e}b')).toBe('a[U+202E]b');
  });
});

describe('limits of the text tools', () => {
  it('stops in time, per environment', () => {
    const calls = new CallWindow(2, 1000);
    expect([0, 500, 999].map((now) => calls.take('a', now))).toEqual([true, true, false]);
    expect(calls.take('b', 999)).toBe(true);
    expect(calls.take('a', 1000)).toBe(true);
    expect(calls.take('a', 1001)).toBe(false);
  });

  it.each([CLIPBOARD_LIMIT_TEXT, TABS_LIMIT_TEXT, LANGUAGES_LIMIT_TEXT])(
    'tells the agent to stop: %s',
    (text) => {
      expect(text).toContain('Do not call this tool again');
    },
  );
});
