// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a checked request as parts for "Copy As". The parts know nothing about a tool or a language. A
// value of a "secret", "dotenv" or "env" placeholder is never in them, only the name of its variable.
import { encodeLogin, splitLogin } from '../basicAuth';
import type { RequestParts } from '../build';
import { mediaTypeOf } from '../multipart';
import { encodePiece, hasSecret, type Piece, type PieceEncoding, secretOf } from '../pieces';
import { bodyPieces } from '../requestBody';

/** A secret never comes as a value, only as a name. "as" says how the copied code must encode it. */
export interface SecretPart {
  /** Only A-Z, a-z, 0-9 and "_", and no digit at the start. */
  secret: string;
  as: PieceEncoding;
  /** Only for cURL: the value is inside of the quotes of a form part, so it needs their escapes. */
  inQuotes?: true;
}

/** A text is finished: it is encoded for its place in the request, but not for a language. */
export type Part = string | SecretPart;

export interface CopyHeader {
  name: string;
  value: Part[];
}

/** A basic login. The request needs "Basic " and the Base64 text of its UTF-8 bytes. */
export interface CopyLogin {
  /** "user:password". */
  text: Part[];
  /** Not there: the ":" is in a secret. */
  split?: { user: Part[]; password: Part[] };
}

export interface CopyFormPart {
  name: string;
  /** Always there for a file. */
  type?: string;
  /** [] for a file. */
  value: Part[];
  /** The path of the file, with "/". */
  path?: string;
}

export interface CopyRequest {
  method: string;
  /** Without a "#" part. Without secrets it is as the URL parser writes it. */
  address: Part[];
  /** Each name is there once. Without Content-Length and Transfer-Encoding: the tools write them. */
  headers: CopyHeader[];
  /** Not in the headers. */
  login?: CopyLogin;
  /**
   * The variable with the base address, when its value has a login that must be sent. A tool that does
   * not take a login from an address calls withoutAddressLogin.
   */
  addressLogin?: string;
  /** Only one of body, form and bodyPath has content. */
  body: Part[];
  /** Never empty. Then there is no Content-Type header: the tool writes it. */
  form?: CopyFormPart[];
  /** The path of the file that is the body, with "/". */
  bodyPath?: string;
  /** For comments. Only letters, digits, "_", spaces, "." and "-": they have no meaning in any shell. */
  notes: string[];
}

/** Headers that only the program that sends can know. */
const SENDER_HEADERS = new Set(['content-length', 'transfer-encoding']);

const PATHS_NOTE = 'Paths of files start at the folder of the OpenAPI file.';

