// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Parser and renderer of .ai-prompt templates. Pure: no vscode, no node.
// One left-to-right scanner (no regex over the whole text), so all offsets stay exact.

import { englishMessage, type PromptMessageId } from './messages';
import { EMPTY_MARK_END, EMPTY_MARK_START } from './protocol';

export type PlaceholderType =
  | 'text'
  | 'multiline'
  | 'file'
  | 'path'
  | 'script'
  | 'env'
  | 'const'
  | 'secret'
  | 'dotenv'
  | 'upload';

/** The types of .ai-prompt files. */
export const PLACEHOLDER_TYPES: readonly PlaceholderType[] = [
  'text',
  'multiline',
  'file',
  'path',
  'script',
  'env',
  'const',
];

/** The types of API requests. */
export const API_PLACEHOLDER_TYPES: readonly PlaceholderType[] = [
  ...PLACEHOLDER_TYPES,
  'secret',
  'dotenv',
  'upload',
];

export const CONSTANT_NAMES = ['WORKSPACE_NAME', 'WORKSPACE_PATH'] as const;

/** Offsets in the text. The end is exclusive. */
export interface Range {
  start: number;
  end: number;
}

export interface Placeholder {
  name: string;
  type: PlaceholderType;
  argument?: string;
  /** From "${" to "}" (inclusive). */
  range: Range;
  nameRange: Range;
  typeRange?: Range;
  /** Without the quotes. */
  argumentRange?: Range;
  /** False when the type was left out. */
  explicitType: boolean;
}

export interface TemplateError {
  /** English text. The extension translates `id` and `args` (see messages.ts). */
  message: string;
  id: PromptMessageId;
  args: string[];
  range: Range;
}

function templateError(id: PromptMessageId, args: string[], range: Range): TemplateError {
  return { message: englishMessage(id, ...args), id, args, range };
}

export type TemplatePart =
  { kind: 'text'; text: string } | { kind: 'placeholder'; placeholder: Placeholder };

export interface ParsedTemplate {
  parts: TemplatePart[];
  placeholders: Placeholder[];
  errors: TemplateError[];
}

export interface FieldDefinition {
  name: string;
  type: PlaceholderType;
  argument?: string;
}

type PlaceholderResult =
  | { ok: true; placeholder: Placeholder; end: number }
  | { ok: false; error: TemplateError; end: number };

const NO_ARGUMENT_TYPES: readonly PlaceholderType[] = [
  'text',
  'multiline',
  'const',
  'secret',
  'dotenv',
];
/** The names that a .env file can have. */
const VARIABLE_NAME = /^[\w.-]+$/;

function isLineBreak(char: string | undefined): boolean {
  return char === '\n' || char === '\r';
}

function isConstantName(name: string): boolean {
  return (CONSTANT_NAMES as readonly string[]).includes(name);
}

function isPlaceholderType(value: string): value is PlaceholderType {
  return (API_PLACEHOLDER_TYPES as readonly string[]).includes(value);
}

/** Returns the range of the text without spaces at both ends. */
function trimmedRange(text: string, start: number, end: number): Range {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text.charAt(s))) {
    s++;
  }
  while (e > s && /\s/.test(text.charAt(e - 1))) {
    e--;
  }
  return { start: s, end: e };
}

function fail(id: PromptMessageId, args: string[], start: number, end: number): PlaceholderResult {
  return { ok: false, error: templateError(id, args, { start, end }), end };
}

/** Reads one placeholder. "start" is the offset of "${". */
function readPlaceholder(
  text: string,
  start: number,
  types: readonly PlaceholderType[],
): PlaceholderResult {
  let i = start + 2;
  const stopAt = (from: number, stops: string): number => {
    let j = from;
    while (j < text.length && !stops.includes(text.charAt(j)) && !isLineBreak(text[j])) {
      j++;
    }
    return j;
  };

  // Name
  const nameEnd = stopAt(i, ':}');
  const nameStopChar = text[nameEnd];
  if (nameStopChar !== ':' && nameStopChar !== '}') {
    return fail('notClosed', [], start, nameEnd);
  }
  const nameRange = trimmedRange(text, i, nameEnd);
  const name = text.slice(nameRange.start, nameRange.end);
  i = nameEnd;

  let type: PlaceholderType | undefined;
  let typeRange: Range | undefined;
  let argument: string | undefined;
  let argumentRange: Range | undefined;

  if (text[i] === ':') {
    const typeEnd = stopAt(i + 1, ':}');
    const typeStopChar = text[typeEnd];
    if (typeStopChar !== ':' && typeStopChar !== '}') {
      return fail('notClosed', [], start, typeEnd);
    }
    typeRange = trimmedRange(text, i + 1, typeEnd);
    const typeText = text.slice(typeRange.start, typeRange.end);
    i = typeEnd;

    if (text[i] === ':') {
      // Argument in single quotes
      let j = i + 1;
      while (j < text.length && text[j] === ' ') {
        j++;
      }
      if (text[j] !== "'") {
        const end = stopAt(j, '}');
        return fail('argumentNeedsQuotes', [], start, end);
      }
      const argStart = j + 1;
      let value = '';
      j = argStart;
      while (j < text.length && text[j] !== "'" && !isLineBreak(text[j])) {
        if (text[j] === '\\' && (text[j + 1] === "'" || text[j + 1] === '\\')) {
          value += text.charAt(j + 1);
          j += 2;
        } else {
          value += text.charAt(j);
          j++;
        }
      }
      if (text[j] !== "'") {
        return fail('argumentNotClosed', [], start, j);
      }
      argument = value;
      argumentRange = { start: argStart, end: j };
      j++;
      while (j < text.length && text[j] === ' ') {
        j++;
      }
      if (text[j] !== '}') {
        const end = stopAt(j, '}');
        if (text[end] === '}') {
          return fail('onlyBraceAfterArgument', [], start, end + 1);
        }
        return fail('notClosed', [], start, end);
      }
      i = j;
    }

    if (typeText === '' || !isPlaceholderType(typeText)) {
      return fail('unknownType', [typeText, types.join(', ')], start, i + 1);
    }
    if (!types.includes(typeText)) {
      return fail('onlyInApi', [typeText], start, i + 1);
    }
    type = typeText;
  }

  const range: Range = { start, end: i + 1 };
  if (name === '') {
    return fail('emptyName', [], start, range.end);
  }

  const explicitType = type !== undefined;
  const finalType: PlaceholderType = type ?? (isConstantName(name) ? 'const' : 'text');
  if (finalType === 'const' && !isConstantName(name)) {
    return fail('notAConstant', [name, CONSTANT_NAMES.join(', ')], start, range.end);
  }
  // A constant always has its fixed value: another type would be ignored without a word.
  if (finalType !== 'const' && isConstantName(name)) {
    return fail('constantWithType', [name, '${' + name + '}'], start, range.end);
  }
  if (argument !== undefined && NO_ARGUMENT_TYPES.includes(finalType)) {
    return fail('noArgument', [finalType], start, range.end);
  }
  if (finalType === 'dotenv' && !VARIABLE_NAME.test(name)) {
    return fail('badVariableName', [name], start, range.end);
  }

  const placeholder: Placeholder = { name, type: finalType, range, nameRange, explicitType };
  if (argument !== undefined) {
    placeholder.argument = argument;
  }
  if (typeRange) {
    placeholder.typeRange = typeRange;
  }
  if (argumentRange) {
    placeholder.argumentRange = argumentRange;
  }
  return { ok: true, placeholder, end: range.end };
}

