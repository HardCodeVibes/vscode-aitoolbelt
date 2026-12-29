// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { EMPTY_MARK_END, EMPTY_MARK_START } from '../src/prompts/protocol';
import {
  API_PLACEHOLDER_TYPES,
  collectFields,
  PLACEHOLDER_TYPES,
  parseTemplate,
  renderMarkedTemplate,
  renderTemplate,
} from '../src/prompts/template';

describe('parseTemplate', () => {
  it('parses all types', () => {
    const text = "${A} ${B:multiline} ${C:file:'./x.txt'} ${D:env:'def'} ${WORKSPACE_PATH}";
    const parsed = parseTemplate(text);
    expect(parsed.errors).toEqual([]);
    expect(parsed.placeholders.map((p) => p.type)).toEqual([
      'text',
      'multiline',
      'file',
      'env',
      'const',
    ]);
    expect(parsed.placeholders[2]?.argument).toBe('./x.txt');
    expect(parsed.placeholders[3]?.argument).toBe('def');
    expect(parsed.placeholders[0]?.explicitType).toBe(false);
    expect(parsed.placeholders[1]?.explicitType).toBe(true);
  });

  it('trims names', () => {
    const text = '${  My Field  :text}';
    const p = parseTemplate(text).placeholders[0];
    expect(p?.name).toBe('My Field');
    expect(p && text.slice(p.nameRange.start, p.nameRange.end)).toBe('My Field');
  });

  it('treats $${ as an escape', () => {
    const parsed = parseTemplate('$${A} ${B}');
    expect(parsed.placeholders).toHaveLength(1);
    expect(renderTemplate(parsed, { B: 'x' })).toBe('${A} x');
  });

  it('reads argument escapes', () => {
    const parsed = parseTemplate("${F:file:'it\\'s\\\\x'}");
    expect(parsed.errors).toEqual([]);
    expect(parsed.placeholders[0]?.argument).toBe("it's\\x");
  });

  it.each([
    ['unknown type', '${A:foo}'],
    ['unknown constant', '${X:const}'],
    ['argument for text', "${A:text:'x'}"],
    ['unclosed', '${A\nmore'],
    ['empty name', '${:text}'],
    ['unterminated quote', "${A:file:'x}"],
    ['constant with a type', '${WORKSPACE_NAME:text}'],
    ['constant with the env type', "${WORKSPACE_PATH:env:'x'}"],
  ])('reports an error: %s', (_label, text) => {
    const parsed = parseTemplate(text);
    expect(parsed.errors).toHaveLength(1);
    const range = parsed.errors[0]?.range;
    expect(range).toBeDefined();
    expect(parsed.placeholders).toEqual([]);
    expect(renderTemplate(parsed, {})).toBe(text);
  });

  it('says how to write a constant that has a type', () => {
    const error = parseTemplate('${WORKSPACE_NAME:text}').errors[0];
    expect(error?.message).toBe(
      'WORKSPACE_NAME is a constant. Use ${WORKSPACE_NAME} without a type.',
    );
    expect(error?.id).toBe('constantWithType');
    expect(error?.args).toEqual(['WORKSPACE_NAME', '${WORKSPACE_NAME}']);
    expect(parseTemplate('${WORKSPACE_NAME:const} ${WORKSPACE_NAME}').errors).toEqual([]);
  });

  it('gives each error a message id and its arguments', () => {
    const error = parseTemplate('${A:foo}').errors[0];
    expect(error?.id).toBe('unknownType');
    expect(error?.args[0]).toBe('foo');
    expect(error?.message).toBe(
      'Unknown type "foo". Use: text, multiline, file, path, script, env, const.',
    );
    const twice = collectFields(parseTemplate('${A} ${A:multiline}')).errors[0];
    expect(twice).toMatchObject({ id: 'nameUsedTwice', args: ['A'] });
  });

  it('parses ${t:secret} and ${T:dotenv} only with the API types', () => {
    for (const type of ['secret', 'dotenv']) {
      const text = '${t:' + type + '}';
      expect(parseTemplate(text).errors).toMatchObject([
        {
          id: 'onlyInApi',
          args: [type],
          message: `The type "${type}" works only in API requests.`,
          range: { start: 0, end: text.length },
        },
      ]);
      const parsed = parseTemplate(text, API_PLACEHOLDER_TYPES);
      expect(parsed.errors).toEqual([]);
      expect(parsed.placeholders).toMatchObject([{ name: 't', type }]);
      const withArgument = '${t:' + type + ":'x'}";
      expect(parseTemplate(withArgument, API_PLACEHOLDER_TYPES).errors[0]?.id).toBe('noArgument');
    }
    expect(PLACEHOLDER_TYPES).not.toContain('secret');
    expect(PLACEHOLDER_TYPES).not.toContain('dotenv');
    expect(parseTemplate('${t:foo}', API_PLACEHOLDER_TYPES).errors[0]?.args[1]).toBe(
      'text, multiline, file, path, script, env, const, secret, dotenv, upload',
    );
  });

  it('parses upload in API requests, with a path', () => {
    const { placeholders, errors } = parseTemplate(
      "${a:upload} ${b:upload:'./x.png'}",
      API_PLACEHOLDER_TYPES,
    );
    expect(errors).toEqual([]);
    expect(placeholders.map(({ type, argument }) => [type, argument])).toEqual([
      ['upload', undefined],
      ['upload', './x.png'],
    ]);
  });

  it('refuses upload in prompt files', () => {
    expect(parseTemplate('${a:upload}').errors[0]).toMatchObject({
      id: 'onlyInApi',
      args: ['upload'],
    });
    expect(PLACEHOLDER_TYPES).not.toContain('upload');
  });

  it('takes only names of variables for dotenv', () => {
    const errorOf = (name: string) =>
      parseTemplate('a ${' + name + ':dotenv}', API_PLACEHOLDER_TYPES).errors[0];
    for (const name of ['API_TOKEN', 'a.b-c', '1x']) {
      expect(errorOf(name)).toBeUndefined();
    }
    for (const name of ['a b', 'größe', 'a/b', '$x']) {
      expect(errorOf(name)).toMatchObject({ id: 'badVariableName', args: [name] });
    }
    expect(errorOf('a b')?.range).toEqual({ start: 2, end: 15 });
  });

  it('merges the same name into one field', () => {
    const parsed = parseTemplate('${A} ${A}');
    const { fields, errors } = collectFields(parsed);
    expect(fields).toEqual([{ name: 'A', type: 'text' }]);
    expect(errors).toEqual([]);
    expect(renderTemplate(parsed, { A: 'v' })).toBe('v v');
  });

  it('reports the same name with another type', () => {
    const text = '${A} ${A:multiline}';
    const parsed = parseTemplate(text);
    const { fields, errors } = collectFields(parsed);
    expect(fields).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.range).toEqual(parsed.placeholders[1]?.range);
  });

  it('skips constants and keeps the order of first use', () => {
    const parsed = parseTemplate("${B} ${WORKSPACE_NAME} ${A:env:'d'} ${B}");
    expect(collectFields(parsed).fields).toEqual([
      { name: 'B', type: 'text' },
      { name: 'A', type: 'env', argument: 'd' },
    ]);
  });

  it('uses the right offsets with CRLF', () => {
    const parsed = parseTemplate('line1\r\n${A}\r\n');
    expect(parsed.placeholders[0]?.range.start).toBe(7);
    expect(renderTemplate(parsed, { A: 'x' })).toBe('line1\r\nx\r\n');
  });

  it('gives exact ranges', () => {
    const text = "ab ${N:path:'./s'}";
    const p = parseTemplate(text).placeholders[0];
    expect(p).toBeDefined();
    if (!p) {
      return;
    }
    const slice = (r?: { start: number; end: number }): string | undefined =>
      r && text.slice(r.start, r.end);
    expect(slice(p.range)).toBe("${N:path:'./s'}");
    expect(slice(p.nameRange)).toBe('N');
    expect(slice(p.typeRange)).toBe('path');
    expect(slice(p.argumentRange)).toBe('./s');
  });

  it('marks empty values for the preview and keeps the text unchanged', () => {
    const parsed = parseTemplate('a ${A} b ${B} c ${A} ${WORKSPACE_PATH}');
    const result = renderMarkedTemplate(parsed, { A: '', B: 'x', WORKSPACE_PATH: '/workspace' });
    const mark = (index: number): string => EMPTY_MARK_START + String(index) + EMPTY_MARK_END;
    expect(result.text).toBe('a  b x c  /workspace');
    expect(result.text).toBe(
      renderTemplate(parsed, { A: '', B: 'x', WORKSPACE_PATH: '/workspace' }),
    );
    expect(result.marked).toBe(`a ${mark(0)} b x c ${mark(0)} /workspace`);
    expect(result.empty).toEqual(['A']);
  });

  it('removes marker characters that are already in the text or a value', () => {
    const parsed = parseTemplate('x' + EMPTY_MARK_START + '9' + EMPTY_MARK_END + ' ${A}');
    const result = renderMarkedTemplate(parsed, { A: EMPTY_MARK_START + 'v' });
    expect(result.marked).toBe('x9 v');
    expect(result.empty).toEqual([]);
  });

  it('renders missing values as empty text', () => {
    expect(renderTemplate(parseTemplate('a${constructor}b'), {})).toBe('ab');
  });
});
