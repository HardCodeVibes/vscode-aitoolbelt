// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as Go code for net/http.
import {
  disposition,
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
import { type CopyFormPart, type CopyRequest, secretsOf, takeHeader } from './parts';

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

/** With the functions of the package, a text could not have a type, and a file only one. */
const PART_FUNCTION =
  '\nfunc addPart(form *multipart.Writer, disposition string, mediaType string, data io.Reader) {\n' +
  '\theader := textproto.MIMEHeader{}\n' +
  '\theader.Set("Content-Disposition", disposition)\n' +
  '\tif mediaType != "" {\n\t\theader.Set("Content-Type", mediaType)\n\t}\n' +
  '\tpart, err := form.CreatePart(header)\n' +
  CHECK +
  '\tif _, err := io.Copy(part, data); err != nil {\n\t\tpanic(err)\n\t}\n' +
  '}\n';

const FILE_FUNCTION =
  '\nfunc openFile(path string) *os.File {\n' +
  '\tfile, err := os.Open(path)\n' +
  CHECK +
  '\treturn file\n}\n';

export function goCode(copied: CopyRequest): string {
  // Go drops this header without an error.
  const request = leaveOut(
    withStrictAddress(copied),
    ({ name }) => /^trailer$/i.test(name),
    'net/http cannot send these headers.',
  );
  const { method, address, login, body, form, bodyPath } = request;
  const host = takeHeader(request.headers, 'host');
  const hasUrl = usesEncoding(request, 'url');
  const hasJson = usesEncoding(request, 'json');

  const lines = host.others.map(({ name, value }) =>
    setHeader(goText(name), expression(value, GO)),
  );
  if (form) {
    lines.unshift(setHeader('"Content-Type"', 'form.FormDataContentType()'));
  }
  if (bodyPath !== undefined) {
    // Go does not look for the size of a file, and some servers need it.
    lines.unshift('\treq.ContentLength = info.Size()\n');
  }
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
  const hasText = form?.some(({ path }) => path === undefined) ?? body.length > 0;
  const hasFile = form?.some(({ path }) => path !== undefined) ?? false;
  const imports = [
    ...(form ? ['bytes'] : []),
    ...(login && !login.split ? ['encoding/base64'] : []),
    ...(hasJson ? ['encoding/json'] : []),
    'fmt',
    'io',
    ...(form ? ['mime/multipart'] : []),
    'net/http',
    ...(form ? ['net/textproto'] : []),
    ...(hasUrl ? ['net/url'] : []),
    ...(secretsOf(request).length > 0 || hasFile || bodyPath !== undefined ? ['os'] : []),
    ...(hasUrl || hasText ? ['strings'] : []),
  ];
  const reader = form
    ? 'body'
    : bodyPath !== undefined
      ? 'file'
      : body.length > 0
        ? 'strings.NewReader(' + expression(body, GO) + ')'
        : 'nil';
  return (
    slashComments(request.notes) +
    'package main\n\nimport (\n' +
    imports.map((name) => '\t"' + name + '"\n').join('') +
    ')\n\nfunc main() {\n' +
    (form
      ? '\tbody := &bytes.Buffer{}\n\tform := multipart.NewWriter(body)\n' +
        form.map(formLine).join('') +
        '\tform.Close()\n'
      : '') +
    (bodyPath === undefined
      ? ''
      : '\tfile, err := os.Open(' +
        goText(bodyPath) +
        ')\n' +
        CHECK +
        '\tinfo, err := file.Stat()\n' +
        CHECK) +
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
    (hasJson ? JSON_FUNCTION : '') +
    (form ? PART_FUNCTION : '') +
    (hasFile ? FILE_FUNCTION : '')
  );
}

function formLine(part: CopyFormPart): string {
  const { type = '', value, path } = part;
  const data =
    path === undefined
      ? 'strings.NewReader(' + expression(value, GO) + ')'
      : 'openFile(' + goText(path) + ')';
  return '\taddPart(form, ' + goText(disposition(part)) + ', ' + goText(type) + ', ' + data + ')\n';
}

function setHeader(name: string, value: string): string {
  return '\treq.Header.Set(' + name + ', ' + value + ')\n';
}

const ESCAPES = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A text in double quotes. "$" and "%" mean nothing there. */
export function goText(text: string): string {
  return '"' + escapeText(text, ESCAPES, (code) => '\\u' + hex4(code)) + '"';
}
