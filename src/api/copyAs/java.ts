// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as Java code for java.net.http, Java 11 or newer.
import {
  escapeText,
  expression,
  hasOnlyAscii,
  hex4,
  type Language,
  leaveOut,
  loginExpression,
  namesOf,
  secretText,
  slashComments,
  usesEncoding,
  withStrictAddress,
} from './code';
import {
  type CopyRequest,
  fixedText,
  hasBody,
  type Part,
  withoutAddressLogin,
  withoutForm,
} from './parts';

/** The library throws an error for them, or drops them (Proxy). */
const REFUSED_HEADER = /^(?:connection|expect|host|proxy-(?:authorization|connection)|upgrade)$/i;
/** Java 11.0.12 throws an error for them, 11.0.33 does not. */
const OLD_HEADER = /^(?:date|from|origin|referer|via|warning)$/i;

const JAVA: Language = {
  text: quoted,
  secret: (name) => 'System.getenv("' + name + '")',
  // URLEncoder writes a space as "+", which is only right in a form.
  url: (value) => 'URLEncoder.encode(' + value + ', StandardCharsets.UTF_8).replace("+", "%20")',
  json: (value) => 'json(' + value + ')',
  join: ' + ',
};

/** Java has no JSON library. */
const JSON_FUNCTION =
  '\n    static String json(String text) {\n' +
  '        StringBuilder json = new StringBuilder();\n' +
  '        for (char c : text.toCharArray()) {\n' +
  "            boolean isSpecial = c < ' ' || c == '\"' || c == '\\\\';\n" +
  '            json.append(isSpecial ? String.format("\\\\u%04x", (int) c) : String.valueOf(c));\n' +
  '        }\n' +
  '        return json.toString();\n' +
  '    }\n';

export function javaCode(copied: CopyRequest): string {
  const known = leaveOut(
    withStrictAddress(withoutForm(withoutAddressLogin(copied))),
    ({ name }) => REFUSED_HEADER.test(name),
    'HttpClient cannot send these headers.',
  );
  const request = leaveOut(
    known,
    ({ value }) => !hasOnlyAscii(value),
    'HttpClient only sends ASCII characters in headers.',
  );
  const { method, address, headers, body, bodyPath } = request;
  const notes = [...request.notes];
  const old = headers.filter(({ name }) => OLD_HEADER.test(name));
  if (old.length > 0) {
    notes.push('Old versions of Java 11 refuse these headers: ' + namesOf(old));
  }
  if (headers.some(({ value }) => value.some((part) => typeof part !== 'string'))) {
    notes.push(
      'A secret in a header must be ASCII. HttpClient sends a question mark for other characters.',
    );
  }
  const [origin = ''] = /^[a-z]+:\/\/[^/?]*/i.exec(fixedText(address.slice(0, 1)) ?? '') ?? [];
  if (origin.includes('_')) {
    notes.push(
      'HttpClient refuses a host name with an underscore. Use another name or the IP address.',
    );
  }
  if (method === 'CONNECT') {
    notes.push('HttpClient refuses this method.');
  }

  const calls = headers.map(
    ({ name, value }) => '.header(' + javaText(name) + ', ' + javaExpression(value) + ')',
  );
  const login = loginExpression(
    request,
    JAVA,
    (parts) =>
      'Base64.getEncoder().encodeToString(' +
      (parts.length > 1 ? '(' + javaExpression(parts) + ')' : javaExpression(parts)) +
      '.getBytes(StandardCharsets.UTF_8))',
  );
  if (login !== undefined) {
    calls.push('.header("Authorization", ' + login + ')');
  }
  if (method !== 'GET' || hasBody(request)) {
    const publisher =
      bodyPath !== undefined
        ? 'ofFile(Path.of(' + javaText(bodyPath) + '))'
        : body.length > 0
          ? 'ofString(' + javaExpression(body) + ')'
          : 'noBody()';
    calls.unshift(
      '.method(' + javaText(method) + ', HttpRequest.BodyPublishers.' + publisher + ')',
    );
  }

  const hasUrl = usesEncoding(request, 'url');
  const hasBase64 = login?.includes('Base64.getEncoder()') ?? false;
  const imports = [
    'java.net.URI',
    ...(hasUrl ? ['java.net.URLEncoder'] : []),
    'java.net.http.HttpClient',
    'java.net.http.HttpRequest',
    'java.net.http.HttpResponse',
    ...(hasUrl || hasBase64 ? ['java.nio.charset.StandardCharsets'] : []),
    ...(bodyPath === undefined ? [] : ['java.nio.file.Path']),
    ...(hasBase64 ? ['java.util.Base64'] : []),
  ];
  const uri = 'URI.create(' + javaExpression(address) + ')';
  return (
    slashComments(notes) +
    imports.map((name) => 'import ' + name + ';\n').join('') +
    '\npublic class Main {\n' +
    '    public static void main(String[] args) throws Exception {\n' +
    ('        HttpRequest request = HttpRequest.newBuilder(' + uri + ')\n') +
    [...calls, '.build();'].map((call) => '            ' + call + '\n').join('') +
    '        HttpResponse<String> response = HttpClient.newHttpClient()\n' +
    '            .send(request, HttpResponse.BodyHandlers.ofString());\n' +
    '        System.out.println(response.statusCode());\n' +
    '        System.out.println(response.body());\n' +
    '    }\n' +
    (usesEncoding(request, 'json') ? JSON_FUNCTION : '') +
    '}\n'
  );
}

const ESCAPES = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A constant can only have 65,535 bytes, and a character needs up to 6. */
const MAX_CONSTANT = 10_000;

/**
 * Java makes one constant from all texts of an expression with "+", also when there are secrets between
 * them. So long texts are arguments.
 */
function javaExpression(parts: readonly Part[]): string {
  const texts = parts.map((part) => (typeof part === 'string' ? part : ''));
  if (Array.from(texts.join('')).length <= MAX_CONSTANT) {
    return expression(parts, JAVA);
  }
  const values = parts.flatMap((part) =>
    typeof part === 'string'
      ? (part.match(/[^]{1,10000}/gu) ?? []).map(quoted)
      : [secretText(part, JAVA)],
  );
  return 'String.join("", ' + values.join(', ') + ')';
}

/** A text in double quotes, or several when it is long. */
export function javaText(text: string): string {
  return javaExpression([text]);
}

/** Java reads "\u000a" as a real line break before it looks for quotes, so "\012" is used. */
function quoted(text: string): string {
  const other = (code: number): string =>
    code < 0x100 ? '\\' + code.toString(8).padStart(3, '0') : '\\u' + hex4(code);
  return '"' + escapeText(text, ESCAPES, other) + '"';
}
