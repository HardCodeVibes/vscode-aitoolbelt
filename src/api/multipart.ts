// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the form lines of a request text, and the bytes of a multipart/form-data body.
// Not for the WebView: it uses Buffer.
import { API_PLACEHOLDER_TYPES, parseTemplate } from '../prompts/template';
import { unifyLineBreaks } from './httpText';

const EMPTY_LINE = /^[ \t]*$/;
const PART_TYPE = /;type=([\w.+-]+\/[\w.+-]+)$/;

const OTHER_MEDIA_TYPE = 'application/octet-stream';
const MEDIA_TYPES = new Map([
  ['7z', 'application/x-7z-compressed'],
  ['aac', 'audio/aac'],
  ['avif', 'image/avif'],
  ['bmp', 'image/bmp'],
  ['css', 'text/css'],
  ['csv', 'text/csv'],
  ['doc', 'application/msword'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['flac', 'audio/flac'],
  ['gif', 'image/gif'],
  ['gz', 'application/gzip'],
  ['heic', 'image/heic'],
  ['htm', 'text/html'],
  ['html', 'text/html'],
  ['ico', 'image/x-icon'],
  ['jpeg', 'image/jpeg'],
  ['jpg', 'image/jpeg'],
  ['js', 'text/javascript'],
  ['json', 'application/json'],
  ['m4a', 'audio/mp4'],
  ['md', 'text/markdown'],
  ['mov', 'video/quicktime'],
  ['mp3', 'audio/mpeg'],
  ['mp4', 'video/mp4'],
  ['ogg', 'audio/ogg'],
  ['pdf', 'application/pdf'],
  ['png', 'image/png'],
  ['ppt', 'application/vnd.ms-powerpoint'],
  ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['svg', 'image/svg+xml'],
  ['tar', 'application/x-tar'],
  ['tif', 'image/tiff'],
  ['tiff', 'image/tiff'],
  ['txt', 'text/plain'],
  ['wav', 'audio/wav'],
  ['webm', 'video/webm'],
  ['webp', 'image/webp'],
  ['xls', 'application/vnd.ms-excel'],
  ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['xml', 'application/xml'],
  ['yaml', 'application/yaml'],
  ['yml', 'application/yaml'],
  ['zip', 'application/zip'],
]);

export { hasFormLines } from './types';

/** The text of a line would end with a type, so it cannot be only a value. */
export function endsWithPartType(text: string): boolean {
  return PART_TYPE.test(text.trimEnd());
}

/** A type that a line can have: a full one, without parameters. */
export function isPartType(text: string): boolean {
  return PART_TYPE.exec(';type=' + text)?.[1] === text;
}

/** false: no line can have this name. */
export function isFormName(name: string): boolean {
  return /^[^=\r\n]+$/.test(name);
}

export interface FormLine {
  /** From 0, in the body. */
  line: number;
  /** Without the escape "$${". */
  name: string;
  /** Text of a template. */
  value: string;
  type?: string;
}

export type FormLineProblem = { line: number; id: 'formLine' | 'formName' };

export function readFormLines(body: string): { lines: FormLine[]; problems: FormLineProblem[] } {
  const lines: FormLine[] = [];
  const problems: FormLineProblem[] = [];
  unifyLineBreaks(body)
    .split('\n')
    .forEach((text, line) => {
      if (EMPTY_LINE.test(text)) {
        return;
      }
      const split = text.indexOf('=');
      if (split < 0) {
        problems.push({ line, id: 'formLine' });
      } else if (split === 0 || hasPlaceholderBefore(text, split)) {
        problems.push({ line, id: 'formName' });
      } else {
        const name = text.slice(0, split).replaceAll('$${', '${');
        lines.push({ line, name, ...valueAndType(text.slice(split + 1)) });
      }
    });
  return { lines, problems };
}

/** The whole line is parsed: the first "=" can be inside of a placeholder. */
function hasPlaceholderBefore(text: string, end: number): boolean {
  return parseTemplate(text, API_PLACEHOLDER_TYPES).placeholders.some(
    ({ range }) => range.start < end,
  );
}

function valueAndType(text: string): { value: string; type?: string } {
  // Spaces at the end are a part of a value without a type.
  const trimmed = text.trimEnd();
  const match = PART_TYPE.exec(trimmed);
  return match?.[1] ? { value: trimmed.slice(0, match.index), type: match[1] } : { value: text };
}

export interface SentPart {
  name: string;
  type?: string;
  fileName?: string;
  bytes: Uint8Array;
}

export function newBoundary(
  parts: readonly SentPart[],
  random: () => string = () => globalThis.crypto.randomUUID().replaceAll('-', ''),
): string {
  for (;;) {
    const boundary = '----AIToolBelt' + random();
    const isUsed = parts.some(
      ({ name, type, fileName, bytes }) =>
        [name, type, fileName].some((text) => text?.includes(boundary)) ||
        Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(boundary),
    );
    if (!isUsed) {
      return boundary;
    }
  }
}

export function encodeForm(parts: readonly SentPart[], boundary: string): Uint8Array {
  const encoder = new TextEncoder();
  const lineBreak = encoder.encode('\r\n');
  const chunks = parts.flatMap(({ name, type, fileName, bytes }) => {
    const file = fileName === undefined ? '' : `; filename="${quoted(fileName)}"`;
    const head = [
      `--${boundary}`,
      `Content-Disposition: form-data; name="${quoted(name)}"${file}`,
      ...(type === undefined ? [] : [`Content-Type: ${type}`]),
      '',
      '',
    ].join('\r\n');
    return [encoder.encode(head), bytes, lineBreak];
  });
  chunks.push(encoder.encode(`--${boundary}--\r\n`));

  const body = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
}

/** Like browsers do it: the text cannot end the quotes or the line. */
export function quoted(text: string): string {
  return text.replace(/["\r\n]/g, (char) => encodeURIComponent(char));
}

/** From the extension, else "application/octet-stream". */
export function mediaTypeOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  const extension = dot < 0 ? '' : fileName.slice(dot + 1).toLowerCase();
  return MEDIA_TYPES.get(extension) ?? OTHER_MEDIA_TYPE;
}
