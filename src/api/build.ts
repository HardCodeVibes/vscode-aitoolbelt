// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the text of a request and the values of its placeholders become the request that is sent. This
// code decides which value goes to which host, so a value never ends the part that it is in.
import {
  API_PLACEHOLDER_TYPES,
  collectFields,
  type ParsedTemplate,
  parseTemplate,
} from '../prompts/template';
import { basicLogin, encodeLogin, takeLogin } from './basicAuth';
import { FORM_TYPE, serverText } from './fill';
import { HiddenTexts, secretTexts } from './hidden';
import { type HttpTextProblem, parseHttpText, unifyLineBreaks } from './httpText';
import {
  encodePiece,
  encodePieces,
  hasSecret,
  type Piece,
  plainText,
  secretOf,
  toPieces,
} from './pieces';
import { type HiddenValue, JSON_TYPE, type SecretName } from './types';

/** Without the tab, and without the ones that are bytes over 127: HTTP allows them. */
const CONTROL_CHARACTER = /[^\P{Cc}\t\x80-\x9f]/u;

/** The scheme and the host, also when they are not valid. */
const HOST_PART = /^https?:\/\/[^/\\?#]*/i;

type Values = Readonly<Record<string, string>>;

export interface ApiRequest {
  method: string;
  /** http or https, without a login. */
  url: string;
  headers: [string, string][];
  body: Uint8Array;
  /** Names in small letters: headers with a value of "secret", "dotenv" or "env". */
  secretHeaders: string[];
  /** The body has a value of "secret", "dotenv" or "env". */
  secretInBody: boolean;
  /** All "secret", "dotenv" and "env" placeholders of the request. */
  secretNames: SecretName[];
  /** Texts that come from such a value but are not the full value, for example the Base64 of a login. */
  hiddenValues: HiddenValue[];
  /**
   * The full secrets and all their sent forms, with 4 or more characters. Only for the check of a
   * redirect: never show, log or store them.
   */
  secretTexts: string[];
  /** There: the host comes from a "secret", "dotenv" or "env" placeholder. Errors name "source". */
  hiddenHost?: { hostname: string; source: string };
}

/**
 * - dotSegment: a value makes a part of the path "." or "..". The text names the placeholders.
 * - backslash: a single "\" in a JSON string is right before a placeholder.
 */
export type BuildProblem =
  | HttpTextProblem
  | {
      line: number;
      id:
        'badAddress' | 'lineBreak' | 'template' | 'dotSegment' | 'backslash' | 'secondContentType';
      text?: string;
    };

interface HeaderParts {
  name: string;
  /** The value as it is written, also when it is a basic login. */
  value: Piece[];
  /** There: the header is sent as "Basic " and the Base64 text of this login. */
  login?: Piece[];
}

/** A checked request before its parts are joined, for example for "Copy As". */
export interface RequestParts {
  method: string;
  /** Without a login: that is in the headers. */
  address: Piece[];
  /** The login of the address, also when an own Authorization header wins and it is not sent. */
  addressLogin?: Piece[];
  headers: HeaderParts[];
  body: Piece[];
}

/** "server" is text like the address, see serverText in fill.ts. It is for an address with "/" at its start. */
export function readRequest(
  text: string,
  values: Values,
  server: string | undefined,
): { ok: true; parts: RequestParts } | { ok: false; problems: BuildProblem[] } {
  const { request, problems: textProblems } = parseHttpText(text);
  const base = request.address.startsWith('/') ? (server ?? '') : '';
  const early = [...textProblems, ...templateProblems(text, base)];
  if (early.length > 0) {
    return { ok: false, problems: early.sort((a, b) => a.line - b.line) };
  }

  const problems: BuildProblem[] = [];
  const checkLines = (pieces: Piece[], line: number): boolean => {
    const isBroken = /[\r\n]/.test(plainText(pieces));
    if (isBroken) {
      problems.push({ line, id: 'lineBreak' });
    }
    return !isBroken;
  };

  const start = base === '' ? '' : serverText({ url: base, typed: true });
  const written = piecesOf(start + request.address, values).map(
    // A placeholder at the start is a base address.
    (piece, index): Piece => (piece.placeholder && index > 0 ? { ...piece, as: 'url' } : piece),
  );
  let address: Piece[] = [];
  let login: Piece[] | undefined;
  if (checkLines(written, 1)) {
    const taken = takeLogin(written);
    address = joinSlashes(taken?.address ?? []).map(encodeSpaces);
    login = taken?.login;
    if (URL.canParse(encodePieces(address))) {
      problems.push(...dotSegments(address));
    } else {
      problems.push({ line: 1, id: 'badAddress' });
    }
  }

  const headers = request.headers.map(({ name, value: template, line }): HeaderParts => {
    const value = piecesOf(template, values);
    const own = name.toLowerCase() === 'authorization' ? basicLogin(value) : undefined;
    // A login is encoded, so it can have control characters.
    if (checkLines(value, line) && !own && CONTROL_CHARACTER.test(plainText(value))) {
      problems.push({ line, id: 'badHeader' });
    }
    return own ? { name, value, login: own } : { name, value };
  });
  if (login && !headers.some(({ name }) => name.toLowerCase() === 'authorization')) {
    const value: Piece[] = [{ text: 'Basic ', as: 'raw' }, ...login];
    headers.push({ name: 'Authorization', value, login });
  }
  const [type, second] = request.headers.filter(({ name }) => /^content-type$/i.test(name));
  if (second) {
    problems.push({ line: second.line, id: 'secondContentType' });
  }

  const body = encodeBody(
    piecesOf(request.body, values),
    plainText(piecesOf(type?.value ?? '', values)),
  );
  const bodyLine = countLines(unifyLineBreaks(text)) - countLines(request.body) + 1;
  problems.push(
    ...body.backslashes.map((line) => ({ line: bodyLine + line, id: 'backslash' as const })),
  );
  if (problems.length > 0) {
    return { ok: false, problems: problems.sort((a, b) => a.line - b.line) };
  }
  return {
    ok: true,
    parts: {
      method: request.method,
      address,
      ...(login ? { addressLogin: login } : {}),
      headers,
      body: body.pieces,
    },
  };
}

export function buildRequest(
  text: string,
  values: Values,
  server: string | undefined,
): { ok: true; request: ApiRequest } | { ok: false; problems: BuildProblem[] } {
  const result = readRequest(text, values, server);
  if (!result.ok) {
    return result;
  }
  const { method, address, addressLogin = [], headers, body } = result.parts;
  const url = encodePieces(address);
  const all = [...address, ...addressLogin, ...headers.flatMap(({ value }) => value), ...body];
  // A name has only one type, see templateProblems.
  const secrets = new Map(
    all.flatMap((piece) => {
      const secret = secretOf(piece);
      return secret ? [[secret.name, secret] as const] : [];
    }),
  );
  const secretHeaders = headers.filter(({ value }) => hasSecret(value));

  const hidden = new HiddenTexts();
  hidden.addAddress(address, url);
  for (const login of [addressLogin, ...headers.map((header) => header.login ?? [])]) {
    hidden.addLogin(login);
  }
  // The other headers are sent as they are written.
  hidden.addPieces(body);
  hidden.addSecretAddresses(all);
  const hiddenHost = hiddenHostOf(address, url);
  return {
    ok: true,
    request: {
      method,
      url,
      headers: headers.map(({ name, value, login }) => [
        name,
        login ? 'Basic ' + encodeLogin(login) : encodePieces(value),
      ]),
      body: new TextEncoder().encode(encodePieces(body)),
      secretHeaders: [...new Set(secretHeaders.map(({ name }) => name.toLowerCase()))],
      secretInBody: hasSecret(body),
      secretNames: [...secrets.values()],
      hiddenValues: hidden.list,
      secretTexts: secretTexts(all, hidden.list),
      ...(hiddenHost ? { hiddenHost } : {}),
    },
  };
}

/** Scheme, host and port, without a login: "https://a.b:443" is "https://a.b". Throws if it is no address. */
export function hostOf(url: string): string {
  return new URL(url).origin;
}

/** The hidden placeholders that are a part of the host, for example of a base address. */
function hiddenHostOf(address: readonly Piece[], url: string): ApiRequest['hiddenHost'] {
  const hostEnd = HOST_PART.exec(url)?.[0].length ?? url.length;
  const hostStart = /^https?:\/\//i.exec(url)?.[0].length ?? 0;
  let end = 0;
  const sources = address.flatMap((piece) => {
    const start = end;
    end += encodePiece(piece).length;
    return secretOf(piece) && piece.placeholder && start < hostEnd && end > hostStart
      ? [piece.placeholder.source]
      : [];
  });
  return sources.length === 0
    ? undefined
    : { hostname: new URL(url).hostname, source: [...new Set(sources)].join(', ') };
}

function parse(template: string): ParsedTemplate {
  return parseTemplate(template, API_PLACEHOLDER_TYPES);
}

function piecesOf(template: string, values: Values): Piece[] {
  return toPieces(template, parse(template), values);
}

/** Broken placeholders, and names with two types: a secret must not be sent as a normal value. */
function templateProblems(text: string, server: string): BuildProblem[] {
  // The server is an extra line at the start. A placeholder never has a line break.
  const all = server.replace(/[\r\n]+/g, ' ') + '\n' + unifyLineBreaks(text);
  const parsed = parse(all);
  return [...parsed.errors, ...collectFields(parsed).errors].map(({ message, range }) => ({
    line: Math.max(1, all.slice(0, range.start).split('\n').length - 1),
    id: 'template',
    text: message,
  }));
}

function countLines(text: string): number {
  return text.split('\n').length;
}

/** "https://a.b/" as base address and "/x" as text are "https://a.b/x". */
function joinSlashes(address: Piece[]): Piece[] {
  const [base, next] = address;
  // Without a host, the path would become the host. In a query, "/" is a normal character.
  return base?.placeholder &&
    next &&
    !next.placeholder &&
    next.text.startsWith('/') &&
    /^https?:\/\/[^/\\?#][^?#]*\/$/i.test(base.text)
    ? [{ ...base, text: base.text.slice(0, -1) }, ...address.slice(1)]
    : address;
}

/** The URL parser removes "." and ".." from the path, so such a value would lead to another endpoint. */
function dotSegments(address: Piece[]): BuildProblem[] {
  let end = 0;
  const places = address.map(({ placeholder, ...piece }) => {
    const start = end;
    end += encodePiece(piece).length;
    return { source: placeholder?.source, start, end };
  });
  const url = encodePieces(address);
  const host = HOST_PART.exec(url)?.[0].length ?? 0;
  const path = /^[^?#]*/.exec(url.slice(host))?.[0] ?? '';
  return [...path.matchAll(/(?<=[/\\])(?:\.|%2e){1,2}(?![^/\\])/gi)].flatMap((match) => {
    const from = host + match.index;
    const to = from + match[0].length;
    const sources = places.flatMap((place) =>
      place.source !== undefined &&
      // An empty value counts too when it is in this part.
      (place.start === place.end
        ? place.start >= from && place.end <= to
        : place.start < to && place.end > from)
        ? [place.source]
        : [],
    );
    return sources.length === 0
      ? []
      : [{ line: 1, id: 'dotSegment' as const, text: [...new Set(sources)].join(', ') }];
  });
}

function encodeSpaces(piece: Piece): Piece {
  return piece.as === 'raw'
    ? { ...piece, text: piece.text.replace(/[\s\p{Cc}]/gu, (char) => encodeURIComponent(char)) }
    : piece;
}

/** "backslashes" has the lines of the body, from 0, with a "\" that would escape the start of a value. */
function encodeBody(
  pieces: Piece[],
  contentType: string,
): { pieces: Piece[]; backslashes: number[] } {
  const backslashes: number[] = [];
  if (FORM_TYPE.test(contentType)) {
    const encoded = pieces.map((piece): Piece =>
      piece.placeholder ? { ...piece, as: 'url' } : piece,
    );
    return { pieces: encoded, backslashes };
  }
  if (!JSON_TYPE.test(contentType)) {
    return { pieces, backslashes };
  }
  let isInString = false;
  let line = 0;
  const encoded = pieces.map((piece, index): Piece => {
    if (piece.placeholder) {
      return isInString ? { ...piece, as: 'json' } : piece;
    }
    for (const [token] of piece.text.matchAll(/\\.|"/gs)) {
      // Outside of a string, a "\" is an error in the JSON text and changes nothing.
      if (token.endsWith('"') && (token === '"' || !isInString)) {
        isInString = !isInString;
      }
    }
    line += countLines(piece.text) - 1;
    // Not a regular expression: it is slow for many "\" that are not at the end.
    let end = piece.text.length;
    while (piece.text[end - 1] === '\\') {
      end--;
    }
    if (isInString && (piece.text.length - end) % 2 === 1 && index < pieces.length - 1) {
      backslashes.push(line);
    }
    return piece;
  });
  return { pieces: encoded, backslashes };
}
