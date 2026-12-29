// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a request as a command of cURL or wget for Bash. It can be pasted into zsh too.
import {
  allParts,
  type CopyFormPart,
  type CopyRequest,
  fixedText,
  hasBody,
  joinParts,
  mapParts,
  type Part,
  type SecretPart,
  takeHeader,
  withoutEncoding,
  withoutForm,
} from './parts';

/** For all texts together. Linux allows 131,072 bytes for one argument. */
const MAX_TEXT_BYTES = 100_000;

export function curlCommand(copied: CopyRequest): string {
  const request = withoutNul(withoutEncoding(copied));
  const { method, address, login, body, form = [], bodyPath } = request;
  const args: string[] = [];
  if (method === 'HEAD' && !hasBody(request)) {
    args.push('-I');
  } else if (method !== 'GET' || hasBody(request)) {
    args.push('-X ' + (/^[A-Z]+$/.test(method) ? method : bashText(method)));
  }
  if (needsGlobOff(copied.address)) {
    args.push('-g');
  }
  args.push(bashWord(address));
  const lines = ['curl ' + args.join(' ')];
  if (login) {
    lines.push('-u ' + bashWord(login.text));
  }
  for (const value of curlHeaders(request)) {
    lines.push('-H ' + bashWord(value));
  }
  if (body.length > 0) {
    // Not --data-binary: it reads a file when the text starts with "@".
    lines.push('--data-raw ' + bashWord(body));
  }
  for (const { name, value } of curlForm(form)) {
    lines.push((name === 'form' ? '-F ' : '--form-string ') + bashWord(value));
  }
  if (bodyPath !== undefined) {
    lines.push('--data-binary ' + bashText('@' + bodyPath));
  }
  return bashComments(request) + lines.join(' \\\n  ') + '\n';
}

export function wgetCommand(copied: CopyRequest): string {
  const request = withoutNul(withoutEncoding(withoutForm(copied)));
  const { method, address, headers, login, body, bodyPath, addressLogin } = request;
  // The address is first: old versions of Bash read "!" wrong after a text with line breaks.
  const lines = ['wget -O - ' + bashWord(address)];
  if (method !== 'GET' || hasBody(request)) {
    lines.push('--method=' + (/^[A-Z]+$/.test(method) ? method : bashText(method)));
  }
  const { split } = login ?? {};
  const hasOptions = split !== undefined && split.user.length > 0 && split.password.length > 0;
  if (hasOptions) {
    lines.push('--user=' + bashWord(split.user), '--password=' + bashWord(split.password));
  } else if (login) {
    // wget sends no login when one of both is empty.
    lines.push(
      "--header='Authorization: Basic '" +
        "\"$(printf '%s' " +
        bashWord(login.text) +
        " | base64 | tr -d '\\n')\"",
    );
  }
  if (hasOptions || addressLogin !== undefined) {
    lines.push('--auth-no-challenge');
  }
  for (const { name, value } of headers) {
    lines.push('--header=' + bashWord(joinParts([name + ': ', ...value])));
  }
  if (hasBody(request)) {
    if (!takeHeader(headers, 'content-type').value) {
      // Else wget sends the type of a form. It can send an empty type, but not none.
      lines.push("--header='Content-Type:'");
    }
    lines.push(
      bodyPath === undefined
        ? '--body-data=' + bashWord(body)
        : '--body-file=' + bashText(bodyPath),
    );
  }
  return bashComments(request) + lines.join(' \\\n  ') + '\n';
}

/**
 * cURL reads "[1-3]" and "{a,b}" in an address as more than one address. The value of a base address is
 * not known. Needs the address before withoutEncoding.
 */
export function needsGlobOff(address: readonly Part[]): boolean {
  return address.some((part) =>
    typeof part === 'string' ? /[[\]{}]/.test(part) : part.as === 'raw',
  );
}

/** The values of the option -H. */
export function curlHeaders({ headers, body, bodyPath }: CopyRequest): Part[][] {
  const values = headers.map(({ name, value }) =>
    // "Name:" removes a header, "Name;" sends an empty one.
    value.length === 0 ? [name + ';'] : joinParts([name + ': ', ...value]),
  );
  // Else cURL sends the type of a form.
  return (body.length > 0 || bodyPath !== undefined) && !takeHeader(headers, 'content-type').value
    ? [...values, ['Content-Type:']]
    : values;
}

