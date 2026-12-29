// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The colors of HTTP text: requests with placeholders, and responses. */

import {
  HighlightStyle,
  StreamLanguage,
  type StringStream,
  syntaxHighlighting,
} from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { Tag, tags } from '@lezer/highlight';

import { hasFormLines, JSON_TYPE } from '../../api/types';

export type HttpLanguage = 'http-request' | 'http-response';

export const placeholderTag = Tag.define();

/** An argument in quotes can have a "}". */
const PLACEHOLDER = /^\$\{[^:}]*(?::[^:}]*(?::\s*'(?:\\.|[^'\\])*'\s*)?)?\}/;
const ESCAPED = '$$' + '{';

type Token = 'keyword' | 'propertyName' | 'string' | 'number' | 'atom' | 'typeName' | 'comment';

interface State {
  part: 'start' | 'first' | 'head' | 'body';
  body: 'json' | 'xml' | 'text';
  /** Inside of a string: its token and its last character. */
  string: { token: Token; end: string } | undefined;
  xml: 'text' | 'tag' | 'comment';
}

export function httpLanguage(language: HttpLanguage): StreamLanguage<State> {
  const isRequest = language === 'http-request';

  /** A placeholder, or undefined. Responses have none. */
  const placeholder = (stream: StringStream): string | undefined =>
    isRequest && stream.match(PLACEHOLDER) ? 'placeholder' : undefined;

  /** At least one character, up to the next one that can start something. */
  const plain = (stream: StringStream, rest: RegExp): null => {
    if (!isRequest || !stream.match(ESCAPED)) {
      stream.next();
    }
    stream.eatWhile(rest);
    return null;
  };

  const inString = (
    stream: StringStream,
    state: State,
    string: NonNullable<State['string']>,
  ): string => {
    const name = placeholder(stream);
    if (name !== undefined) {
      return name;
    }
    while (!stream.eol()) {
      if (isRequest && stream.match(ESCAPED)) {
        continue;
      }
      if (isRequest && stream.match(PLACEHOLDER, false)) {
        break;
      }
      const char = stream.next();
      if (char === string.end) {
        state.string = undefined;
        break;
      }
      if (char === '\\' && state.body === 'json') {
        stream.next();
      }
    }
    return string.token;
  };

  /** The string that starts here is the name of a value. */
  const isKey = ({ string: line, pos }: StringStream): boolean => {
    let index = pos + 1;
    while (index < line.length && line[index] !== '"') {
      const found = isRequest && line[index] === '$' ? PLACEHOLDER.exec(line.slice(index)) : null;
      index += found ? found[0].length : line[index] === '\\' ? 2 : 1;
    }
    return /^\s*:/.test(line.slice(index + 1, index + 100));
  };

  const json = (stream: StringStream, state: State): string | null => {
    if (stream.peek() === '"') {
      const token = isKey(stream) ? 'propertyName' : 'string';
      stream.next();
      state.string = { token, end: '"' };
      return token;
    }
    if (stream.match(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i)) {
      return 'number';
    }
    if (stream.match(/^(?:true|false|null)\b/)) {
      return 'atom';
    }
    return placeholder(stream) ?? plain(stream, /[\s[\]{},:]/);
  };

  const xml = (stream: StringStream, state: State): string | null => {
    if (state.xml === 'comment' || stream.match('<!--', false)) {
      state.xml = 'comment';
      if (stream.match(/^.*?-->/)) {
        state.xml = 'text';
      } else {
        stream.skipToEnd();
      }
      return 'comment';
    }
    if (state.xml === 'text') {
      if (stream.match(/^<[/?!]?[\w:.-]+/)) {
        state.xml = 'tag';
        return 'typeName';
      }
      return placeholder(stream) ?? plain(stream, /[^<$]/);
    }
    if (stream.eatSpace()) {
      return null;
    }
    if (stream.match(/^[/?]?>/)) {
      state.xml = 'text';
      return 'typeName';
    }
    const quote = stream.peek();
    if (quote === '"' || quote === "'") {
      stream.next();
      state.string = { token: 'string', end: quote };
      return 'string';
    }
    if (stream.match(/^[^\s=>"'/$]+/)) {
      return 'propertyName';
    }
    return placeholder(stream) ?? plain(stream, /\s/);
  };

  const first = (stream: StringStream): string | null => {
    if (isRequest) {
      if (stream.sol() && stream.match(/^\s*[a-z]+(?=\s+\S)/i)) {
        return 'keyword';
      }
      return stream.match(/^HTTP\/[\d.]+\s*$/i)
        ? 'keyword'
        : (placeholder(stream) ?? plain(stream, /[^\s$]/));
    }
    if (stream.eatSpace()) {
      return null;
    }
    if (stream.match(/^HTTP\/[\d.]+/i)) {
      return 'keyword';
    }
    if (stream.match(/^\d{3}\b/)) {
      return 'number';
    }
    stream.skipToEnd();
    return 'string';
  };

  const head = (stream: StringStream, state: State): string | null => {
    if (stream.sol()) {
      const [, type] = /^content-type\s*:\s*(.*)$/i.exec(stream.string) ?? [];
      if (type !== undefined) {
        state.body = bodyOf(type);
      }
      if (stream.match(/^[^\s:]+(?=:)/)) {
        return 'propertyName';
      }
    }
    return placeholder(stream) ?? plain(stream, /[^$]/);
  };

  /** Also for lines without any character. */
  const startLine = (state: State, isEmpty: boolean): void => {
    if (state.part === 'start') {
      state.part = 'first';
    } else if (state.part !== 'body') {
      state.part = isEmpty ? 'body' : 'head';
    } else if (state.body === 'json') {
      // A string of JSON has only one line.
      state.string = undefined;
    }
  };

  return StreamLanguage.define<State>({
    name: language,
    startState: () => ({ part: 'start', body: 'text', string: undefined, xml: 'text' }),
    blankLine: (state) => {
      startLine(state, true);
    },
    token: (stream, state) => {
      if (stream.sol()) {
        const isEmpty = /^\s*$/.test(stream.string);
        startLine(state, isEmpty);
        if (isEmpty) {
          stream.skipToEnd();
          return null;
        }
      }
      if (state.part === 'first') {
        return first(stream);
      }
      if (state.part === 'head') {
        return head(stream, state);
      }
      if (state.string) {
        return inString(stream, state, state.string);
      }
      switch (state.body) {
        case 'json':
          return json(stream, state);
        case 'xml':
          return xml(stream, state);
        case 'text':
          return placeholder(stream) ?? plain(stream, /[^$]/);
      }
    },
    tokenTable: { placeholder: placeholderTag },
  });
}

function bodyOf(contentType: string): State['body'] {
  if (JSON_TYPE.test(contentType)) {
    return 'json';
  }
  return /^[^;]*[/+](?:xml|html)\s*(?:;|$)/i.test(contentType) ? 'xml' : 'text';
}

// These colors are different in light, dark and high contrast themes.
const color = (name: string): string => `var(--vscode-${name}, var(--vscode-editor-foreground))`;

export const httpColors: Extension = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.keyword, color: color('debugTokenExpression-boolean') },
    { tag: [tags.propertyName, tags.typeName], color: color('symbolIcon-variableForeground') },
    { tag: tags.string, color: color('debugTokenExpression-string') },
    { tag: [tags.number, tags.atom], color: color('debugTokenExpression-number') },
    { tag: tags.comment, color: color('descriptionForeground') },
    { tag: placeholderTag, class: 'cm-placeholder-name' },
  ]),
);

/** The numbers of the header lines that "isMarked" takes. The first line of the text is 1. */
function headerLines(lines: Iterable<string>, isMarked: (line: string) => boolean): number[] {
  const found: number[] = [];
  let number = 0;
  for (const line of lines) {
    number++;
    if (number > 1 && line.trim() === '') {
      break;
    }
    if (number > 1 && isMarked(line)) {
      found.push(number);
    }
  }
  return found;
}

/**
 * The numbers of the lines with a basic login in plain text. The first one is 1. Whether the value of a
 * placeholder has a ":" is not known here, so only a ":" in the text counts.
 */
export function sentAsBase64Lines(lines: Iterable<string>): number[] {
  return headerLines(lines, (line) => {
    const [, login] = /^authorization\s*:\s*basic\s+(.*)$/i.exec(line) ?? [];
    return login?.replace(/\$\{[^}]*\}/g, '').includes(':') === true;
  });
}

/** The numbers of the header lines of a body that the client builds from form lines. */
export function sentAsMultipartLines(lines: Iterable<string>): number[] {
  return headerLines(lines, (line) => {
    const [, type] = /^content-type\s*:\s*(.*)$/i.exec(line) ?? [];
    return type !== undefined && hasFormLines(type.trim());
  });
}
