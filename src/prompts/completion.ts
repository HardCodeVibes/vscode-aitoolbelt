// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure logic of the text editor features of .ai-prompt files: where is the cursor in a
// placeholder, which items to offer, and what to show on hover. No vscode, no node.

import {
  CONSTANT_NAMES,
  PLACEHOLDER_TYPES,
  collectFields,
  type FieldDefinition,
  type ParsedTemplate,
  type Placeholder,
  type PlaceholderType,
  type TemplateError,
} from './template';
import { englishMessage, type MessageRef, type PromptMessageId } from './messages';

/** Columns in one line. The end is exclusive. */
interface ColumnRange {
  start: number;
  end: number;
}

export type CompletionSite =
  | { kind: 'name'; prefix: string; replace: ColumnRange }
  | { kind: 'type'; name: string; prefix: string; replace: ColumnRange }
  | { kind: 'argument'; type: PlaceholderType; prefix: string; replace: ColumnRange }
  | { kind: 'none' };

const NONE: CompletionSite = { kind: 'none' };

/** Message ids (messages.ts) of the type descriptions. */
export const TYPE_DESCRIPTIONS: Readonly<Record<PlaceholderType, PromptMessageId>> = {
  text: 'typeText',
  multiline: 'typeMultiline',
  file: 'typeFile',
  path: 'typePath',
  script: 'typeScript',
  env: 'typeEnv',
  const: 'typeConst',
  secret: 'typeSecret',
  dotenv: 'typeDotenv',
  upload: 'typeUpload',
};

const CONSTANT_DESCRIPTIONS: Readonly<Record<(typeof CONSTANT_NAMES)[number], PromptMessageId>> = {
  WORKSPACE_NAME: 'constantWorkspaceName',
  WORKSPACE_PATH: 'constantWorkspacePath',
};

function ref(id: PromptMessageId, ...args: string[]): MessageRef {
  return { id, args };
}

/** Types that can have a path argument. */
const PATH_TYPES: readonly PlaceholderType[] = ['file', 'path', 'script'];

function isType(value: string): value is PlaceholderType {
  return (PLACEHOLDER_TYPES as readonly string[]).includes(value);
}

/** Tells what the cursor (a column of the line) is inside of. */
export function completionSiteAt(lineText: string, character: number): CompletionSite {
  const cursor = Math.min(Math.max(character, 0), lineText.length);
  let i = 0;
  while (i < cursor) {
    if (lineText.startsWith('$${', i)) {
      i += 3;
      continue;
    }
    if (!lineText.startsWith('${', i)) {
      i++;
      continue;
    }
    const result = siteInPlaceholder(lineText, i + 2, cursor);
    if ('site' in result) {
      return result.site;
    }
    i = result.next;
  }
  return NONE;
}

/** "from" is the column after "${". Returns the site, or where the placeholder ends. */
function siteInPlaceholder(
  line: string,
  from: number,
  cursor: number,
): { site: CompletionSite } | { next: number } {
  const find = (start: number, chars: string): number => {
    for (let j = start; j < cursor; j++) {
      if (chars.includes(line.charAt(j))) {
        return j;
      }
    }
    return -1;
  };

  const nameEnd = find(from, ':}');
  if (nameEnd < 0) {
    return {
      site: {
        kind: 'name',
        prefix: line.slice(from, cursor),
        replace: { start: from, end: cursor },
      },
    };
  }
  if (line.charAt(nameEnd) === '}') {
    return { next: nameEnd + 1 };
  }
  const name = line.slice(from, nameEnd).trim();

  const typeStart = nameEnd + 1;
  const typeEnd = find(typeStart, ':}');
  if (typeEnd < 0) {
    return {
      site: {
        kind: 'type',
        name,
        prefix: line.slice(typeStart, cursor).trimStart(),
        replace: { start: typeStart, end: cursor },
      },
    };
  }
  if (line.charAt(typeEnd) === '}') {
    return { next: typeEnd + 1 };
  }
  const typeText = line.slice(typeStart, typeEnd).trim();

  let quote = typeEnd + 1;
  while (quote < cursor && line.charAt(quote) === ' ') {
    quote++;
  }
  if (quote >= cursor || line.charAt(quote) !== "'" || !isType(typeText)) {
    return { site: NONE };
  }

  let j = quote + 1;
  while (j < cursor && line.charAt(j) !== "'") {
    j += line.charAt(j) === '\\' ? 2 : 1;
  }
  if (j >= cursor) {
    return {
      site: {
        kind: 'argument',
        type: typeText,
        prefix: line.slice(quote + 1, cursor),
        replace: { start: quote + 1, end: cursor },
      },
    };
  }
  const close = find(j + 1, '}');
  return close < 0 ? { site: NONE } : { next: close + 1 };
}

