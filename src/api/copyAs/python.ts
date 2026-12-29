// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as Python code for the package "requests".
import { hasOnlyAscii, withStrictAddress } from './code';
import {
  allParts,
  type CopyFormPart,
  type CopyLogin,
  type CopyRequest,
  fileNameOf,
  fixedText,
  type Part,
  type SecretPart,
} from './parts';

export function pythonCode(copied: CopyRequest): string {
  // With a single "%" in the address, "requests" escapes the "%" of all other escapes again.
  const request = withStrictAddress(copied);
  const { method, address, headers, login, body, form, bodyPath, notes } = request;
  const args = [pyText(method), expression(address)];
  if (headers.length > 0) {
    const lines = headers.map(
      ({ name, value }) => '        ' + pyText(name) + ': ' + headerValue(value) + ',\n',
    );
    args.push('headers={\n' + lines.join('') + '    }');
  }
  if (login) {
    args.push('auth=' + loginValue(login));
  }
  if (body.length > 0) {
    args.push('data=' + bytes(body));
  }
  if (form) {
    args.push('files=[\n' + form.map(formEntry).join('') + '    ]');
  }
  if (bodyPath !== undefined) {
    args.push('data=' + openFile(bodyPath));
  }
  const all = allParts(request);
  const encodings = new Set(all.map((part) => (typeof part === 'string' ? undefined : part.as)));
  const imports = [
    ...(encodings.has('json') ? ['import json\n'] : []),
    ...(all.some((part) => typeof part !== 'string') ? ['import os\n'] : []),
    ...(encodings.has('url') ? ['from urllib.parse import quote\n'] : []),
  ];
  return (
    notes.map((note) => '# ' + note + '\n').join('') +
    imports.join('') +
    (imports.length > 0 ? '\n' : '') +
    'import requests\n\n' +
    'response = requests.request(\n' +
    args.map((arg) => '    ' + arg + ',\n').join('') +
    ')\nprint(response.status_code, response.text)\n'
  );
}

/** The name of the file is None for a text. */
function formEntry({ name, type, value, path }: CopyFormPart): string {
  const content = [
    ...(path === undefined
      ? ['None', expression(value)]
      : [pyText(fileNameOf(path)), openFile(path)]),
    ...(type === undefined ? [] : [pyText(type)]),
  ];
  return '        (' + pyText(name) + ', (' + content.join(', ') + ')),\n';
}

function openFile(path: string): string {
  return 'open(' + pyText(path) + ", 'rb')";
}

/** A text is sent as Latin-1, and other characters are an error. Bytes are sent as they are. */
function headerValue(value: readonly Part[]): string {
  return hasOnlyAscii(value) ? expression(value) : bytes(value);
}

/** As bytes, because "requests" does not send a text as UTF-8. */
function loginValue({ text, split }: CopyLogin): string {
  const write = (parts: readonly Part[]): string =>
    fixedText(parts) !== undefined && hasOnlyAscii(parts) ? expression(parts) : bytes(parts);
  return split
    ? '(' + write(split.user) + ', ' + write(split.password) + ')'
    : 'tuple(' + bytes(text) + ".split(b':', 1))";
}

function bytes(parts: readonly Part[]): string {
  const text = expression(parts);
  return (parts.length > 1 ? '(' + text + ')' : text) + '.encode()';
}

function expression(parts: readonly Part[]): string {
  return parts.length === 0
    ? "''"
    : parts.map((part) => (typeof part === 'string' ? pyText(part) : pySecret(part))).join(' + ');
}

function pySecret({ secret, as }: SecretPart): string {
  const value = 'os.environ["' + secret + '"]';
  switch (as) {
    case 'raw':
      return value;
    case 'url':
      return 'quote(' + value + ", safe='')";
    case 'json':
      return 'json.dumps(' + value + ', ensure_ascii=False)[1:-1]';
  }
}

const ESCAPES: Readonly<Record<string, string>> = {
  "'": "\\'",
  '\\': '\\\\',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
};

/** A text in single quotes. */
export function pyText(text: string): string {
  const escaped = text.replace(
    /['\\\p{Cc}\u{2028}-\u{202e}\u{2066}-\u{2069}]/gu,
    (char) => ESCAPES[char] ?? '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
  return "'" + escaped + "'";
}