/** "pathOf" gives the path for the name of an "upload" field. undefined: no file is chosen. */
export function toCopyRequest(
  parts: RequestParts,
  pathOf: (field: string) => string | undefined = () => undefined,
): CopyRequest {
  const { names, changed } = variableNames(parts);
  const convert = (pieces: readonly Piece[]): Part[] =>
    joinParts(
      pieces.map((piece) => {
        const secret = secretOf(piece);
        return secret
          ? { secret: names.get(secret.name) ?? '', as: piece.as }
          : encodePiece(piece).toWellFormed();
      }),
    );
  const notes: string[] = [];
  const request: CopyRequest = {
    method: parts.method,
    address: normalAddress(convert(parts.address)),
    headers: [],
    body: convert(parts.body),
    notes,
  };
  const form = (parts.form ?? []).flatMap(({ name, type, value, upload }): CopyFormPart[] => {
    const part = { name: name.toWellFormed(), ...(type === undefined ? {} : { type }) };
    if (upload === undefined) {
      return [{ ...part, value: convert(value) }];
    }
    const path = pathOf(upload);
    return path === undefined
      ? []
      : [{ ...part, type: type ?? mediaTypeOf(path), value: [], path: plainPath(path) }];
  });
  if (form.length > 0) {
    request.form = form;
  }
  const bodyPath = parts.bodyUpload === undefined ? undefined : pathOf(parts.bodyUpload);
  if (bodyPath !== undefined) {
    request.bodyPath = plainPath(bodyPath);
  }
  if (bodyPath !== undefined || form.some(({ path }) => path !== undefined)) {
    notes.push(PATHS_NOTE);
  }

  const [base] = parts.address;
  const baseName = base && secretOf(base) ? names.get(base.placeholder?.name ?? '') : undefined;
  if (base?.placeholder?.value.endsWith('/') && !base.text.endsWith('/') && baseName) {
    notes.push(baseName + ' must hold the address without a slash at its end.');
  }

  const isLogin = ({ name }: { name: string }): boolean => name.toLowerCase() === 'authorization';
  const isOnlyLogin = parts.headers.filter(isLogin).length === 1;
  const { addressLogin } = parts;
  const isInBase = addressLogin?.some((piece) => isPart(piece)) ?? false;
  if (addressLogin && isInBase) {
    const isSent = parts.headers.some(({ login }) => login === addressLogin);
    const isWhole = addressLogin.every(
      (piece) => piece.placeholder?.name === base?.placeholder?.name || piece.text === ':',
    );
    const name = names.get(addressLogin.find(isPart)?.placeholder?.name ?? '') ?? '';
    if (isSent && isWhole) {
      request.addressLogin = name;
    } else {
      notes.push(...addressLoginNotes(name, isSent));
    }
  }
  for (const { name, value, login } of parts.headers) {
    if (SENDER_HEADERS.has(name.toLowerCase()) || (login === addressLogin && isInBase)) {
      continue;
    }
    if (request.form && name.toLowerCase() === 'content-type') {
      continue;
    }
    if (login && isOnlyLogin && hasFixedScheme(value)) {
      request.login = toLogin(login, convert);
      continue;
    }
    if (login) {
      notes.push('The header Authorization must hold the word Basic and the login as Base64.');
    }
    addHeader(request.headers, name, convert(value));
  }
  for (const secret of new Set([
    ...secretsOf(request),
    ...(request.addressLogin ? [request.addressLogin] : []),
  ])) {
    const original = changed.get(secret);
    if (original !== undefined) {
      const isSimple = /^[\w.-]+$/.test(original);
      const other = isSimple ? ' is ' + original + '.' : ' has other characters.';
      notes.push(secret + ' must be set. In the request its name' + other);
    }
  }
  return request;
}

/**
 * "-" is the standard input for some tools, "~" the home folder, and "data:" an address. With "./"
 * before it, a path is always a file.
 */
function plainPath(path: string): string {
  const isPlain = /^(?:\/|[a-z]:\/|[\p{L}\p{N}._][^:]*$)/iu.test(path);
  return isPlain ? path : './' + path;
}

/** The name of the file, without its folders. */
export function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function hasBody({ body, form, bodyPath }: CopyRequest): boolean {
  return body.length > 0 || form !== undefined || bodyPath !== undefined;
}

/** Without a path in the code, its note has no meaning. */
export function withoutBody(request: CopyRequest, ...notes: string[]): CopyRequest {
  const kept = request.notes.filter((note) => note !== PATHS_NOTE);
  const result: CopyRequest = { ...request, body: [], notes: [...kept, ...notes] };
  delete result.form;
  delete result.bodyPath;
  return result;
}

/** For tools without forms: no body, and a note. */
export function withoutForm(request: CopyRequest): CopyRequest {
  return request.form
    ? withoutBody(
        request,
        'This tool has no simple way to send a form with files. Use cURL or Python.',
      )
    : request;
}

/** For tools that send each text with a type as a file. */
export function blobNotes({ form = [] }: CopyRequest): string[] {
  return form.some(({ type, path }) => type !== undefined && path === undefined)
    ? ['A text with a type is sent as a file with the name blob.']
    : [];
}

/** All variables, in the order of the request. */
export function secretsOf(request: CopyRequest): string[] {
  const all = allParts(request).flatMap((part) => (typeof part === 'string' ? [] : [part.secret]));
  return [...new Set(all)];
}

