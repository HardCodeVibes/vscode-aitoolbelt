// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as Ruby code for Net::HTTP.
import {
  escapeText,
  expression,
  hex4,
  type Language,
  term,
  usesEncoding,
  withStrictAddress,
} from './code';
import { type CopyLogin, type CopyRequest, takeHeader, withoutAddressLogin } from './parts';

/** The methods that have a class. */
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

const RUBY: Language = {
  text: rubyText,
  secret: (name) => "ENV.fetch('" + name + "')",
  url: (value) => 'ERB::Util.url_encode(' + value + ')',
  json: (value) => 'JSON.generate(' + value + ')[1..-2]',
  join: ' + ',
};

export function rubyCode(copied: CopyRequest): string {
  const request = withStrictAddress(withoutAddressLogin(copied));
  const { method, address, headers, login, body } = request;
  const lines = headers.map(
    ({ name, value }) => 'request[' + rubyText(name) + '] = ' + expression(value, RUBY) + '\n',
  );
  if (login) {
    lines.push('request.basic_auth(' + loginArguments(login) + ')\n');
  }
  if (body.length > 0) {
    if (!takeHeader(headers, 'content-type').value) {
      // Else old versions of Ruby send the type of a form.
      lines.push("request['Content-Type'] = ''\n");
    }
    lines.push('request.body = ' + expression(body, RUBY) + '\n');
  }
  const imports = [
    ...(usesEncoding(request, 'url') ? ['erb'] : []),
    ...(usesEncoding(request, 'json') ? ['json'] : []),
    'net/http',
  ];
  return (
    request.notes.map((note) => '# ' + note + '\n').join('') +
    imports.map((name) => "require '" + name + "'\n").join('') +
    ('\nuri = URI(' + expression(address, RUBY) + ')\n') +
    'request = Net::' +
    (Object.hasOwn(METHODS, method)
      ? 'HTTP::' + (METHODS[method] ?? '') + '.new(uri)\n'
      : 'HTTPGenericRequest.new(' + rubyText(method) + ', true, true, uri)\n') +
    lines.join('') +
    "response = Net::HTTP.start(uri.hostname, uri.port, use_ssl: uri.scheme == 'https') do |http|\n" +
    '  http.request(request)\n' +
    'end\n' +
    'puts response.code, response.body\n'
  );
}

function loginArguments({ text, split }: CopyLogin): string {
  return split
    ? expression(split.user, RUBY) + ', ' + expression(split.password, RUBY)
    : '*' + term(text, RUBY) + ".split(':', 2)";
}

const ESCAPES = { '"': '\\"', '\\': '\\\\', '#': '\\#', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A text in single quotes. A text with a line break or another such character needs double quotes. */
export function rubyText(text: string): string {
  const escaped = escapeText(text, ESCAPES, (code) => '\\u' + hex4(code));
  return /\\[^"\\#]/.test(escaped.replace(/\\\\/g, ''))
    ? '"' + escaped + '"'
    : "'" + text.replace(/['\\]/g, '\\$&') + "'";
}
