// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: reads the text of an HTTP request, and writes the head of a response.

export interface HttpRequestText {
  /** Capital letters. */
  method: string;
  address: string;
  /** The line is a line of the whole text. The first one is 1. */
  headers: { name: string; value: string; line: number }[];
  body: string;
}

export interface HttpTextProblem {
  line: number;
  id: 'noAddress' | 'badMethod' | 'badHeader';
}

/** The characters that HTTP allows in a method and in the name of a header or a cookie. */
export const TOKEN = /^[!#$%&'*+.^_`|~\w-]+$/;
/** The first line has no method. */
const STARTS_WITH_ADDRESS = /^(?:\/|\$\{|\S*:\/\/)/;

export function unifyLineBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Line 1 is "METHOD address", then come headers, an empty line and the body. */
export function parseHttpText(text: string): {
  request: HttpRequestText;
  problems: HttpTextProblem[];
} {
  const [first = '', ...lines] = unifyLineBreaks(text).split('\n');
  const problems: HttpTextProblem[] = [];
  const { method, address } = readFirstLine(first);
  if (address === '') {
    problems.push({ line: 1, id: 'noAddress' });
  } else if (!TOKEN.test(method)) {
    problems.push({ line: 1, id: 'badMethod' });
  }

  const empty = lines.findIndex((line) => line.trim() === '');
  const headers: HttpRequestText['headers'] = [];
  for (const [index, line] of (empty < 0 ? lines : lines.slice(0, empty)).entries()) {
    const colon = line.indexOf(':');
    const name = line.slice(0, Math.max(colon, 0));
    if (TOKEN.test(name)) {
      headers.push({ name, value: line.slice(colon + 1).trim(), line: index + 2 });
    } else {
      problems.push({ line: index + 2, id: 'badHeader' });
    }
  }
  const body = empty < 0 ? '' : lines.slice(empty + 1).join('\n');
  return { request: { method, address, headers, body }, problems };
}

function readFirstLine(line: string): { method: string; address: string } {
  const text = line.trim().replace(/(?:^|\s+)HTTP\/\d+(?:\.\d+)?$/i, '');
  if (STARTS_WITH_ADDRESS.test(text)) {
    return { method: 'GET', address: text };
  }
  const [method = '', address] = text.split(/\s+(.*)/s, 2);
  if (address !== undefined) {
    return { method: method.toUpperCase(), address };
  }
  // One word is a method without an address, or an address like "a.b/x".
  return /^[a-z]*$/i.test(method)
    ? { method: method.toUpperCase() || 'GET', address: '' }
    : { method: 'GET', address: method };
}

/** The head of a response as in HTTP, without the line break after the last header. */
export function headText(response: {
  httpVersion: string;
  status: number;
  statusText: string;
  headers: [string, string][];
}): string {
  const { httpVersion, status, statusText, headers } = response;
  return [
    'HTTP/' + httpVersion + ' ' + String(status) + ' ' + statusText,
    ...headers.map(([name, value]) => name + ': ' + value),
  ].join('\r\n');
}
