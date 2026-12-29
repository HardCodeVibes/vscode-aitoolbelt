// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the body of a request. It is a text, a form (multipart/form-data) or one file. The bytes of the
// files come from the caller.
import { MAX_BODY_BYTES } from '../prompts/resolver';
import { FORM_TYPE } from './fill';
import {
  encodeForm,
  type FormLineProblem,
  hasFormLines,
  mediaTypeOf,
  newBoundary,
  readFormLines,
  type SentPart,
} from './multipart';
import { encodePieces, type Piece } from './pieces';
import { JSON_TYPE } from './types';

const MULTIPART = /^multipart\//i;

export interface FormPart {
  name: string;
  /** Only when it is written. */
  type?: string;
  /** Encoded for the type of the part. [] for a file. */
  value: Piece[];
  /** The name of the "upload" field. */
  upload?: string;
}

/** Only one of the three has content. */
export interface BodyParts {
  body: Piece[];
  form?: FormPart[];
  /** The name of the "upload" field that is the body. */
  bodyUpload?: string;
}

/**
 * - backslash: a single "\" in a JSON string is right before a placeholder.
 * - uploadPlace: an "upload" placeholder is not the whole value of a form field or the whole body.
 */
export type BodyProblem = FormLineProblem | { line: number; id: 'backslash' | 'uploadPlace' };

export interface FileContent {
  /** Without folders. */
  fileName: string;
  bytes: Uint8Array;
}

/** A part as it is sent. "type" is there only when it is written in the text. */
export interface ShownPart {
  name: string;
  type?: string;
  value: string | { fileName: string; size: number };
}

/** The lines of the problems are lines of the body, from 0. "toPieces" fills in the values of a template. */
export function readBody(
  text: string,
  contentType: string,
  toPieces: (template: string) => Piece[],
): { parts: BodyParts; problems: BodyProblem[] } {
  if (hasFormLines(contentType)) {
    return readForm(text, toPieces);
  }
  const pieces = toPieces(text);
  const bodyUpload = onlyUpload(pieces);
  if (
    bodyUpload !== undefined &&
    ![FORM_TYPE, JSON_TYPE, MULTIPART].some((type) => type.test(contentType))
  ) {
    return { parts: { body: [], bodyUpload }, problems: [] };
  }
  const { pieces: body, backslashes } = encodeBody(pieces, contentType);
  return {
    parts: { body },
    problems: [
      ...uploadLines(pieces).map((line) => ({ line, id: 'uploadPlace' as const })),
      ...backslashes.map((line) => ({ line, id: 'backslash' as const })),
    ],
  };
}

function readForm(
  text: string,
  toPieces: (template: string) => Piece[],
): { parts: BodyParts; problems: BodyProblem[] } {
  const { lines, problems: lineProblems } = readFormLines(text);
  const problems: BodyProblem[] = [...lineProblems];
  const form = lines.map(({ line, name, value: template, type }): FormPart => {
    const part = { name, ...(type === undefined ? {} : { type }) };
    const written = toPieces(template);
    const upload = onlyUpload(written);
    if (upload !== undefined) {
      return { ...part, value: [], upload };
    }
    if (written.some(isUpload)) {
      problems.push({ line, id: 'uploadPlace' });
    }
    const { pieces, backslashes } = encodeBody(written, type ?? '');
    problems.push(...backslashes.map(() => ({ line, id: 'backslash' as const })));
    return { ...part, value: pieces };
  });
  // Without a line there is no form: nothing is sent, and the header stays as it is written.
  return { parts: { body: [], ...(form.length > 0 ? { form } : {}) }, problems };
}

export function isUpload({ placeholder }: Piece): boolean {
  return placeholder?.type === 'upload';
}

/** The name of the field, when there is nothing else in the text. Spaces do not count: nobody sees them. */
function onlyUpload(pieces: readonly Piece[]): string | undefined {
  const [piece, second] = pieces.filter(
    ({ text, placeholder }) => placeholder ?? text.trim() !== '',
  );
  return piece && !second && isUpload(piece) ? piece.placeholder?.name : undefined;
}

/** From 0, each line once. The line breaks of values do not count. */
function uploadLines(pieces: readonly Piece[]): number[] {
  const lines = new Set<number>();
  let line = 0;
  for (const piece of pieces) {
    if (isUpload(piece)) {
      lines.add(line);
    } else if (!piece.placeholder) {
      line += countLines(piece.text) - 1;
    }
  }
  return [...lines];
}

/** The pieces of all texts in the body. A file has none. */
export function bodyPieces({ body, form = [] }: BodyParts): Piece[] {
  return [...body, ...form.flatMap(({ value }) => value)];
}

export interface FinishedBody {
  body: Uint8Array;
  form?: ShownPart[];
  bodyFile?: { fileName: string; size: number };
  /** Only for a form. The Content-Type header needs it. */
  boundary?: string;
}

/** undefined: a form or a file is larger than MAX_BODY_BYTES. */
export function finishBody(
  { body, form, bodyUpload }: BodyParts,
  values: Readonly<Record<string, string>>,
  files: ReadonlyMap<string, FileContent>,
): FinishedBody | undefined {
  const encoder = new TextEncoder();
  let finished: FinishedBody;
  if (form) {
    const sent: SentPart[] = [];
    const shown: ShownPart[] = [];
    for (const { name, type, value, upload } of form) {
      const written = { name, ...(type === undefined ? {} : { type }) };
      if (upload === undefined) {
        const text = encodePieces(value);
        sent.push({ ...written, bytes: encoder.encode(text) });
        shown.push({ ...written, value: text });
        continue;
      }
      const file = fileOf(upload, values, files);
      if (file) {
        const { fileName, bytes } = file;
        sent.push({ name, type: type ?? mediaTypeOf(fileName), fileName, bytes });
        shown.push({ ...written, value: { fileName, size: bytes.length } });
      }
    }
    // No file is chosen for any part. This is like a form without lines.
    if (sent.length === 0) {
      return { body: new Uint8Array() };
    }
    // Before the bytes are searched and copied. The lines between the parts are not in this sum.
    if (sent.reduce((size, { bytes }) => size + bytes.length, 0) > MAX_BODY_BYTES) {
      return undefined;
    }
    const boundary = newBoundary(sent);
    finished = { body: encodeForm(sent, boundary), form: shown, boundary };
  } else if (bodyUpload !== undefined) {
    const file = fileOf(bodyUpload, values, files);
    finished = file
      ? { body: file.bytes, bodyFile: { fileName: file.fileName, size: file.bytes.length } }
      : { body: new Uint8Array() };
  } else {
    return { body: encoder.encode(encodePieces(body)) };
  }
  return finished.body.length > MAX_BODY_BYTES ? undefined : finished;
}

/** undefined: no file is chosen. */
function fileOf(
  name: string,
  values: Readonly<Record<string, string>>,
  files: ReadonlyMap<string, FileContent>,
): FileContent | undefined {
  if (!Object.hasOwn(values, name) || values[name] === '') {
    return undefined;
  }
  const file = files.get(name);
  if (!file) {
    throw new Error('The file of the field "' + name + '" was not read.');
  }
  return file;
}

export function countLines(text: string): number {
  return text.split('\n').length;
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