export function parseTemplate(
  text: string,
  types: readonly PlaceholderType[] = PLACEHOLDER_TYPES,
): ParsedTemplate {
  const parts: TemplatePart[] = [];
  const placeholders: Placeholder[] = [];
  const errors: TemplateError[] = [];
  let buffer = '';

  const flush = (): void => {
    if (buffer !== '') {
      parts.push({ kind: 'text', text: buffer });
    }
    buffer = '';
  };

  let i = 0;
  while (i < text.length) {
    if (text.startsWith('$${', i)) {
      buffer += '${';
      i += 3;
    } else if (text.startsWith('${', i)) {
      const result = readPlaceholder(text, i, types);
      if (result.ok) {
        flush();
        parts.push({ kind: 'placeholder', placeholder: result.placeholder });
        placeholders.push(result.placeholder);
      } else {
        errors.push(result.error);
        // The broken placeholder stays as its original text.
        buffer += text.slice(i, result.end);
      }
      i = result.end;
    } else {
      buffer += text.charAt(i);
      i++;
    }
  }
  flush();
  return { parts, placeholders, errors };
}

export function collectFields(parsed: ParsedTemplate): {
  fields: FieldDefinition[];
  errors: TemplateError[];
} {
  const fields: FieldDefinition[] = [];
  const errors: TemplateError[] = [];
  const byName = new Map<string, FieldDefinition>();

  for (const p of parsed.placeholders) {
    if (p.type === 'const') {
      continue;
    }
    const known = byName.get(p.name);
    if (!known) {
      const field: FieldDefinition = { name: p.name, type: p.type };
      if (p.argument !== undefined) {
        field.argument = p.argument;
      }
      byName.set(p.name, field);
      fields.push(field);
    } else if (known.type !== p.type || known.argument !== p.argument) {
      errors.push(templateError('nameUsedTwice', [p.name], p.range));
    }
  }
  return { fields, errors };
}

export function renderTemplate(
  parsed: ParsedTemplate,
  values: Readonly<Record<string, string>>,
): string {
  let out = '';
  for (const part of parsed.parts) {
    if (part.kind === 'text') {
      out += part.text;
    } else {
      const name = part.placeholder.name;
      out += Object.prototype.hasOwnProperty.call(values, name) ? (values[name] ?? '') : '';
    }
  }
  return out;
}

/**
 * Renders the template twice: `text` is the final prompt; in `marked` every placeholder with an
 * empty value is a marker (EMPTY_MARK_START + index in `empty` + EMPTY_MARK_END), so the preview
 * can show it. Marker characters in the template text itself are removed from `marked`.
 */
export function renderMarkedTemplate(
  parsed: ParsedTemplate,
  values: Readonly<Record<string, string>>,
): { text: string; marked: string; empty: string[] } {
  const removeMarks = (value: string): string =>
    value.split(EMPTY_MARK_START).join('').split(EMPTY_MARK_END).join('');
  const empty: string[] = [];
  let text = '';
  let marked = '';
  for (const part of parsed.parts) {
    if (part.kind === 'text') {
      text += part.text;
      marked += removeMarks(part.text);
      continue;
    }
    const name = part.placeholder.name;
    const value = Object.prototype.hasOwnProperty.call(values, name) ? (values[name] ?? '') : '';
    text += value;
    if (value !== '') {
      marked += removeMarks(value);
      continue;
    }
    let index = empty.indexOf(name);
    if (index < 0) {
      index = empty.push(name) - 1;
    }
    marked += `${EMPTY_MARK_START}${String(index)}${EMPTY_MARK_END}`;
  }
  return { text, marked, empty };
}
