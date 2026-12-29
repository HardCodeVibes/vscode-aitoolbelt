// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as Dart code for the package "http". It works in Flutter too.
import {
  escapeText,
  expression,
  hasOnlyAscii,
  type Language,
  leaveOut,
  loginExpression,
  slashComments,
  usesEncoding,
} from './code';
import {
  type CopyFormPart,
  type CopyRequest,
  fileNameOf,
  secretsOf,
  withoutAddressLogin,
  withoutNames,
} from './parts';

/** Names that a constant cannot have, or that the code needs. */
const NAMES: ReadonlySet<string> = new Set(
  (
    'abstract as assert async augment await base break case catch class const continue covariant ' +
    'default deferred do dynamic else enum export extends extension external factory false final ' +
    'finally for Function get hide if implements import in interface is late library mixin new null ' +
    'of on operator part required rethrow return sealed set show static super switch sync this throw ' +
    'true try type typedef var void when while with yield ' +
    'main request response http utf8 jsonEncode base64Encode print Future RegExp String Uri File MediaType'
  ).split(' '),
);

const DART: Language = {
  text: dartText,
  secret: (name) => name,
  url: (value) => 'Uri.encodeComponent(' + value + ')',
  json: (value) => 'jsonEncode(' + value + ").replaceAll(RegExp(r'^\"|\"$'), '')",
  join: ' + ',
};

export function dartCode(copied: CopyRequest): string {
  const request = leaveOut(
    withoutNames(withoutAddressLogin(copied), NAMES),
    ({ value }) => !hasOnlyAscii(value),
    'Dart only sends ASCII characters in headers.',
  );
  const { method, address, body, form = [], bodyPath } = request;
  const headers = request.headers.map(({ name, value }): [name: string, value: string] => [
    dartText(name),
    expression(value, DART),
  ]);
  const login = loginExpression(
    request,
    DART,
    (parts) => 'base64Encode(utf8.encode(' + expression(parts, DART) + '))',
  );
  if (login !== undefined) {
    headers.push(["'Authorization'", login]);
  }
  const calls = [
    ...(headers.length > 0
      ? [
          '..headers.addAll({\n' +
            headers.map(([name, value]) => '      ' + name + ': ' + value + ',\n').join('') +
            '    })',
        ]
      : []),
    // With a text as body, the package adds a Content-Type or a charset.
    ...(body.length > 0 ? ['..bodyBytes = utf8.encode(' + expression(body, DART) + ')'] : []),
    ...(bodyPath === undefined
      ? []
      : ['..bodyBytes = File(' + dartText(bodyPath) + ').readAsBytesSync()']),
    ...formCalls(form),
  ];
  const firstFile = form.findIndex((part) => !isField(part, form));
  const isMoved = form.some((part, index) => index > firstFile && isField(part, form));
  const notes = [
    ...request.notes,
    ...(firstFile >= 0 && isMoved ? ['Dart sends the text fields before the files.'] : []),
  ];
  const needsConvert =
    body.length > 0 ||
    form.some(({ type, path }) => type !== undefined && path === undefined) ||
    (login?.includes('base64Encode(') ?? false) ||
    usesEncoding(request, 'json');
  return (
    slashComments(notes) +
    (needsConvert ? "import 'dart:convert';\n" : '') +
    (bodyPath === undefined ? '' : "import 'dart:io';\n") +
    (needsConvert || bodyPath !== undefined ? '\n' : '') +
    "import 'package:http/http.dart' as http;\n" +
    (form.some(({ type }) => type !== undefined)
      ? "import 'package:http_parser/http_parser.dart';\n"
      : '') +
    '\n' +
    secretsOf(request)
      .map((name) => 'const ' + name + " = ''; // Fill in\n")
      .join('') +
    (secretsOf(request).length > 0 ? '\n' : '') +
    'Future<void> main() async {\n' +
    ('  final request = http.' + (form.length > 0 ? 'MultipartRequest' : 'Request')) +
    ('(' + dartText(method) + ', ') +
    ('Uri.parse(' + expression(address, DART) + '))') +
    calls.map((call) => '\n    ' + call).join('') +
    ';\n' +
    '  final response = await http.Response.fromStream(await request.send());\n' +
    '  print(response.statusCode);\n' +
    '  print(response.body);\n' +
    '}\n'
  );
}

/** The fields are a map, so a name can be there only once. All other parts are sent like files. */
function isField(part: CopyFormPart, form: readonly CopyFormPart[]): boolean {
  const isText = ({ type, path }: CopyFormPart): boolean =>
    type === undefined && path === undefined;
  return isText(part) && form.filter((one) => one.name === part.name && isText(one)).length === 1;
}

function formCalls(form: readonly CopyFormPart[]): string[] {
  return form.map((part) => {
    const { name, type, value, path } = part;
    const text = expression(value, DART);
    const mediaType = ', contentType: MediaType.parse(' + dartText(type ?? '') + ')))';
    const file = '..files.add(http.MultipartFile.from';
    if (path !== undefined) {
      return (
        '..files.add(await http.MultipartFile.fromPath(' +
        [name, path].map(dartText).join(', ') +
        (', filename: ' + dartText(fileNameOf(path)) + mediaType)
      );
    }
    if (type !== undefined) {
      // fromString adds a charset to the type.
      return file + 'Bytes(' + dartText(name) + ', utf8.encode(' + text + ')' + mediaType;
    }
    return isField(part, form)
      ? '..fields[' + dartText(name) + '] = ' + text
      : file + 'String(' + dartText(name) + ', ' + text + '))';
  });
}

const ESCAPES = { "'": "\\'", '\\': '\\\\', $: '\\$', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A text in single quotes. */
export function dartText(text: string): string {
  return "'" + escapeText(text, ESCAPES, (code) => '\\u{' + code.toString(16) + '}') + "'";
}
