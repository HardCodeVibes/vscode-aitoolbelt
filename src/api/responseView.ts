// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a response as text for the view, and as a file.
import { headText } from './httpText';
import { type ApiResponse, JSON_TYPE, MAX_SHOWN_BYTES } from './types';

export type BodyKind = 'json' | 'xml' | 'html' | 'text' | 'binary' | 'empty';

export interface ResponseText {
  kind: BodyKind;
  /** Formatted JSON. For all other texts the same as "raw". */
  pretty: string;
  raw: string;
  /** "raw" or "pretty" has only the start, because the text is longer than MAX_SHOWN_BYTES. */
  cut: boolean;
  /** Bytes of the whole body. */
  size: number;
}

export type SaveChoice = 'all' | 'headers' | 'body';
export type Coding = 'gzip' | 'deflate' | 'br';

type Headers = readonly (readonly [string, string])[];

const CODINGS = new Map<string, Coding>([
  ['gzip', 'gzip'],
  ['x-gzip', 'gzip'],
  ['deflate', 'deflate'],
  ['br', 'br'],
]);

/** What Content-Encoding says, first one first. undefined: one is unknown, so the body stays packed. */
export function codingsOf(headers: Headers): Coding[] | undefined {
  const names = headers
    .filter(([name]) => name.toLowerCase() === 'content-encoding')
    .flatMap(([, value]) => value.toLowerCase().split(','))
    .map((name) => name.trim())
    .filter((name) => name !== '' && name !== 'identity');
  const codings = names.flatMap((name) => CODINGS.get(name) ?? []);
  return codings.length === names.length ? codings : undefined;
}

export function responseText(headers: [string, string][], body: Uint8Array): ResponseText {
  const noText = { pretty: '', raw: '', cut: false, size: body.length };
  if (body.length === 0) {
    return { kind: 'empty', ...noText };
  }
  const contentType = headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
  const kind = kindOf(contentType);
  const isCut = body.length > MAX_SHOWN_BYTES;
  const text =
    kind === 'binary' || !codingsOf(headers) ? undefined : decode(contentType, body, isCut);
  if (text === undefined) {
    return { kind: 'binary', ...noText };
  }
  const json = kind === 'json' ? formatJson(text, isCut) : undefined;
  return {
    kind,
    pretty: json?.text ?? text,
    raw: text,
    cut: isCut || json?.isCut === true,
    size: body.length,
  };
}

/** The whole body as text, also over MAX_SHOWN_BYTES. undefined: it is no text. */
export function wholeText(headers: Headers, body: Uint8Array): string | undefined {
  const contentType = headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
  return kindOf(contentType) === 'binary' || !codingsOf(headers)
    ? undefined
    : decode(contentType, body, false);
}

/** The whole body as text, only when no byte gets lost. undefined: write the bytes and not a text. */
export function exactText(headers: Headers, body: Uint8Array): string | undefined {
  const contentType = headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
  const charset = charsetOf(contentType, body) ?? 'utf-8';
  try {
    // With "ignoreBOM", the byte order mark is in the text.
    const strict = new TextDecoder(charset, { fatal: true, ignoreBOM: true }).decode(body);
    return strict.startsWith('\u{feff}') ? undefined : wholeText(headers, body);
  } catch {
    return undefined;
  }
}

export function kindOf(contentType: string): Exclude<BodyKind, 'empty'> {
  const type = mediaType(contentType);
  if (JSON_TYPE.test(type)) {
    return 'json';
  }
  if (/^(?:text\/html|application\/xhtml\+xml)$/.test(type)) {
    return 'html';
  }
  if (/[/+]xml$/.test(type)) {
    return 'xml';
  }
  return /^(?:image|audio|video|font)\//.test(type) ? 'binary' : 'text';
}

export function mediaType(contentType: string): string {
  return (contentType.split(';')[0] ?? '').trim().toLowerCase();
}

/** The body as text, or only its start. undefined: it is no text. */
function decode(contentType: string, body: Uint8Array, isCut: boolean): string | undefined {
  const charset = charsetOf(contentType, body);
  if (!charset?.startsWith('utf-16') && body.includes(0)) {
    return undefined;
  }
  const shown = isCut ? body.subarray(0, MAX_SHOWN_BYTES) : body;
  // With "stream", the decoder leaves out a character that is not complete at the end.
  const options = { stream: isCut };
  if (charset !== undefined) {
    return decodeBytes(charset, shown, options);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(shown, options);
  } catch {
    // Only a type that says "text" is read as Latin-1. All others are data.
    const isText = /^text\/|[/+](?:json|xml)$/.test(mediaType(contentType));
    return isText ? decodeBytes('iso-8859-1', shown, options) : undefined;
  }
}

