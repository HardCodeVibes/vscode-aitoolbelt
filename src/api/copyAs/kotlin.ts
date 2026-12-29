// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as Kotlin code for OkHttp 5.
import {
  escapeText,
  expression,
  hasOnlyAscii,
  hex4,
  type Language,
  leaveOutBody,
  slashComments,
  term,
  usesEncoding,
} from './code';
import {
  type CopyFormPart,
  type CopyLogin,
  type CopyRequest,
  fileNameOf,
  hasBody,
  secretsOf,
  withoutAddressLogin,
  withoutNames,
} from './parts';

/** Names that a constant cannot have, or that the code needs. */
const NAMES: ReadonlySet<string> = new Set(
  (
    'as break class continue do else false for fun if in interface is null object package ' +
    'return super this throw true try typealias typeof val var when while ' +
    'main request response json println it java okhttp3 ByteArray Charsets Credentials Headers ' +
    'OkHttpClient Regex Request RequestBody String URLEncoder File MultipartBody'
  ).split(' '),
);

/** OkHttp refuses these methods without a body. */
const BODY_METHODS = new Set(['PATCH', 'POST', 'PROPPATCH', 'PUT', 'QUERY', 'REPORT']);

const KOTLIN: Language = {
  text: kotlinText,
  secret: (name) => name,
  // URLEncoder writes a space as "+", which is only right in a form.
  url: (value) => 'URLEncoder.encode(' + value + ', "UTF-8").replace("+", "%20")',
  json: (value) => 'json(' + value + ')',
  join: ' + ',
};

/** Kotlin has no JSON library that is always there. */
const JSON_FUNCTION =
  'fun json(text: String) =\n' +
  '    text.replace(Regex("[\\"\\\\\\\\\\\\x00-\\\\x1f]")) { "\\\\u%04x".format(it.value[0].code) }\n\n';

export function kotlinCode(copied: CopyRequest): string {
  const request = leaveOutBody(
    withoutNames(withoutAddressLogin(copied), NAMES),
    ['GET', 'HEAD'],
    'OkHttp',
  );
  const { method, address, headers, login, body, form, bodyPath } = request;
  const calls = ['.url(' + expression(address, KOTLIN) + ')'];
  // This call removes all other headers, so it is the first one.
  const others = headers.filter(({ value }) => !hasOnlyAscii(value));
  if (others.length > 0) {
    calls.push(
      '.headers(\n            Headers.Builder()\n' +
        others
          .map(
            ({ name, value }) =>
              '                .addUnsafeNonAscii(' +
              (kotlinText(name) + ', ' + expression(value, KOTLIN) + ')\n'),
          )
          .join('') +
        '                .build(),\n        )',
    );
  }
  if (form) {
    calls.push(
      '.method(\n' +
        ('            ' + kotlinText(method) + ',\n') +
        '            MultipartBody.Builder()\n' +
        '                .setType(MultipartBody.FORM)\n' +
        form.map((part) => '                ' + formCall(part) + '\n').join('') +
        '                .build(),\n        )',
    );
  } else if (bodyPath !== undefined) {
    calls.push('.method(' + kotlinText(method) + ', ' + fileBody(bodyPath, '') + ')');
  } else if (body.length > 0 || BODY_METHODS.has(method)) {
    // With a text as body, OkHttp adds a charset to the Content-Type.
    const bytes = body.length > 0 ? term(body, KOTLIN) + '.toByteArray()' : 'ByteArray(0)';
    calls.push('.method(' + kotlinText(method) + ', ' + bytes + '.toRequestBody())');
  } else if (method !== 'GET') {
    calls.push('.method(' + kotlinText(method) + ', null)');
  }
  calls.push(
    ...headers
      .filter((header) => !others.includes(header))
      .map(
        ({ name, value }) => '.header(' + kotlinText(name) + ', ' + expression(value, KOTLIN) + ')',
      ),
    ...(login ? ['.header("Authorization", ' + credentials(login) + ')'] : []),
    '.build()',
  );

  const parts = form ?? [];
  const hasFile = bodyPath !== undefined || parts.some(({ path }) => path !== undefined);
  const hasTypedText = parts.some(({ type, path }) => type !== undefined && path === undefined);
  const hasBytes = body.length > 0 || (BODY_METHODS.has(method) && !hasBody(request));
  const imports = [
    ...(hasFile ? ['java.io.File'] : []),
    ...(usesEncoding(request, 'url') ? ['java.net.URLEncoder'] : []),
    ...(login ? ['okhttp3.Credentials'] : []),
    ...(others.length > 0 ? ['okhttp3.Headers'] : []),
    ...(parts.some(({ type }) => type !== undefined)
      ? ['okhttp3.MediaType.Companion.toMediaType']
      : []),
    ...(form ? ['okhttp3.MultipartBody'] : []),
    'okhttp3.OkHttpClient',
    'okhttp3.Request',
    ...(hasFile ? ['okhttp3.RequestBody.Companion.asRequestBody'] : []),
    ...(hasBytes || hasTypedText ? ['okhttp3.RequestBody.Companion.toRequestBody'] : []),
  ];
  const secrets = secretsOf(request);
  return (
    slashComments(request.notes) +
    imports.map((name) => 'import ' + name + '\n').join('') +
    '\n' +
    secrets.map((name) => 'val ' + name + ' = "" // Fill in\n').join('') +
    (secrets.length > 0 ? '\n' : '') +
    (usesEncoding(request, 'json') ? JSON_FUNCTION : '') +
    'fun main() {\n' +
    '    val request = Request.Builder()\n' +
    calls.map((call) => '        ' + call + '\n').join('') +
    '    OkHttpClient().newCall(request).execute().use { response ->\n' +
    '        println(response.code)\n' +
    '        println(response.body.string())\n' +
    '    }\n' +
    '}\n'
  );
}

function formCall({ name, type, value, path }: CopyFormPart): string {
  const start = '.addFormDataPart(' + kotlinText(name) + ', ';
  if (path === undefined && type === undefined) {
    return start + expression(value, KOTLIN) + ')';
  }
  const mediaType = type === undefined ? '' : kotlinText(type) + '.toMediaType()';
  return path === undefined
    ? start + 'null, ' + term(value, KOTLIN) + '.toByteArray().toRequestBody(' + mediaType + '))'
    : start + kotlinText(fileNameOf(path)) + ', ' + fileBody(path, mediaType) + ')';
}

function fileBody(path: string, mediaType: string): string {
  return 'File(' + kotlinText(path) + ').asRequestBody(' + mediaType + ')';
}

function credentials({ text, split }: CopyLogin): string {
  const all = term(text, KOTLIN);
  const args = split
    ? expression(split.user, KOTLIN) + ', ' + expression(split.password, KOTLIN)
    : all + '.substringBefore(":"), ' + all + '.substringAfter(":")';
  return 'Credentials.basic(' + args + ', Charsets.UTF_8)';
}

const ESCAPES = { '"': '\\"', '\\': '\\\\', $: '\\$', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A text in double quotes. */
export function kotlinText(text: string): string {
  return '"' + escapeText(text, ESCAPES, (code) => '\\u' + hex4(code)) + '"';
}
