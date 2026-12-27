// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the fields of a request, what the view may see of them, and which values must stay hidden.

import type { FieldView } from '../prompts/protocol';
import {
  API_PLACEHOLDER_TYPES,
  collectFields,
  type FieldDefinition,
  parseTemplate,
} from '../prompts/template';
import type { BuildProblem } from './build';
import { parseHttpText } from './httpText';
import { maskText } from './mask';
import { isHiddenType } from './pieces';
import type { HiddenValue } from './types';

type Values = Readonly<Record<string, string>>;

export interface RequestFields {
  /** Without constants. */
  fields: FieldDefinition[];
  /** Name of a field -> its placeholder as it is written. */
  sources: ReadonlyMap<string, string>;
}

/** "server" is text like the address, see serverText in fill.ts. Its placeholders count when it is used. */
export function fieldsOf(text: string, server: string | undefined): RequestFields {
  const isRelative = parseHttpText(text).request.address.startsWith('/');
  const all = (isRelative && server !== undefined ? server + '\n' : '') + text;
  const parsed = parseTemplate(all, API_PLACEHOLDER_TYPES);
  const sources = new Map<string, string>();
  for (const { name, range } of parsed.placeholders) {
    if (!sources.has(name)) {
      sources.set(name, all.slice(range.start, range.end));
    }
  }
  return { fields: collectFields(parsed).fields.filter(({ type }) => type !== 'const'), sources };
}

/** The full values that must never be shown or stored. */
export function hiddenValuesOf({ fields, sources }: RequestFields, values: Values): HiddenValue[] {
  return fields.flatMap(({ name, type }) => {
    const value = valueOf(values, name);
    return isHiddenType(type) && value !== ''
      ? [{ placeholder: sources.get(name) ?? '', value }]
      : [];
  });
}

export function emptyNames({ fields }: RequestFields, values: Values): string[] {
  return fields.map(({ name }) => name).filter((name) => valueOf(values, name) === '');
}

/** Scheme, host and port, without the rest of the address. A placeholder can have any character. */
const ORIGIN = /^(?:[^/?#]*:\/\/)?(?:\$\{[^}]*\}|[^/?#])*/;

/** The empty fields that an address cannot be without. Other parts of a request can be empty. */
export function emptyOriginNames(
  text: string,
  server: string | undefined,
  request: RequestFields,
  values: Values,
): string[] {
  const { address } = parseHttpText(text).request;
  const [origin = ''] = ORIGIN.exec(address.startsWith('/') ? (server ?? '') : address) ?? [];
  const withoutLogin = origin.replace(/(?<=:\/\/).*@/, '');
  const parsed = parseTemplate(withoutLogin, API_PLACEHOLDER_TYPES);
  const names = new Set(parsed.placeholders.map(({ name }) => name));
  return emptyNames(request, values).filter((name) => names.has(name));
}

function valueOf(values: Values, name: string): string {
  return (Object.hasOwn(values, name) ? values[name] : undefined) ?? '';
}

/** With empty fields, an address is often not complete. Then the empty field is the problem. */
export function shownProblems(
  problems: readonly BuildProblem[],
  hasEmptyFields: boolean,
): BuildProblem[] {
  return problems.filter(
    ({ id }) => !hasEmptyFields || (id !== 'badAddress' && id !== 'dotSegment'),
  );
}

/**
 * The view of a field without hidden values. A script can show one in its result or error. Typed text
 * stays as it is: it comes from the view.
 */
export function safeView(view: FieldView, hidden: readonly HiddenValue[]): FieldView {
  const { type, value, message } = view;
  return {
    ...view,
    value: isHiddenType(type) ? '' : type === 'script' ? maskText(value, hidden) : value,
    ...(message === undefined ? {} : { message: maskText(message, hidden) }),
  };
}

/** An address that the user typed. "localhost:3000" is no path of a server. */
export function typedServer(url: string): string {
  const text = url.trim();
  return text === '' || /^(?:\/|\$\{|[^/]+:\/\/)/.test(text) ? text : 'http://' + text;
}