/** The characters of the bytes 0x80 to 0x9f in windows-1252. A space: the byte has no character. */
const WINDOWS_1252 = '€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ';

/**
 * TextDecoder, but right for windows-1252 (also named Latin-1). Node.js 24 before 24.14 and other old
 * versions read its special characters as control characters. Then a secret with "€" was not found.
 */
export function decodeBytes(
  charset: string,
  bytes: Uint8Array,
  options?: { stream: boolean },
): string {
  const decoder = new TextDecoder(charset);
  const text = decoder.decode(bytes, options);
  return decoder.encoding === 'windows-1252'
    ? text.replace(/[\x80-\x9f]/g, (char) => {
        const right = WINDOWS_1252.charAt(char.charCodeAt(0) - 0x80);
        return right === ' ' ? char : right;
      })
    : text;
}

/** A name that TextDecoder knows. The marks at the start of a text win, like in a browser. */
export function charsetOf(contentType: string, body: Uint8Array): string | undefined {
  if (body[0] === 0xff && body[1] === 0xfe) {
    return 'utf-16le';
  }
  if (body[0] === 0xfe && body[1] === 0xff) {
    return 'utf-16be';
  }
  const name = /;\s*charset\s*=\s*"?([^\s";]+)/i.exec(contentType)?.[1];
  try {
    return name === undefined ? undefined : new TextDecoder(name).encoding;
  } catch {
    return undefined;
  }
}

/**
 * Adds spaces and line breaks between the tokens. JSON.stringify would change big numbers. undefined: it
 * is no JSON. The rest of a text that is cut is unknown, so only the order of its tokens is checked.
 */
function formatJson(
  text: string,
  isTextCut: boolean,
): { text: string; isCut: boolean } | undefined {
  if (isTextCut) {
    if (!/^\s*[{[]/.test(text)) {
      return undefined;
    }
  } else {
    try {
      JSON.parse(text);
    } catch {
      return undefined;
    }
  }
  let out = '';
  let depth = 0;
  let index = 0;
  // After a value there must be a "," or a ":" or an end. Without this check, "1 2" would be shown as "12".
  let isAfterValue = false;
  const lineBreak = () => '\n' + '  '.repeat(depth);
  // Very deep JSON gets much more spaces than text, so the limit is checked at every token.
  while (index < text.length && out.length <= MAX_SHOWN_BYTES) {
    const char = text.charAt(index);
    if (isSpace(char)) {
      index++;
    } else if (isAfterValue && !/[}\],:]/.test(char)) {
      return undefined;
    } else if (char === '{' || char === '[') {
      index = skipSpaces(text, index + 1);
      const next = text.charAt(index);
      if (next === '}' || next === ']') {
        out += char + next;
        index++;
        isAfterValue = true;
      } else {
        depth++;
        out += char + lineBreak();
      }
    } else if (char === '}' || char === ']') {
      depth = Math.max(0, depth - 1);
      out += lineBreak() + char;
      index++;
      isAfterValue = true;
    } else if (char === ',') {
      out += char + lineBreak();
      index++;
      isAfterValue = false;
    } else if (char === ':') {
      out += ': ';
      index++;
      isAfterValue = false;
    } else {
      const end = char === '"' ? endOfString(text, index) : endOfWord(text, index);
      out += text.slice(index, end);
      index = end;
      isAfterValue = true;
    }
  }
  if (out.length <= MAX_SHOWN_BYTES) {
    return { text: out, isCut: false };
  }
  // Not between the two halves of a character.
  return { text: out.slice(0, MAX_SHOWN_BYTES).replace(/\p{Cs}$/u, ''), isCut: true };
}

function isSpace(char: string): boolean {
  return char === ' ' || char === '\n' || char === '\r' || char === '\t';
}

function skipSpaces(text: string, start: number): number {
  let index = start;
  while (isSpace(text.charAt(index))) {
    index++;
  }
  return index;
}

// Not a regular expression: one string can be very long.
function endOfString(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length && text[index] !== '"') {
    index += text[index] === '\\' ? 2 : 1;
  }
  return index + 1;
}

function endOfWord(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length && !/[\s"{}[\],:]/.test(text.charAt(index))) {
    index++;
  }
  return index;
}

/** The body is saved unpacked and in one part, so the headers say this too. */
export function saveBytes(response: ApiResponse, choice: SaveChoice): Uint8Array {
  if (choice === 'body') {
    return response.body;
  }
  const head = new TextEncoder().encode(
    headText({ ...response, headers: savedHeaders(response) }) +
      (choice === 'all' ? '\r\n\r\n' : ''),
  );
  if (choice === 'headers') {
    return head;
  }
  const all = new Uint8Array(head.length + response.body.length);
  all.set(head);
  all.set(response.body, head.length);
  return all;
}

