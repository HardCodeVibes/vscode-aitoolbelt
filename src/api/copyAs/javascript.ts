// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as JavaScript code: fetch, XMLHttpRequest and node:http.
import {
  blobNotes,
  type CopyFormPart,
  type CopyHeader,
  type CopyRequest,
  fileNameOf,
  fixedLogin,
  fixedText,
  hasBody,
  type Part,
  type SecretPart,
  secretsOf,
  takeHeader,
  withoutAddressLogin,
  withoutBody,
  withoutForm,
  withoutNames,
} from './parts';

type SecretText = (secret: string) => string;

/** Headers and methods that only the browser may use. */
const BROWSER_HEADER =
  /^(?:accept-(?:charset|encoding)|access-control-request-.*|connection|content-length|cookie2?|date|dnt|expect|host|keep-alive|origin|referer|set-cookie|te|trailer|transfer-encoding|upgrade|via|proxy-.*|sec-.*)$/i;
const BROWSER_METHODS = new Set(['CONNECT', 'TRACE', 'TRACK']);
/** fetch of Node.js throws an error for them, or writes its own value (Host). */
const NO_FETCH_HEADER = /^(?:connection|expect|host|keep-alive|upgrade)$/i;

/** Names that a constant cannot have at the top of a script in a browser, or that the code needs. */
const XHR_NAMES: ReadonlySet<string> = new Set(
  (
    'arguments await break case catch class const continue debugger default delete do else enum eval ' +
    'export extends false finally for function if implements import in instanceof interface let new ' +
    'null package private protected public return static super switch this throw true try typeof var ' +
    'void while with yield undefined NaN Infinity window document location top ' +
    'xhr console btoa String JSON TextEncoder XMLHttpRequest encodeURIComponent'
  ).split(' '),
);

export function fetchCode(copied: CopyRequest): string {
  const all = withoutAddressLogin(copied);
  const { method, address } = all;
  const isRefused = hasBody(all) && (method === 'GET' || method === 'HEAD');
  const request = isRefused ? withoutBody(all) : all;
  const { form, bodyPath } = request;
  const notes = [...request.notes, ...methodNotes(method), ...blobNotes(request)];
  if (form?.some(hasLineBreak)) {
    notes.push('fetch sends line breaks in a form as CR LF.');
  }
  const refused = request.headers.filter(({ name }) => NO_FETCH_HEADER.test(name));
  const headers = request.headers.filter((header) => !refused.includes(header));
  if (refused.length > 0) {
    notes.push('fetch cannot send these headers. They are left out: ' + namesOf(refused));
  }
  const hidden = headers.filter(({ name }) => BROWSER_HEADER.test(name));
  if (hidden.length > 0) {
    notes.push('Only Node.js sends these headers, a browser does not: ' + namesOf(hidden));
  }

  const lines = headerLines({ ...request, headers }, envText, bufferLogin);
  const options = [
    ...(method === 'GET' ? [] : ['  method: ' + jsText(method) + ',\n']),
    ...(lines.length > 0 ? ['  headers: {\n' + lines.join('') + '  },\n'] : []),
  ];
  if (isRefused) {
    notes.push('fetch cannot send a body with ' + method + '. The body is left out.');
  } else if (form) {
    options.push('  body: form,\n');
  } else if (bodyPath !== undefined) {
    options.push('  body: await openAsBlob(' + jsText(bodyPath) + '),\n');
  } else if (hasBody(request)) {
    options.push('  body: ' + browserBody(request, envText) + ',\n');
  }
  const hasFile = bodyPath !== undefined || form?.some(({ path }) => path !== undefined);
  return (
    comments(notes) +
    (hasFile ? "import { openAsBlob } from 'node:fs';\n\n" : '') +
    (form ? 'const form = new FormData();\n' + form.map(formLine).join('') : '') +
    'const response = await fetch(' +
    expression(address, envText) +
    (options.length > 0 ? ', {\n' + options.join('') + '}' : '') +
    ');\nconsole.log(response.status, await response.text());\n'
  );
}

/** Only a text without a type: a Blob is sent as it is. */
function hasLineBreak({ type, value }: CopyFormPart): boolean {
  return (
    type === undefined && value.some((part) => typeof part === 'string' && /[\r\n]/.test(part))
  );
}

/** A line that adds a part to the form of fetch. */
function formLine({ name, type, value, path }: CopyFormPart): string {
  const text = expression(value, envText);
  const options = ', { type: ' + jsText(type ?? '') + ' })';
  const content =
    path !== undefined
      ? 'await openAsBlob(' + jsText(path) + options + ', ' + jsText(fileNameOf(path))
      : type !== undefined
        ? 'new Blob([' + text + ']' + options
        : text;
  return 'form.append(' + jsText(name) + ', ' + content + ');\n';
}

