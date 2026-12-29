// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as code for PowerShell, and as a command of cURL for PowerShell. Both work in Windows
// PowerShell 5.1 and in PowerShell 7.
import { disposition, hasOnlyAscii } from './code';
import {
  type CopyFormPart,
  type CopyRequest,
  fixedLogin,
  fixedText,
  hasBody,
  joinParts,
  type Part,
  type SecretPart,
  takeHeader,
  withoutAddressLogin,
  withoutEncoding,
} from './parts';
import { curlForm, curlHeaders, needsGlobOff, withoutNul } from './shell';

/** The methods of -Method. */
const METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'DELETE',
  'TRACE',
  'OPTIONS',
  'MERGE',
  'PATCH',
]);

export function powershellCode(copied: CopyRequest): string {
  const request = withoutAddressLogin(copied);
  const { method, address, login, body, form, bodyPath } = request;
  const type = takeHeader(request.headers, 'content-type');
  const notes = [...request.notes, ...(form ? ['Use PowerShell 7.'] : [])];

  const headers = type.others.map(
    ({ name, value }) => '  ' + psText(name) + ' = ' + psExpression(value) + '\n',
  );
  if (login) {
    const fixed = fixedLogin(login);
    const value =
      fixed === undefined
        ? "'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(" +
          psExpression(login.text) +
          '))'
        : psText(fixed);
    headers.push("  'Authorization' = " + value + '\n');
  }
  if (takeHeader(type.others, 'cookie').value) {
    notes.push('Windows PowerShell 5.1 does not send the header Cookie. Use PowerShell 7.');
  }

  const args = ['Invoke-WebRequest -UseBasicParsing -Uri ' + psArgument(address)];
  if (METHODS.has(method)) {
    args.push('-Method ' + method);
  } else {
    args.push('-CustomMethod ' + psText(method));
    notes.push('This method needs PowerShell 7.');
  }
  if (method === 'GET' && hasBody(request)) {
    notes.push('A body with GET needs PowerShell 7.');
  }
  let code = '';
  if (headers.length > 0) {
    code += '$headers = @{\n' + headers.join('') + '}\n';
    args.push('-Headers $headers');
  }
  if (type.value || body.length > 0 || bodyPath !== undefined) {
    // Without this option, PowerShell sends the type of a form.
    args.push('-ContentType ' + psArgument(type.value ?? []));
  }
  if (body.length > 0) {
    // Windows PowerShell does not send a text as UTF-8.
    code += '$body = [Text.Encoding]::UTF8.GetBytes(' + psExpression(body) + ')\n';
    args.push('-Body $body');
  } else if (form) {
    code += '$form = [System.Net.Http.MultipartFormDataContent]::new()\n';
    code += form.map(psFormPart).join('');
    args.push('-Body $form');
  } else if (bodyPath !== undefined) {
    // -InFile reads these characters as a pattern.
    args.push(
      /[[\]*?`]/.test(bodyPath)
        ? '-Body ([IO.File]::ReadAllBytes(' + psFullPath(bodyPath) + '))'
        : '-InFile ' + psArgument([bodyPath]),
    );
  }
  return psComments(notes) + code + args.join(' ') + '\n';
}

/** The classes of .NET do not know the current folder of PowerShell. */
function psFullPath(path: string): string {
  return '(Convert-Path -LiteralPath ' + psArgument([path]) + ')';
}

function psFormPart(part: CopyFormPart): string {
  const { type, value, path } = part;
  const content =
    path === undefined
      ? 'ByteArrayContent]::new([Text.Encoding]::UTF8.GetBytes(' + psExpression(value) + '))'
      : 'StreamContent]::new([IO.File]::OpenRead(' + psFullPath(path) + '))';
  const text = disposition(part);
  // .NET writes these headers as Latin-1, so each character stands for one byte of the UTF-8 text.
  const header = hasOnlyAscii([text])
    ? psArgument([text])
    : '[Text.Encoding]::GetEncoding(28591).GetString([Text.Encoding]::UTF8.GetBytes(' +
      psText(text) +
      '))';
  const add = (name: string, header: string): string =>
    "[void]$part.Headers.TryAddWithoutValidation('" + name + "', " + header + ')\n';
  return (
    '$part = [System.Net.Http.' +
    content +
    '\n' +
    add('Content-Disposition', header) +
    (type === undefined ? '' : add('Content-Type', psText(type))) +
    '$form.Add($part)\n'
  );
}

/** Windows allows 32,767 characters for the command line, with the path of the program. */
const MAX_COMMAND_LENGTH = 30_000;

/** cURL 7.88 reads at most 100 KB for one line of a config file. */
const MAX_CONFIG_BYTES = 100_000;

/** A text of the request for cURL. */
interface CurlText {
  /** On the command line. The address has no option. */
  option: string;
  /** In a config file. */
  name: string;
  value: Part[];
}

export function curlPowerShellCommand(copied: CopyRequest): string {
  const request = withoutNul(withoutEncoding(copied));
  const { method, address, login, body, form = [], bodyPath } = request;
  const texts: CurlText[] = [
    { option: '', name: 'url', value: address },
    ...(login ? [{ option: '-u ', name: 'user', value: login.text }] : []),
    ...curlHeaders(request).map((value) => ({ option: '-H ', name: 'header', value })),
    ...(body.length > 0 ? [{ option: '--data-raw ', name: 'data-raw', value: body }] : []),
    ...(bodyPath === undefined
      ? []
      : [{ option: '--data-binary ', name: 'data-binary', value: ['@' + bodyPath] }]),
  ];
  const parts = curlForm(form).map(({ name, value }): CurlText => ({
    option: name === 'form' ? '-F ' : '--form-string ',
    name,
    value,
  }));
  const args: { option: string; text: string }[] = [];
  const piped: CurlText[] = [];
  let length = 0;
  // cURL reads the pipe before the other options. Some servers need the order of the parts, so all parts
  // of a form take the same way.
  for (const group of [...texts.map((one) => [one]), parts]) {
    const safe = group.flatMap(({ option, value }) => {
      const text = fixedText(value);
      return text !== undefined && isSafeArgument(text) ? [{ option, text }] : [];
    });
    // With the option, two quotes and spaces.
    const size = safe.reduce((sum, { text }) => sum + escapeQuotes(text).length + 15, 0);
    if (safe.length === group.length && length + size <= MAX_COMMAND_LENGTH) {
      args.push(...safe);
      length += size;
    } else {
      piped.push(...group);
    }
  }
  const configLines = piped.map(configLine);
  const notes = [...request.notes];
  if (configLines.some((line) => new TextEncoder().encode(line).length > MAX_CONFIG_BYTES)) {
    notes.push('This text is long. Some versions of cURL refuse a line with more than 100 KB.');
  }
  const hasQuote = args.some(({ text }) => text.includes('"'));

  const options = [
    ...(piped.length > 0 ? ['--config -'] : []),
    ...(method === 'HEAD' && !hasBody(request)
      ? ['-I']
      : method !== 'GET' || hasBody(request)
        ? ['-X ' + (/^[A-Z]+$/.test(method) ? method : psText(method))]
        : []),
    ...(needsGlobOff(copied.address) ? ['-g'] : []),
  ];
  const words = args.map(({ option, text }) => {
    return option + psArgument([hasQuote ? escapeQuotes(text) : text]);
  });
  // The address, or the first option, is in the line of the program.
  const command = (indent: string): string =>
    ['curl.exe', ...options, ...words.slice(0, 1)].join(' ') +
    words
      .slice(1)
      .map((word) => ' `\n' + indent + word)
      .join('');
  if (piped.length === 0 && !hasQuote) {
    return psComments(notes) + command('  ') + '\n';
  }
  const lines = [
    ...(hasQuote ? ["$PSNativeCommandArgumentPassing = 'Legacy'"] : []),
    // Windows PowerShell pipes ASCII to a program.
    ...(piped.length > 0 ? ['$OutputEncoding = [Text.UTF8Encoding]::new($false)'] : []),
    ...(piped.some(({ value }) => fixedText(value) === undefined) ? [ESCAPE_FUNCTION] : []),
    // Windows PowerShell can write a byte order mark first. It only breaks an empty line.
    (piped.length > 0 ? ["''", ...configLines].join(',\n  ') + ' |\n  ' : '') + command('    '),
  ];
  return psComments(notes) + '& {\n  ' + lines.join('\n  ') + '\n}\n';
}

/** Writes the value of a variable for a config file of cURL. */
const ESCAPE_FUNCTION =
  'function Escape($text) { ' +
  "$text -replace '[\"\\\\]', '\\$0' -replace '\\n', '\\n' -replace '\\r', '\\r' }";

/**
 * Can every PowerShell give this text to a program? Windows PowerShell only puts quotes around a text
 * when it finds white space after an even number of quotes, also when they are escaped, and it does
 * not escape a "\" at the end. Else a part of the text would become options of cURL. Some versions of
 * cURL for Windows read arguments in the code page of the system, so only ASCII is safe.
 */
function isSafeArgument(text: string): boolean {
  if (/[^\p{ASCII}]/u.test(text) || (/\s/.test(text) && text.endsWith('\\'))) {
    return false;
  }
  return (
    !text.includes('"') ||
    !/\s/.test(text) ||
    text.split('"').some((piece, index) => index % 2 === 0 && /[ \t\r\n]/.test(piece))
  );
}

/** For the command line of Windows: each "\" before a quote is written twice. */
function escapeQuotes(text: string): string {
  return text.replace(/\\+"?|"/g, (found) =>
    found.endsWith('"') ? found.slice(0, -1).repeat(2) + '\\"' : found,
  );
}

const CONFIG_ESCAPES: Readonly<Record<string, string>> = {
  '\t': '\\t',
  '\n': '\\n',
  '\v': '\\v',
  '\r': '\\r',
};

/** A line of a config file of cURL. The program reads it from the pipe, not from its arguments. */
function configLine({ name, value }: CurlText): string {
  const line = joinParts([
    name + ' = "',
    ...value.map((part) =>
      typeof part === 'string'
        ? part.replace(/[\\"\t\n\v\r]/g, (char) => CONFIG_ESCAPES[char] ?? '\\' + char)
        : part,
    ),
    '"',
  ]);
  return psArgument(line, ({ secret, inQuotes }) =>
    inQuotes
      ? '(Escape ($env:' + secret + " -replace '[\"\\\\]', '\\$0'))"
      : '(Escape $env:' + secret + ')',
  );
}

function psComments(notes: readonly string[]): string {
  return notes.map((note) => '# ' + note + '\n').join('');
}

type SecretText = (part: SecretPart) => string;

/** An expression as the value of a parameter. */
function psArgument(parts: readonly Part[], secretText: SecretText = psSecret): string {
  const texts = psTerms(parts, secretText);
  const isSimple = texts.length === 1 && /^['$]/.test(texts[0] ?? '');
  return isSimple ? texts.join('') : '(' + texts.join(' + ') + ')';
}

function psExpression(parts: readonly Part[]): string {
  return psTerms(parts, psSecret).join(' + ');
}

function psTerms(parts: readonly Part[], secretText: SecretText): string[] {
  return parts.length === 0
    ? ["''"]
    : parts.flatMap((part) => (typeof part === 'string' ? psTextTerms(part) : [secretText(part)]));
}

function psSecret({ secret, as }: SecretPart): string {
  const value = '$env:' + secret;
  switch (as) {
    case 'raw':
      return value;
    case 'url':
      return '[uri]::EscapeDataString(' + value + ')';
    case 'json':
      return '((ConvertTo-Json ([string]' + value + ')) -replace \'^"|"$\')';
  }
}

/**
 * Texts in single quotes. PowerShell reads typographic quotes like normal ones, so they are doubled
 * too. A terminal can read a pasted control character as a key, so it is written as its number. The
 * first one is always a text: a number of a character before a "+" would be added like a number.
 */
function psTextTerms(text: string): string[] {
  return text.split(/([^\P{Cc}\n])/u).flatMap((piece, index) => {
    if (index % 2 === 1) {
      return ['[char]' + String(piece.charCodeAt(0))];
    }
    return piece === '' && index > 0
      ? []
      : ["'" + piece.replace(/['\u{2018}-\u{201b}]/gu, '$&$&') + "'"];
  });
}

export function psText(text: string): string {
  return psTextTerms(text).join(' + ');
}