/** For tools that ignore a login in an address, or refuse it. */
export function withoutAddressLogin(request: CopyRequest): CopyRequest {
  const { addressLogin, ...others } = request;
  return addressLogin === undefined
    ? request
    : { ...others, notes: [...request.notes, ...addressLoginNotes(addressLogin, true)] };
}

/** For tools that cannot encode a value: the variables must hold the encoded values. */
export function withoutEncoding(request: CopyRequest): CopyRequest {
  const used = new Set(secretsOf(request));
  const raw = new Set(
    allParts(request).flatMap((part) =>
      typeof part !== 'string' && part.as === 'raw' ? [part.secret] : [],
    ),
  );
  const byKey = new Map<string, string>();
  const notes: string[] = [];
  const mapped = mapSecrets(request, ({ secret, as }) => {
    if (as === 'raw') {
      return { secret, as };
    }
    const key = as + ' ' + secret;
    let name = byKey.get(key);
    if (name === undefined) {
      const isShared = raw.has(secret) || byKey.has((as === 'url' ? 'json ' : 'url ') + secret);
      name = isShared ? freeName(secret + '_' + as, (other) => hasName(used, other)) : secret;
      used.add(name);
      byKey.set(key, name);
      const value = isShared ? 'the value of ' + secret : 'the value';
      notes.push(
        as === 'url'
          ? name + ' must hold ' + value + ' with percent encoding.'
          : name + ' must hold ' + value + ' with the escapes of a JSON text.',
      );
    }
    return { secret: name, as: 'raw' };
  });
  return { ...mapped, notes: [...request.notes, ...notes] };
}

/** For languages where a secret is a name in the code: it must not be a name that the code needs. */
export function withoutNames(request: CopyRequest, reserved: ReadonlySet<string>): CopyRequest {
  const secrets = secretsOf(request);
  const used = new Set(secrets);
  const kept = new Set<string>();
  const names = new Map<string, string>();
  for (const secret of secrets) {
    // Kotlin has the same getter for "token" and "Token".
    if (reserved.has(secret) || hasName(kept, secret)) {
      const name = freeName(secret + '_2', (other) => hasName(used, other) || reserved.has(other));
      used.add(name);
      names.set(secret, name);
    } else {
      kept.add(secret);
    }
  }
  const renamed = mapSecrets(request, ({ secret, as }) => ({
    secret: names.get(secret) ?? secret,
    as,
  }));
  // Some comments start with the name of a variable.
  const notes = request.notes.map((note) =>
    note.replace(/^\w+(?= must (?:hold|be set))/, (name) => names.get(name) ?? name),
  );
  return { ...renamed, notes };
}

/** The text, when it has no secret. */
export function fixedText(parts: readonly Part[]): string | undefined {
  return parts.every((part) => typeof part === 'string') ? parts.join('') : undefined;
}

/** The value of the header for a login without a secret. */
export function fixedLogin(login: CopyLogin): string | undefined {
  const text = fixedText(login.text);
  return text === undefined ? undefined : 'Basic ' + encodeLogin([{ text, as: 'raw' }]);
}

/** Takes a header out of the list. */
export function takeHeader(
  headers: readonly CopyHeader[],
  name: string,
): { value: Part[] | undefined; others: CopyHeader[] } {
  const isIt = (header: CopyHeader): boolean => header.name.toLowerCase() === name;
  return {
    value: headers.find(isIt)?.value,
    others: headers.filter((header) => !isIt(header)),
  };
}

/** Joins texts that are side by side. An empty text is left out. */
export function joinParts(parts: readonly Part[]): Part[] {
  const joined: Part[] = [];
  for (const part of parts) {
    const last = joined.at(-1);
    if (typeof part === 'string' && typeof last === 'string') {
      joined[joined.length - 1] = last + part;
    } else if (part !== '') {
      joined.push(part);
    }
  }
  return joined;
}

