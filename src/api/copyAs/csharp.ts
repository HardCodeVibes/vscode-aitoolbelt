// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as C# code for HttpClient, .NET 6 or newer.
import {
  disposition,
  escapeText,
  expression,
  hasOnlyAscii,
  hex4,
  type Language,
  loginExpression,
  slashComments,
  usesEncoding,
} from './code';
import { type CopyFormPart, type CopyRequest, withoutAddressLogin } from './parts';

/** HttpClient only takes them for the content. */
const CONTENT_HEADERS = new Set([
  'allow',
  'content-disposition',
  'content-encoding',
  'content-language',
  'content-location',
  'content-md5',
  'content-range',
  'content-type',
  'expires',
  'last-modified',
]);

/** The methods that have a constant. */
const METHODS: Readonly<Record<string, string>> = {
  DELETE: 'Delete',
  GET: 'Get',
  HEAD: 'Head',
  OPTIONS: 'Options',
  PATCH: 'Patch',
  POST: 'Post',
  PUT: 'Put',
  TRACE: 'Trace',
};

const CSHARP: Language = {
  text: csharpText,
  secret: (name) => 'Environment.GetEnvironmentVariable("' + name + '")',
  url: (value) => 'Uri.EscapeDataString(' + value + ')',
  json: (value) => 'JsonEncodedText.Encode(' + value + ').ToString()',
  join: ' + ',
};

export function csharpCode(copied: CopyRequest): string {
  const request = withoutAddressLogin(copied);
  const { method, address, headers, body, form, bodyPath } = request;
  const isContent = ({ name }: { name: string }): boolean =>
    CONTENT_HEADERS.has(name.toLowerCase());
  const lines = headers
    .filter((header) => !isContent(header))
    .map(({ name, value }) => addHeader('request', csharpText(name), expression(value, CSHARP)));
  const login = loginExpression(
    request,
    CSHARP,
    (parts) => 'Convert.ToBase64String(Encoding.UTF8.GetBytes(' + expression(parts, CSHARP) + '))',
  );
  if (login !== undefined) {
    lines.push(addHeader('request', '"Authorization"', login));
  }
  const contentHeaders = headers.filter(isContent);
  if (form) {
    lines.push(FORM, ...form.map(formLine));
  }
  if (body.length > 0 || form || bodyPath !== undefined || contentHeaders.length > 0) {
    // StringContent would add a Content-Type.
    const content = form
      ? 'form'
      : bodyPath !== undefined
        ? fileContent(bodyPath)
        : body.length > 0
          ? 'new ByteArrayContent(Encoding.UTF8.GetBytes(' + expression(body, CSHARP) + '))'
          : 'new ByteArrayContent(Array.Empty<byte>())';
    lines.push('request.Content = ' + content + ';\n');
    lines.push(
      ...contentHeaders.map(({ name, value }) =>
        addHeader('request.Content', csharpText(name), expression(value, CSHARP)),
      ),
    );
  }
  const verb = Object.hasOwn(METHODS, method)
    ? 'HttpMethod.' + (METHODS[method] ?? '')
    : 'new HttpMethod(' + csharpText(method) + ')';
  const handler = headers.every(({ value }) => hasOnlyAscii(value))
    ? ''
    : 'new SocketsHttpHandler\n{\n    RequestHeaderEncodingSelector = (_, _) => Encoding.UTF8,\n}';
  const imports = [
    'System',
    ...(lines.some((line) => line.includes('File.OpenRead(')) ? ['System.IO'] : []),
    'System.Net.Http',
    ...(lines.some((line) => line.includes('Encoding.UTF8')) || handler ? ['System.Text'] : []),
    ...(usesEncoding(request, 'json') ? ['System.Text.Json'] : []),
  ];
  return (
    slashComments(request.notes) +
    imports.map((name) => 'using ' + name + ';\n').join('') +
    ('\nusing var client = new HttpClient(' + handler + ');\n') +
    ('using var request = new HttpRequestMessage(' +
      verb +
      ', ' +
      expression(address, CSHARP) +
      ');\n') +
    lines.join('') +
    'using var response = await client.SendAsync(request);\n' +
    'Console.WriteLine((int)response.StatusCode);\n' +
    'Console.WriteLine(await response.Content.ReadAsStringAsync());\n'
  );
}

/** With its own names, .NET would write some names without quotes, and others in the encoding of a mail. */
const FORM =
  'var form = new MultipartFormDataContent { HeaderEncodingSelector = (_, _) => Encoding.UTF8 };\n' +
  'void AddPart(HttpContent part, string disposition, string type = "")\n' +
  '{\n' +
  '    part.Headers.TryAddWithoutValidation("Content-Disposition", disposition);\n' +
  '    if (type != "") part.Headers.TryAddWithoutValidation("Content-Type", type);\n' +
  '    form.Add(part);\n' +
  '}\n';

function formLine(part: CopyFormPart): string {
  const { type, value, path } = part;
  const content =
    path === undefined
      ? 'new ByteArrayContent(Encoding.UTF8.GetBytes(' + expression(value, CSHARP) + '))'
      : fileContent(path);
  const args = [disposition(part), ...(type === undefined ? [] : [type])].map(csharpText);
  return 'AddPart(' + [content, ...args].join(', ') + ');\n';
}

function fileContent(path: string): string {
  return 'new StreamContent(File.OpenRead(' + csharpText(path) + '))';
}

/** Without a check, because Add refuses some values or writes them in another way. */
function addHeader(target: string, name: string, value: string): string {
  return target + '.Headers.TryAddWithoutValidation(' + name + ', ' + value + ');\n';
}

const ESCAPES = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A text in double quotes. "{" and "$" mean nothing there. */
export function csharpText(text: string): string {
  return '"' + escapeText(text, ESCAPES, (code) => '\\u' + hex4(code)) + '"';
}