export function xhrCode(copied: CopyRequest): string {
  const named = withoutNames(withoutForm(withoutAddressLogin(copied)), XHR_NAMES);
  const all =
    named.bodyPath === undefined
      ? named
      : withoutBody(named, 'A browser cannot read a file by its path.');
  const { method, address, body } = all;
  const refused = all.headers.filter(({ name }) => BROWSER_HEADER.test(name));
  const sendsBody = body.length > 0 && method !== 'GET' && method !== 'HEAD';
  const request = {
    ...all,
    headers: all.headers.filter((header) => !refused.includes(header)),
    body: sendsBody ? body : [],
  };
  const notes = [...request.notes, ...methodNotes(method)];
  if (refused.length > 0) {
    notes.push('A browser does not let a script set these headers: ' + namesOf(refused));
  }
  if (body.length > 0 && !sendsBody) {
    notes.push('A browser cannot send a body with ' + method + '. The body is left out.');
  }

  const constant: SecretText = (secret) => secret;
  const constants = secretsOf(request).map((secret) => 'const ' + secret + " = ''; // Fill in\n");
  const headers = headerEntries(
    request,
    constant,
    (text) => "'Basic ' + btoa(String.fromCharCode(...new TextEncoder().encode(" + text + ')))',
  ).map(([name, value]) => 'xhr.setRequestHeader(' + name + ', ' + value + ');\n');
  return (
    comments(notes) +
    constants.join('') +
    (constants.length > 0 ? '\n' : '') +
    'const xhr = new XMLHttpRequest();\n' +
    ('xhr.open(' + jsText(method) + ', ' + expression(address, constant) + ');\n') +
    headers.join('') +
    'xhr.onload = () => console.log(xhr.status, xhr.responseText);\n' +
    "xhr.onerror = () => console.error('The request failed.');\n" +
    ('xhr.send(' + (sendsBody ? browserBody(request, constant) : '') + ');\n')
  );
}

export function nodeHttpCode(copied: CopyRequest): string {
  const request = withoutForm(withoutAddressLogin(copied));
  const { method, address, body, bodyPath } = request;
  const [first] = address;
  const scheme = typeof first === 'string' ? /^https?(?=:)/i.exec(first)?.[0] : undefined;
  const lines = headerLines(request, envText, bufferLogin);
  if (hasBody(request)) {
    // Without it, Node.js sends the body of some methods without a length.
    lines.push("    'Content-Length': Buffer.byteLength(body),\n");
  }
  const url = expression(address, envText);
  return (
    comments(request.notes) +
    (bodyPath === undefined ? '' : "import { readFileSync } from 'node:fs';\n") +
    (scheme === undefined
      ? "import http from 'node:http';\nimport https from 'node:https';\n\n" +
        ('const url = new URL(' + url + ');\n') +
        "const { request } = url.protocol === 'https:' ? https : http;\n"
      : 'import { request } from ' +
        jsText('node:' + scheme) +
        ';\n\n' +
        ('const url = ' + url + ';\n')) +
    (hasBody(request)
      ? 'const body = ' +
        (bodyPath === undefined
          ? expression(body, envText)
          : 'readFileSync(' + jsText(bodyPath) + ')') +
        ';\n'
      : '') +
    'const options = {\n' +
    ('  method: ' + jsText(method) + ',\n') +
    (lines.length > 0 ? '  headers: {\n' + lines.join('') + '  },\n' : '') +
    '};\n' +
    'const req = request(url, options, (res) => {\n' +
    '  console.log(res.statusCode);\n' +
    '  res.pipe(process.stdout);\n' +
    '});\n' +
    "req.on('error', console.error);\n" +
    (hasBody(request) ? 'req.end(body);\n' : 'req.end();\n')
  );
}

function methodNotes(method: string): string[] {
  return BROWSER_METHODS.has(method) ? ['fetch and XMLHttpRequest refuse this method.'] : [];
}

function namesOf(headers: readonly CopyHeader[]): string {
  return headers.map(({ name }) => name).join(', ');
}

function comments(notes: readonly string[]): string {
  return notes.map((note) => '// ' + note + '\n').join('');
}

function envText(secret: string): string {
  return 'process.env.' + secret;
}

function bufferLogin(text: string): string {
  return "'Basic ' + Buffer.from(" + text + ").toString('base64')";
}

/** The lines of an object with all headers. */
function headerLines(
  request: CopyRequest,
  secretText: SecretText,
  loginText: (text: string) => string,
): string[] {
  return headerEntries(request, secretText, loginText).map(
    ([name, value]) => '    ' + name + ': ' + value + ',\n',
  );
}

function headerEntries(
  { headers, login }: CopyRequest,
  secretText: SecretText,
  loginText: (text: string) => string,
): [name: string, value: string][] {
  const entries = headers.map(({ name, value }): [string, string] => [
    jsText(name),
    expression(value, secretText),
  ]);
  if (login) {
    const fixed = fixedLogin(login);
    entries.push([
      "'Authorization'",
      fixed === undefined ? loginText(expression(login.text, secretText)) : jsText(fixed),
    ]);
  }
  return entries;
}

/** With a text as body, a browser adds a Content-Type or changes its charset. With bytes it does not. */
function browserBody({ headers, body }: CopyRequest, secretText: SecretText): string {
  const type = fixedText(takeHeader(headers, 'content-type').value ?? []);
  const text = expression(body, secretText);
  return type === undefined || type === '' || /charset/i.test(type)
    ? 'new TextEncoder().encode(' + text + ')'
    : text;
}

function expression(parts: readonly Part[], secretText: SecretText): string {
  return parts.length === 0
    ? "''"
    : parts
        .map((part) => (typeof part === 'string' ? jsText(part) : jsSecret(part, secretText)))
        .join(' + ');
}

function jsSecret({ secret, as }: SecretPart, secretText: SecretText): string {
  const value = secretText(secret);
  switch (as) {
    case 'raw':
      return value;
    case 'url':
      return 'encodeURIComponent(' + value + ')';
    case 'json':
      return 'JSON.stringify(' + value + ').slice(1, -1)';
  }
}

const ESCAPES: Readonly<Record<string, string>> = {
  "'": "\\'",
  '\\': '\\\\',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
};

/** A text in single quotes. It can also be in a script of an HTML page. */
export function jsText(text: string): string {
  const escaped = text
    .replace(
      /['\\\p{Cc}\u{2028}-\u{202e}\u{2066}-\u{2069}]/gu,
      (char) => ESCAPES[char] ?? '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
    )
    .replace(/<(?=!--|\/?script)/gi, '\\x3c');
  return "'" + escaped + "'";
}