/** The value of the piece was split, so the name of its variable would stand for too much. */
function isPart(piece: Piece): boolean {
  return secretOf(piece) !== undefined && piece.text !== piece.placeholder?.value;
}

function addressLoginNotes(name: string, isSent: boolean): string[] {
  return [
    name + ' must hold the address without a login.',
    ...(isSent ? ['Send the login in a header Authorization.'] : []),
  ];
}

/** False: a secret holds the word "Basic", so the login cannot be split from it. */
function hasFixedScheme(value: readonly Piece[]): boolean {
  const end = value.findIndex((piece) => secretOf(piece) !== undefined);
  const start = (end < 0 ? value : value.slice(0, end)).map(({ text }) => text).join('');
  return /^basic[ \t]/i.test(start);
}

function toLogin(
  login: readonly Piece[],
  convert: (pieces: readonly Piece[]) => Part[],
): CopyLogin {
  // A normal value is copied, so its ":" can split the login too.
  const known = login.map((piece): Piece =>
    hasSecret([piece]) ? piece : { text: piece.text, as: 'raw' },
  );
  const split = splitLogin(known);
  return {
    text: convert(known),
    ...(split ? { split: { user: convert(split.user), password: convert(split.password) } } : {}),
  };
}

/** The same header a second time becomes one with both values. HTTP reads this the same way. */
function addHeader(headers: CopyHeader[], name: string, value: Part[]): void {
  const known = headers.find((header) => header.name.toLowerCase() === name.toLowerCase());
  if (known) {
    const separator = name.toLowerCase() === 'cookie' ? '; ' : ', ';
    known.value = joinParts([...known.value, separator, ...value]);
  } else {
    headers.push({ name, value });
  }
}

/** All parts that are sent. */
export function allParts({ address, headers, login, body, form = [] }: CopyRequest): Part[] {
  return [
    ...address,
    ...headers.flatMap(({ value }) => value),
    ...(login?.text ?? []),
    ...body,
    ...form.flatMap(({ value }) => value),
  ];
}

/** The same request with other parts. */
export function mapParts(request: CopyRequest, map: (part: Part) => Part): CopyRequest {
  const change = (parts: Part[]): Part[] => joinParts(parts.map(map));
  const { login, form } = request;
  return {
    ...request,
    address: change(request.address),
    headers: request.headers.map(({ name, value }) => ({ name, value: change(value) })),
    ...(login ? { login: mapLogin(login, change) } : {}),
    body: change(request.body),
    ...(form ? { form: form.map((part) => ({ ...part, value: change(part.value) })) } : {}),
  };
}

function mapLogin({ text, split }: CopyLogin, change: (parts: Part[]) => Part[]): CopyLogin {
  return {
    text: change(text),
    ...(split ? { split: { user: change(split.user), password: change(split.password) } } : {}),
  };
}

function mapSecrets(request: CopyRequest, map: (part: SecretPart) => SecretPart): CopyRequest {
  return mapParts(request, (part) => (typeof part === 'string' ? part : map(part)));
}

/** On Windows, "token" and "TOKEN" are the same variable. */
function hasName(names: ReadonlySet<string>, name: string): boolean {
  return [...names].some((one) => one.toLowerCase() === name.toLowerCase());
}

/**
 * The variable of each hidden placeholder. "changed" has the variables of the environment and of .env
 * files that need another name, with their own name.
 */
