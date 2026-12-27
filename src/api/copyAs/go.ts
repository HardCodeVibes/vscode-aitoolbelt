// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as Go code for net/http.
import {
  escapeText,
  expression,
  hex4,
  leaveOut,
  type Language,
  loginExpression,
  slashComments,
  usesEncoding,
  withStrictAddress,
} from './code';
import { type CopyRequest, secretsOf, takeHeader } from './parts';

const GO: Language = {
  text: goText,
  secret: (name) => 'os.Getenv("' + name + '")',
  // QueryEscape writes a space as "+", which is only right in a form.
  url: (value) => 'strings.ReplaceAll(url.QueryEscape(' + value + '), "+", "%20")',
  json: (value) => 'jsonText(' + value + ')',
  join: ' + ',
};

const JSON_FUNCTION =
  '\nfunc jsonText(text string) string {\n' +
  '\tdata, _ := json.Marshal(text)\n' +
  '\treturn string(data[1 : len(data)-1])\n' +
  '}\n';

const CHECK = '\tif err != nil {\n\t\tpanic(err)\n\t}\n';

export function goCode(copied: CopyRequest): string {
  // Go drops this header without an error.
  const request = leaveOut(
    withStrictAddress(copied),
    ({ name }) => /^trailer$/i.test(name),
    'net/http cannot send these headers.',
  );
  const { method, address, login, body } = request;
  const host = takeHeader(request.headers, 'host');
  const hasUrl = usesEncoding(request, 'url');
  const hasJson = usesEncoding(request, 'json');

  const lines = host.others.map(({ name, value }) =>
    setHeader(goText(name), expression(value, GO)),
  );
  if (host.value) {
    // Go ignores the header Host.
    lines.push('\treq.Host = ' + expression(host.value, GO) + '\n');
  }
  if (login?.split) {
    const { user, password } = login.split;
    lines.push(
      '\treq.SetBasicAuth(' + expression(user, GO) + ', ' + expression(password, GO) + ')\n',
    );
  } else if (login) {
    const value = loginExpression(
      request,
      GO,
      (parts) => 'base64.StdEncoding.EncodeToString([]byte(' + expression(parts, GO) + '))',
    );
    lines.push(setHeader('"Authorization"', value ?? ''));
  }
  const imports = [
    ...(login && !login.split ? ['encoding/base64'] : []),
    ...(hasJson ? ['encoding/json'] : []),
    'fmt',
    'io',
    'net/http',
    ...(hasUrl ? ['net/url'] : []),
    ...(secretsOf(request).length > 0 ? ['os'] : []),
    ...(hasUrl || body.length > 0 ? ['strings'] : []),
  ];
  const reader = body.length > 0 ? 'strings.NewReader(' + expression(body, GO) + ')' : 'nil';
  return (
    slashComments(request.notes) +
    'package main\n\nimport (\n' +
    imports.map((name) => '\t"' + name + '"\n').join('') +
    ')\n\nfunc main() {\n' +
    ('\treq, err := http.NewRequest(' + goText(method) + ', ' + expression(address, GO)) +
    (', ' + reader + ')\n') +
    CHECK +
    lines.join('') +
    '\tres, err := http.DefaultClient.Do(req)\n' +
    CHECK +
    '\tdefer res.Body.Close()\n' +
    '\tdata, err := io.ReadAll(res.Body)\n' +
    CHECK +
    '\tfmt.Println(res.StatusCode, string(data))\n}\n' +
    (hasJson ? JSON_FUNCTION : '')
  );
}

function setHeader(name: string, value: string): string {
  return '\treq.Header.Set(' + name + ', ' + value + ')\n';
}

const ESCAPES = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A text in double quotes. "$" and "%" mean nothing there. */
export function goText(text: string): string {
  return '"' + escapeText(text, ESCAPES, (code) => '\\u' + hex4(code)) + '"';
}