function savedHeaders({ headers, body, status }: ApiResponse): [string, string][] {
  const isUnpacked = codingsOf(headers) !== undefined;
  // These answers never have a body, so a missing length stays missing.
  let hasLength = status === 204 || status === 304;
  const saved = headers.flatMap(([name, value]): [string, string][] => {
    const lower = name.toLowerCase();
    if (lower === 'transfer-encoding' || (lower === 'content-encoding' && isUnpacked)) {
      return [];
    }
    if (lower !== 'content-length') {
      return [[name, value]];
    }
    hasLength = true;
    return [[name, String(body.length)]];
  });
  return hasLength ? saved : [...saved, ['Content-Length', String(body.length)]];
}

const EXTENSIONS: Record<string, string> = {
  'application/gzip': 'gz',
  'application/javascript': 'js',
  'application/pdf': 'pdf',
  'application/x-www-form-urlencoded': 'txt',
  'application/x-ndjson': 'ndjson',
  'application/x-yaml': 'yaml',
  'application/xhtml+xml': 'html',
  'application/yaml': 'yaml',
  'application/zip': 'zip',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/vnd.microsoft.icon': 'ico',
  'image/webp': 'webp',
  'image/x-icon': 'ico',
  'text/css': 'css',
  'text/csv': 'csv',
  'text/html': 'html',
  'text/javascript': 'js',
  'text/markdown': 'md',
  'text/tab-separated-values': 'tsv',
  'text/yaml': 'yaml',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};
/** Other writings of an extension of the list. */
const SAME_EXTENSION: Record<string, string> = { htm: 'html', jpeg: 'jpg', yml: 'yaml' };
const KNOWN_EXTENSIONS = new Set([
  ...Object.values(EXTENSIONS),
  ...Object.keys(SAME_EXTENSION),
  ...['json', 'xml', 'txt'],
]);
/** The start of names that Windows does not allow. */
const RESERVED = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?=\s*(?:\.|$))/i;
const MAX_NAME_CHARACTERS = 100;
/** File systems allow 255 bytes. */
const MAX_NAME_BYTES = 200;

/** The name of a file for the last part of the address. It is allowed on all platforms. */
export function saveName(url: string, choice: SaveChoice, contentType: string | undefined): string {
  const name = nameOf(url);
  const own = /^(.+)\.([a-z][a-z0-9]{0,9})$/i.exec(name);
  const ownExtension = own?.[2]?.toLowerCase() ?? '';
  const isKnown = KNOWN_EXTENSIONS.has(ownExtension);
  const base = isKnown ? (own?.[1] ?? name) : name;
  if (choice !== 'body') {
    return fileName(base, choice === 'all' ? 'http' : 'http-header');
  }
  const type = mediaType(contentType ?? '');
  const extension = extensionOf(type);
  const isKept =
    extension === undefined
      ? own !== null
      : (SAME_EXTENSION[ownExtension] ?? ownExtension) === extension ||
        // Many servers send all text files as text/plain.
        (type === 'text/plain' && isKnown);
  return isKept && own ? fileName(own[1] ?? '', own[2] ?? '') : fileName(base, extension ?? 'bin');
}

function extensionOf(type: string): string | undefined {
  if (JSON_TYPE.test(type)) {
    return 'json';
  }
  // Object.hasOwn: the type comes from the server and can be "constructor".
  if (Object.hasOwn(EXTENSIONS, type)) {
    return EXTENSIONS[type];
  }
  if (/[/+]xml$/.test(type)) {
    return 'xml';
  }
  return type.startsWith('text/') ? 'txt' : undefined;
}

function nameOf(url: string): string {
  const path = URL.canParse(url) ? new URL(url).pathname : '';
  const part = path.split('/').findLast((text) => text !== '') ?? '';
  let name = part;
  try {
    name = decodeURIComponent(part);
  } catch {
    // Not UTF-8: the name stays as it is in the address.
  }
  return name.replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').replace(/^[\s.]+|[\s.]+$/g, '');
}

function fileName(base: string, extension: string): string {
  const encoder = new TextEncoder();
  let bytes = encoder.encode('_.' + extension).length;
  const short: string[] = [];
  for (const char of base || 'response') {
    bytes += encoder.encode(char).length;
    if (short.length === MAX_NAME_CHARACTERS || bytes > MAX_NAME_BYTES) {
      break;
    }
    short.push(char);
  }
  return short.join('').replace(RESERVED, '_$&') + '.' + extension;
}
