// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as PHP code for the extension "curl".
import { escapeText, expression, type Language, leaveOutBody, slashComments } from './code';
import { type CopyRequest } from './parts';
import { curlHeaders } from './shell';

const PHP: Language = {
  text: phpText,
  secret: (name) => "getenv('" + name + "')",
  url: (value) => 'rawurlencode(' + value + ')',
  json: (value) => 'substr(json_encode(' + value + '), 1, -1)',
  join: ' . ',
};

export function phpCode(copied: CopyRequest): string {
  const request = leaveOutBody(copied, ['HEAD'], 'cURL');
  const { method, address, login, body } = request;
  const headers = curlHeaders(request).map((value) => expression(value, PHP));
  const options = [
    ...(method === 'HEAD'
      ? ['CURLOPT_NOBODY => true']
      : method !== 'GET' || body.length > 0
        ? ['CURLOPT_CUSTOMREQUEST => ' + phpText(method)]
        : []),
    ...(headers.length > 0
      ? [
          'CURLOPT_HTTPHEADER => [\n' +
            headers.map((header) => '        ' + header + ',\n').join('') +
            '    ]',
        ]
      : []),
    ...(login ? ['CURLOPT_USERPWD => ' + expression(login.text, PHP)] : []),
    ...(body.length > 0 ? ['CURLOPT_POSTFIELDS => ' + expression(body, PHP)] : []),
    'CURLOPT_RETURNTRANSFER => true',
  ];
  return (
    '<?php\n\n' +
    slashComments(request.notes) +
    ('$curl = curl_init(' + expression(address, PHP) + ');\n') +
    'curl_setopt_array($curl, [\n' +
    options.map((option) => '    ' + option + ',\n').join('') +
    ']);\n' +
    '$response = curl_exec($curl);\n' +
    'if ($response === false) {\n' +
    '    throw new Exception(curl_error($curl));\n' +
    '}\n' +
    'echo curl_getinfo($curl, CURLINFO_RESPONSE_CODE), "\\n", $response, "\\n";\n'
  );
}

const ESCAPES = { '"': '\\"', '\\': '\\\\', $: '\\$', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** A text in single quotes. A text with a line break or another such character needs double quotes. */
export function phpText(text: string): string {
  const escaped = escapeText(text, ESCAPES, (code) => '\\u{' + code.toString(16) + '}');
  return /\\[^"\\$]/.test(escaped.replace(/\\\\/g, ''))
    ? '"' + escaped + '"'
    : "'" + text.replace(/['\\]/g, '\\$&') + "'";
}