function variableNames(parts: RequestParts): {
  names: Map<string, string>;
  changed: Map<string, string>;
} {
  const pieces = [
    ...parts.address,
    ...(parts.addressLogin ?? []),
    ...parts.headers.flatMap(({ value }) => value),
    ...bodyPieces(parts),
  ].filter((piece) => secretOf(piece));
  const names = new Map<string, string>();
  const changed = new Map<string, string>();
  const used = new Set<string>();
  // Two placeholders can read the same variable of the environment.
  const byVariable = new Map<string, string>();
  // Names that need no change come first, so "a-b" does not take the name "a_b" of another variable.
  // Of these, the variables of the environment are there already, so they keep their names.
  const order = ({ placeholder }: Piece): number => {
    const { type, argument, name = '' } = placeholder ?? {};
    const variable = (type === 'env' && argument) || name;
    return (toVariable(variable) === variable ? 0 : 2) + (type === 'env' ? 0 : 1);
  };
  for (const { placeholder } of pieces.toSorted((a, b) => order(a) - order(b))) {
    if (!placeholder || names.has(placeholder.name)) {
      continue;
    }
    const { type, argument, name } = placeholder;
    const variable = type === 'env' ? (argument ?? '') || name : undefined;
    let free = variable === undefined ? undefined : byVariable.get(variable);
    if (free === undefined) {
      free = freeName(toVariable(variable ?? name), (other) =>
        // Two names of the environment that differ only in capital letters are really two variables.
        variable === other ? used.has(other) : hasName(used, other),
      );
      used.add(free);
      if (type !== 'secret' && free !== (variable ?? name)) {
        changed.set(free, variable ?? name);
      }
      if (variable !== undefined) {
        byVariable.set(variable, free);
      }
    }
    names.set(name, free);
  }
  return { names, changed };
}

function toVariable(name: string): string {
  const text = name.replace(/\W/g, '_');
  // "$_" has another meaning in shells, and Kotlin refuses names that only have "_".
  if (/^_*$/.test(text)) {
    return 'value';
  }
  return /^\d/.test(text) ? '_' + text : text;
}

/** "a", "a_2", "a_3" and so on. */
function freeName(name: string, isUsed: (name: string) => boolean): string {
  let free = name;
  for (let count = 2; isUsed(free); count++) {
    free = name + '_' + String(count);
  }
  return free;
}

/**
 * The address as the URL parser writes it: tools do not agree about "ü", "\" or spaces in an address.
 * Each secret is replaced by a word for this time.
 */
function normalAddress(parts: Part[]): Part[] {
  const [first, ...others] = parts;
  const hasBase = typeof first === 'object' && first.as === 'raw';
  const rest = hasBase ? others : parts;
  const all = rest.map((part) => (typeof part === 'string' ? part : '')).join('');
  let word = 'zz';
  while (all.toLowerCase().includes(word)) {
    word += 'z';
  }
  const secrets: SecretPart[] = [];
  const text = rest
    .map((part) => (typeof part === 'string' ? part : word + String(secrets.push(part) - 1) + 'q'))
    .join('')
    .replace(/#.*/s, '');
  const pattern = new RegExp(word + '(\\d+)q');
  const parsed = hasBase ? parseTail(text) : parseAddress(text);
  const count = (value: string): number => value.split(pattern).length;
  const result =
    parsed !== undefined && count(parsed) === count(text)
      ? parsed
      : text.replace(/[^\x21-\x7e]+|["<>`^{|}]/g, (part) => encodeURIComponent(part));
  const pieces = result
    .split(pattern)
    .map((part, index): Part => (index % 2 === 0 ? part : (secrets[Number(part)] ?? '')));
  return joinParts(hasBase ? [first, ...pieces] : pieces);
}

function parseAddress(text: string): string | undefined {
  return URL.canParse(text) ? new URL(text).href : undefined;
}

/** The text after a base address. undefined: ".." would go into the path of the base address. */
function parseTail(text: string): string | undefined {
  const path = text.replace(/\?.*/s, '');
  if (/(?:^|[/\\])(?:\.|%2e){1,2}(?![^/\\])/i.test(path)) {
    return undefined;
  }
  const isPath = /^[/\\]/.test(text);
  const url = 'http://a' + (isPath ? '' : '/') + text;
  if (!URL.canParse(url)) {
    return undefined;
  }
  const { pathname, search } = new URL(url);
  return (pathname + search).slice(isPath ? 0 : 1);
}
