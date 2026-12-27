// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The host in an address with placeholders, for the review: a text of an agent can look like a host that
 * the user trusts. Pure.
 */

import { API_PLACEHOLDER_TYPES, parseTemplate } from '../prompts/template';
import { charMark, withMarks } from './hiddenMarks';

export interface ShownAddress {
  /** As it is written. In the host, characters that are not ASCII are marks like "[U+0430]". */
  text: string;
  /** With the host that the request uses, when it does not look like the written one. */
  ascii?: string;
}

/** Stands for a character of a placeholder. A host cannot have it. */
const FILLER = '<';
/** The scheme, if it is known, and the text up to the path. */
const HOST = /^(https?:[\\/]*|[^\\/?#]*:[\\/]{2,})?([^\\/?#]*)/i;
const NOT_ASCII = /[^ -~]/gu;

/** "shape" is the text with fillers as placeholders, so both have the same places. */
function read(text: string) {
  const { placeholders } = parseTemplate(text, API_PLACEHOLDER_TYPES);
  let shape = text;
  for (const { range } of placeholders) {
    const filler = FILLER.repeat(range.end - range.start);
    shape = shape.slice(0, range.start) + filler + shape.slice(range.end);
  }
  const [, scheme = '', host = ''] = HOST.exec(shape) ?? [];
  return { placeholders, shape, scheme, host };
}

/** The names of the placeholders that can change the host. */
export function hostFieldsOf(text: string): string[] {
  const { placeholders, shape, scheme, host } = read(text);
  let end = scheme.length + host.length;
  if (!/[\p{L}\p{N}]/u.test(host)) {
    // A value can be empty or end early, and then the host comes from the next one. A written part of
    // the path ends this.
    end += /^[^\p{L}\p{N}?#]*/u.exec(shape.slice(end))?.[0].length ?? 0;
  }
  const names = placeholders.filter(({ range }) => range.start < end).map(({ name }) => name);
  return [...new Set(names)];
}

/** "." and ".." as parts of a path, also encoded, and "\", which is a "/" for the request. */
const MOVES = /[\\/](?:\.|%2e){1,2}(?=[\\/?#]|$)|^[^?#]*\\/i;

/** The address without "..", like the request has it. It stays when a value can change the path before it. */
export function calledAddress(text: string): string {
  const { placeholders, shape, scheme, host } = read(text);
  const start = scheme.length + host.length;
  if (!/^https?:/i.test(scheme) || !MOVES.test(shape.slice(start))) {
    return text;
  }
  // Names that the URL parser keeps. A value of a placeholder is never "..": the run stops then.
  let name = 'value';
  while (text.includes(name)) {
    name += 'x';
  }
  const inPath = placeholders.filter(({ range }) => range.start >= start);
  let path = '';
  let from = start;
  for (const [index, { range }] of inPath.entries()) {
    path += text.slice(from, range.start) + name + String(index) + '_';
    from = range.end;
  }
  const url = new URL('https://host' + path + text.slice(from));
  const called = (url.pathname + url.search + url.hash).replace(
    new RegExp(name + '(\\d+)_', 'g'),
    (found, index: string) => {
      const range = inPath[Number(index)]?.range;
      return range ? text.slice(range.start, range.end) : found;
    },
  );
  return text.slice(0, start) + called;
}

/** The parts of a host: placeholders, dots (also the ones of other languages), and names. */
const PARTS = /<+|[.\u{3002}\u{ff0e}\u{ff61}]|[:@]|[^<.\u{3002}\u{ff0e}\u{ff61}:@]+/gu;

/** The name that the request uses. Undefined: it is no name of a host. */
function asciiName(name: string): string | undefined {
  try {
    return new URL('https://' + name).hostname;
  } catch {
    return undefined;
  }
}

/** All texts have marks for hidden characters. */
export function shownAddress(text: string): ShownAddress {
  const { shape, scheme, host } = read(text);
  const start = scheme.length;
  const end = start + host.length;
  const parts = [...host.matchAll(PARTS)].map(({ 0: part, index }) => {
    const from = start + index;
    const to = from + part.length;
    const written = text.slice(from, to);
    if (part.startsWith(FILLER)) {
      return { marked: withMarks(written), ascii: withMarks(written) };
    }
    const marked = written.replace(NOT_ASCII, charMark);
    if (marked === written && !written.includes('%')) {
      return { marked, ascii: written };
    }
    if (/^[^\p{L}\p{N}]$/u.test(part)) {
      return { marked, ascii: '.' };
    }
    // The value of a placeholder beside it changes the whole name.
    const isWhole = shape[from - 1] !== FILLER && shape[to] !== FILLER;
    return { marked, ascii: isWhole ? asciiName(written) : undefined };
  });
  const whole = (hostText: string): string =>
    withMarks(text.slice(0, start)) + hostText + withMarks(text.slice(end));
  const marked = parts.map((part) => part.marked).join('');
  const ascii = parts.map((part) => part.ascii);
  const isSame = parts.every((part) => part.marked === part.ascii);
  return {
    text: whole(marked),
    ...(isSame || ascii.includes(undefined) ? {} : { ascii: whole(ascii.join('')) }),
  };
}
