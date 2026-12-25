// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  TYPE_DESCRIPTIONS,
  buildNameEntries,
  completionSiteAt,
  describePlaceholder,
  escapeArgument,
  pathCheckTargets,
  placeholderAt,
  splitPathPrefix,
  templateProblems,
  unescapeArgument,
} from '../src/prompts/completion';
import { PROMPT_MESSAGES } from '../src/prompts/messages';
import { PLACEHOLDER_TYPES, parseTemplate } from '../src/prompts/template';

describe('completionSiteAt', () => {
  it('finds the name after "${"', () => {
    expect(completionSiteAt('x ${Na', 7)).toEqual({
      kind: 'name',
      prefix: 'Na',
      replace: { start: 4, end: 6 },
    });
  });

  it('finds the type after "${name:"', () => {
    expect(completionSiteAt('${A:fi', 7)).toEqual({
      kind: 'type',
      name: 'A',
      prefix: 'fi',
      replace: { start: 4, end: 6 },
    });
  });

  it('finds the argument inside single quotes', () => {
    expect(completionSiteAt("${A:file:'./sr", 14)).toEqual({
      kind: 'argument',
      type: 'file',
      prefix: './sr',
      replace: { start: 10, end: 14 },
    });
  });

  it('returns none after an escaped "$${"', () => {
    expect(completionSiteAt('$${A', 5)).toEqual({ kind: 'none' });
  });

  it('returns none after a closed placeholder', () => {
    expect(completionSiteAt('${A} x', 6)).toEqual({ kind: 'none' });
  });

  it('finds a second placeholder after a closed one', () => {
    expect(completionSiteAt("${A:file:'x'} ${B", 18)).toMatchObject({ kind: 'name', prefix: 'B' });
  });

  it('returns none after a closed argument and for unknown types', () => {
    expect(completionSiteAt("${A:file:'x' ", 13)).toEqual({ kind: 'none' });
    expect(completionSiteAt("${A:nope:'x", 11)).toEqual({ kind: 'none' });
  });

  it('skips escaped quotes in the argument', () => {
    expect(completionSiteAt("${A:env:'it\\'s", 15)).toMatchObject({
      kind: 'argument',
      type: 'env',
    });
  });
});

describe('splitPathPrefix', () => {
  it('splits at the last slash', () => {
    expect(splitPathPrefix('./src/ut')).toEqual({ dir: './src/', base: 'ut' });
    expect(splitPathPrefix('abc')).toEqual({ dir: '', base: 'abc' });
  });
});

describe('TYPE_DESCRIPTIONS', () => {
  it('has a text for every type', () => {
    for (const type of PLACEHOLDER_TYPES) {
      expect(PROMPT_MESSAGES[TYPE_DESCRIPTIONS[type]]).not.toBe('');
    }
  });
});

describe('escapeArgument and unescapeArgument', () => {
  it('escape quotes and backslashes for a single-quoted argument', () => {
    expect(escapeArgument("it's a\\b")).toBe("it\\'s a\\\\b");
    expect(unescapeArgument(escapeArgument("it's a\\b"))).toBe("it's a\\b");
    expect(escapeArgument('plain.md')).toBe('plain.md');
  });
});

describe('buildNameEntries', () => {
  const entries = buildNameEntries(
    [
      { name: 'Title', type: 'text' },
      { name: 'Doc', type: 'file', argument: "it's" },
    ],
    ['HOME'],
  );

  it('offers constants, used names, snippets and environment variables', () => {
    expect(entries.filter((e) => e.kind === 'constant').map((e) => e.label)).toEqual([
      'WORKSPACE_NAME',
      'WORKSPACE_PATH',
    ]);
    expect(entries.find((e) => e.label === 'Title')?.insertText).toBe('Title');
    expect(entries.find((e) => e.label === 'Doc')?.insertText).toBe("Doc:file:'it\\'s'");
    expect(entries.filter((e) => e.kind === 'snippet')).toHaveLength(6);
    expect(entries.find((e) => e.label === 'New file field')?.insertText).toBe(
      "${1:Name}:file:'${2}'",
    );
    expect(entries.find((e) => e.kind === 'env')?.insertText).toBe('HOME:env');
  });

  it('gives message ids for the texts, so they can be translated', () => {
    const snippet = entries.find((e) => e.label === 'New file field');
    expect(snippet?.labelMessage).toEqual({ id: 'newField', args: ['file'] });
    expect(snippet?.detail).toEqual({ id: 'typeFile', args: [] });
    expect(entries.find((e) => e.label === 'Title')?.detail).toEqual({
      id: 'usedInFile',
      args: ['text'],
    });
  });
});

describe('parser helpers', () => {
  it('finds the placeholder at an offset and describes it', () => {
    const parsed = parseTemplate('a ${Name:env:' + "'x'" + '} b');
    const placeholder = placeholderAt(parsed, 5);
    expect(placeholder?.name).toBe('Name');
    expect(placeholderAt(parsed, 0)).toBeUndefined();
    expect(placeholder && describePlaceholder(placeholder).title).toBe('Name (env)');
    expect(placeholder && describePlaceholder(placeholder).description.id).toBe('typeEnv');
  });

  it('uses an exclusive end: the character after the placeholder is not in it', () => {
    const parsed = parseTemplate('${A}${B} x');
    // "${A}" is 0..4 (end exclusive), "${B}" is 4..8.
    expect(placeholderAt(parsed, 0)?.name).toBe('A');
    expect(placeholderAt(parsed, 3)?.name).toBe('A');
    expect(placeholderAt(parsed, 4)?.name).toBe('B');
    expect(placeholderAt(parsed, 8)).toBeUndefined();
  });

  it('reports parser errors and double names', () => {
    const problems = templateProblems(parseTemplate('${A} ${A:multiline} ${B'));
    expect(problems).toHaveLength(2);
  });

  it('selects the fixed paths to check', () => {
    const parsed = parseTemplate(
      "${A:file:'./a'} ${B:path:'./b'} ${C:file} ${D:env:'x'} ${E:script:''}",
    );
    expect(pathCheckTargets(parsed).map((t) => [t.placeholder.name, t.root])).toEqual([
      ['A', 'environment'],
      ['B', 'workspace'],
    ]);
  });
});
