// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as Swift code for URLSession.
import {
  escapeText,
  type Language,
  leaveOut,
  leaveOutBody,
  secretText,
  slashComments,
  usesEncoding,
  withStrictAddress,
} from './code';
import {
  type CopyRequest,
  fixedLogin,
  type Part,
  secretsOf,
  takeHeader,
  withoutAddressLogin,
  withoutForm,
  withoutNames,
} from './parts';

/** Names that a constant cannot have, or that the code needs. */
const NAMES: ReadonlySet<string> = new Set(
  (
    'Any as associatedtype async await break case catch class continue default defer deinit do else ' +
    'enum extension fallthrough false fileprivate for func guard if import in init inout internal is ' +
    'let nil operator precedencegroup private protocol public repeat rethrows return self Self ' +
    'static struct subscript super switch throw throws true try typealias var where while ' +
    'data json print request response text urlEncode Data Foundation FoundationNetworking ' +
    'HTTPURLResponse JSONEncoder String URL URLRequest URLSession UTF8'
  ).split(' '),
);

const SWIFT: Language = {
  text: swiftText,
  secret: (name) => name,
  url: (value) => 'urlEncode(' + value + ')',
  json: (value) => 'json(' + value + ')',
  join: ' + ',
};

const URL_FUNCTION =
  'func urlEncode(_ text: String) -> String {\n' +
  '    text.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""\n' +
  '}\n\n';

const JSON_FUNCTION =
  'func json(_ text: String) throws -> String {\n' +
  '    String(String(decoding: try JSONEncoder().encode(text), as: UTF8.self).dropFirst().dropLast())\n' +
  '}\n\n';

export function swiftCode(copied: CopyRequest): string {
  const request = leaveOut(
    leaveOutBody(
      withStrictAddress(withoutNames(withoutForm(withoutAddressLogin(copied)), NAMES)),
      ['GET', 'HEAD'],
      'URLSession',
    ),
    ({ name }) => /^connection$/i.test(name),
    'URLSession writes these headers itself.',
  );
  const { method, address, headers, login, body, bodyPath } = request;
  const lines = headers.map(({ name, value }) => setHeader(swiftText(name), interpolation(value)));
  if (login) {
    const fixed = fixedLogin(login);
    const value =
      fixed === undefined
        ? '"Basic " + Data(' + interpolation(login.text) + '.utf8).base64EncodedString()'
        : swiftText(fixed);
    lines.push(setHeader('"Authorization"', value));
  }
  if (body.length > 0 || bodyPath !== undefined) {
    if (!takeHeader(headers, 'content-type').value) {
      // Else URLSession sends the type of a form.
      lines.push(setHeader('"Content-Type"', '""'));
    }
    const hasJson = body.some((part) => typeof part !== 'string' && part.as === 'json');
    lines.push(
      'request.httpBody = ' +
        (bodyPath === undefined
          ? (hasJson ? 'try ' : '') + 'Data(' + interpolation(body) + '.utf8)\n'
          : 'try Data(contentsOf: URL(fileURLWithPath: ' + swiftText(bodyPath) + '))\n'),
    );
  }
  const secrets = secretsOf(request);
  return (
    slashComments(request.notes) +
    'import Foundation\n' +
    '#if canImport(FoundationNetworking)\n' +
    'import FoundationNetworking\n' +
    '#endif\n\n' +
    secrets.map((name) => 'let ' + name + ' = "" // Fill in\n').join('') +
    (secrets.length > 0 ? '\n' : '') +
    (usesEncoding(request, 'url') ? URL_FUNCTION : '') +
    (usesEncoding(request, 'json') ? JSON_FUNCTION : '') +
    ('var request = URLRequest(url: URL(string: ' + interpolation(address) + ')!)\n') +
    (method === 'GET' ? '' : 'request.httpMethod = ' + swiftText(method) + '\n') +
    lines.join('') +
    'let (data, response) = try await URLSession.shared.data(for: request)\n' +
    'print((response as? HTTPURLResponse)?.statusCode ?? 0)\n' +
    'print(String(decoding: data, as: UTF8.self))\n'
  );
}

function setHeader(name: string, value: string): string {
  return 'request.setValue(' + value + ', forHTTPHeaderField: ' + name + ')\n';
}

/** One text with the secrets inside. The compiler needs a very long time for many texts with "+". */
function interpolation(parts: readonly Part[]): string {
  const [first] = parts;
  if (parts.length === 1 && typeof first === 'object') {
    return secretText(first, SWIFT);
  }
  const texts = parts.map((part) =>
    typeof part === 'string' ? swiftText(part).slice(1, -1) : '\\(' + secretText(part, SWIFT) + ')',
  );
  return '"' + texts.join('') + '"';
}

const ESCAPES = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A text in double quotes. Without a "\\", "(" and "#" mean nothing there. */
export function swiftText(text: string): string {
  return '"' + escapeText(text, ESCAPES, (code) => '\\u{' + code.toString(16) + '}') + '"';
}