/** Splits the typed path into the folder part (with the last "/") and the rest. */
export function splitPathPrefix(prefix: string): { dir: string; base: string } {
  const index = prefix.lastIndexOf('/');
  return { dir: prefix.slice(0, index + 1), base: prefix.slice(index + 1) };
}

export interface NameEntry {
  /** English label. Snippets also have `labelMessage` for the translated label. */
  label: string;
  labelMessage?: MessageRef;
  /** Text to insert after "${" (without the closing brace). A snippet when `snippet` is true. */
  insertText: string;
  kind: 'constant' | 'field' | 'snippet' | 'env';
  detail: MessageRef;
  snippet: boolean;
}

/** Escapes a value for an argument in single quotes. */
export function escapeArgument(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** The value of an argument text with escapes (the opposite of `escapeArgument`). */
export function unescapeArgument(text: string): string {
  return text.replace(/\\(['\\])/g, '$1');
}

function fieldText(field: FieldDefinition): string {
  if (field.type === 'text' && field.argument === undefined) {
    return field.name;
  }
  const argument = field.argument === undefined ? '' : `:'${escapeArgument(field.argument)}'`;
  return `${field.name}:${field.type}${argument}`;
}

const SNIPPET_TYPES: readonly PlaceholderType[] = PLACEHOLDER_TYPES.filter((t) => t !== 'const');

function snippetText(type: PlaceholderType): string {
  const name = type === 'env' ? '${1:NAME}' : '${1:Name}';
  switch (type) {
    case 'text':
      return name;
    case 'multiline':
      return `${name}:multiline`;
    default:
      return `${name}:${type}:'\${2}'`;
  }
}

/** Items after "${": constants, names of this file, one snippet per type, environment variables. */
export function buildNameEntries(
  fields: readonly FieldDefinition[],
  envNames: readonly string[],
): NameEntry[] {
  const entries: NameEntry[] = [];
  for (const name of CONSTANT_NAMES) {
    entries.push({
      label: name,
      insertText: name,
      kind: 'constant',
      detail: ref(CONSTANT_DESCRIPTIONS[name]),
      snippet: false,
    });
  }
  for (const field of fields) {
    entries.push({
      label: field.name,
      insertText: fieldText(field),
      kind: 'field',
      detail: ref('usedInFile', field.type),
      snippet: false,
    });
  }
  for (const type of SNIPPET_TYPES) {
    const labelMessage = ref('newField', type);
    entries.push({
      label: englishMessage(labelMessage.id, ...labelMessage.args),
      labelMessage,
      insertText: snippetText(type),
      kind: 'snippet',
      detail: ref(TYPE_DESCRIPTIONS[type]),
      snippet: true,
    });
  }
  for (const name of envNames) {
    entries.push({
      label: name,
      insertText: `${name}:env`,
      kind: 'env',
      detail: ref('environmentVariable'),
      snippet: false,
    });
  }
  return entries;
}

/** The placeholder that contains the offset, if any. The end of the range is exclusive. */
export function placeholderAt(parsed: ParsedTemplate, offset: number): Placeholder | undefined {
  return parsed.placeholders.find((p) => offset >= p.range.start && offset < p.range.end);
}

export function describePlaceholder(placeholder: Placeholder): {
  title: string;
  description: MessageRef;
} {
  return {
    title: `${placeholder.name} (${placeholder.type})`,
    description: ref(TYPE_DESCRIPTIONS[placeholder.type]),
  };
}

/** All problems of a template: parser errors and names that are used twice in different ways. */
export function templateProblems(parsed: ParsedTemplate): TemplateError[] {
  return [...parsed.errors, ...collectFields(parsed).errors];
}

export interface PathCheckTarget {
  placeholder: Placeholder;
  /** "workspace": inside <environment>/workspace. "environment": inside <environment>. */
  root: 'workspace' | 'environment';
}

/** The placeholders with a fixed path that must be checked. */
export function pathCheckTargets(parsed: ParsedTemplate): PathCheckTarget[] {
  const targets: PathCheckTarget[] = [];
  for (const placeholder of parsed.placeholders) {
    if (
      PATH_TYPES.includes(placeholder.type) &&
      placeholder.argument !== undefined &&
      placeholder.argument !== '' &&
      placeholder.argumentRange
    ) {
      targets.push({
        placeholder,
        root: placeholder.type === 'path' ? 'workspace' : 'environment',
      });
    }
  }
  return targets;
}

export function takesPathArgument(type: PlaceholderType): boolean {
  return PATH_TYPES.includes(type);
}