/**
 * The parts of a form as long options of cURL. "form" reads a file when a value starts with "@" or "<",
 * and options after a ";". Inside of quotes, a text has no such meaning. "form-string" has none at all,
 * but it cannot have a type.
 */
export function curlForm(
  form: readonly CopyFormPart[],
): { name: 'form' | 'form-string'; value: Part[] }[] {
  return form.map(({ name, type, value, path }) => {
    if (path === undefined && type === undefined) {
      return { name: 'form-string', value: joinParts([name + '=', ...value]) };
    }
    const content = path === undefined ? value : [path];
    const inQuotes = content.map((part): Part =>
      typeof part === 'string' ? part.replace(/["\\]/g, '\\$&') : { ...part, inQuotes: true },
    );
    return {
      name: 'form',
      value: joinParts([
        name + (path === undefined ? '="' : '=@"'),
        ...inQuotes,
        '"' + (type === undefined ? '' : ';type=' + type),
      ]),
    };
  });
}

/** A program cannot get a NUL character in an argument. */
export function withoutNul(request: CopyRequest): CopyRequest {
  const { form } = request;
  const texts = [...allParts(request), ...(form ?? []).map(({ name }) => name)];
  const hasNul = texts.some((part) => typeof part === 'string' && part.includes('\0'));
  if (!hasNul) {
    return request;
  }
  const result = mapParts(request, (part) =>
    typeof part === 'string' ? part.replaceAll('\0', '') : part,
  );
  const note = 'A command cannot have a NUL character. It is left out.';
  return {
    ...result,
    ...(result.form
      ? { form: result.form.map((part) => ({ ...part, name: part.name.replaceAll('\0', '') })) }
      : {}),
    notes: [...request.notes, note],
  };
}

/** zsh runs a pasted comment like a command, so it must not have a character that means something. */
function bashComments(request: CopyRequest): string {
  const texts = allParts(request).map((part) => (typeof part === 'string' ? part : ''));
  const isLong = new TextEncoder().encode(texts.join('')).length > MAX_TEXT_BYTES;
  const note = 'This text is long. Linux refuses an argument with more than 128 KB.';
  return [...request.notes, ...(isLong ? [note] : [])]
    .map((text) => '# ' + text.replace(/[^\w .-]/g, '_') + '\n')
    .join('');
}

/** One word of a command: texts in single quotes, variables in double quotes, side by side. */
export function bashWord(parts: readonly Part[]): string {
  const fixed = fixedText(parts);
  if (fixed !== undefined) {
    return bashText(fixed);
  }
  let word = '';
  let isInQuotes = false;
  for (const [index, part] of parts.entries()) {
    // A ":" between two variables stays in their quotes, as in "$user:$password".
    const isColon: boolean = part === ':' && isInQuotes && index < parts.length - 1;
    const isDouble: boolean = typeof part !== 'string' || isColon;
    if (isDouble !== isInQuotes) {
      word += '"';
      isInQuotes = isDouble;
    }
    word += typeof part !== 'string' ? bashSecret(part) : isColon ? part : bashText(part);
  }
  return word + (isInQuotes ? '"' : '');
}

/** For a place in double quotes. */
function bashSecret({ secret, inQuotes }: SecretPart): string {
  return inQuotes ? "$(printf '%s' \"$" + secret + '" | sed \'s/[\\\\"]/\\\\&/g\')' : '$' + secret;
}

/**
 * A terminal can read a pasted control character as a key. Bash reads a "^" at the start of a line as a
 * command of the history, also inside of quotes, and old versions of Bash do it with a "!" after the
 * first line. ssh reads "~" at the start of a line. Such a text has escapes and only one line.
 */
export function bashText(text: string): string {
  if (!/[^\P{Cc}\n]|\n[\^~]/u.test(text) && !(text.includes('\n') && text.includes('!'))) {
    return "'" + text.replaceAll("'", "'\\''") + "'";
  }
  const escaped = text.replace(/[\\'!\p{Cc}]/gu, (char) => {
    if (char === '\\') {
      return '\\\\';
    }
    if (char === '\n') {
      return '\\n';
    }
    return Array.from(
      new TextEncoder().encode(char),
      (byte) => '\\x' + byte.toString(16).padStart(2, '0'),
    ).join('');
  });
  return "$'" + escaped + "'";
}
