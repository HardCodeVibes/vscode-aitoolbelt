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
import {
  blobNotes,
  type CopyFormPart,
  type CopyLogin,
  type CopyRequest,
  fileNameOf,
  takeHeader,
  withoutAddressLogin,
} from './parts';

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
  const { method, address, headers, login, body, form, bodyPath } = request;
  const lines = headers.map(
    ({ name, value }) => 'request[' + rubyText(name) + '] = ' + expression(value, RUBY) + '\n',
  );
  if (login) {
    lines.push('request.basic_auth(' + loginArguments(login) + ')\n');
  }
  if (body.length > 0 || bodyPath !== undefined) {
    if (!takeHeader(headers, 'content-type').value) {
      // Else old versions of Ruby send the type of a form.
      lines.push("request['Content-Type'] = ''\n");
    }
    const content =
      bodyPath === undefined ? expression(body, RUBY) : 'File.binread(' + rubyText(bodyPath) + ')';
    lines.push('request.body = ' + content + '\n');
  }
  if (form) {
    lines.push(
      'request.set_form([\n' + form.map(formEntry).join('') + "], 'multipart/form-data')\n",
    );
  }
  const imports = [
    ...(usesEncoding(request, 'url') ? ['erb'] : []),
    ...(usesEncoding(request, 'json') ? ['json'] : []),
    'net/http',
  ];
  return (
    [...request.notes, ...blobNotes(request)].map((note) => '# ' + note + '\n').join('') +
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

/** Ruby only writes a type for a part with a file name. */
function formEntry({ name, type, value, path }: CopyFormPart): string {
  const content =
    path === undefined ? expression(value, RUBY) : 'File.open(' + rubyText(path) + ", 'rb')";
  const fileName = path === undefined ? 'blob' : fileNameOf(path);
  const options =
    type === undefined
      ? ''
      : ', { filename: ' + rubyText(fileName) + ', content_type: ' + rubyText(type) + ' }';
  return '  [' + rubyText(name) + ', ' + content + options + '],\n';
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
