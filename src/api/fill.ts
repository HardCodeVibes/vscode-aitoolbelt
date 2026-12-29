// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: writes the HTTP text of an endpoint, with examples and placeholders. All texts of the file are
// untrusted: they never make a new line in the head or a placeholder of another type.
import { API_PLACEHOLDER_TYPES, parseTemplate } from '../prompts/template';
import { isData } from './data';
import { TOKEN } from './httpText';
import { endsWithPartType, hasFormLines, isFormName } from './multipart';
import { escapeTemplate, NumberText, placeholderName, Sampler } from './sample';
import {
  type ApiBody,
  type ApiOperation,
  type ApiParameter,
  JSON_TYPE,
  type Schema,
} from './types';

const LINE_BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
/** Everything that is not allowed in the value of a cookie. */
const NOT_IN_COOKIE = /[^\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]/gu;
export const FORM_TYPE = /^application\/x-www-form-urlencoded\s*(?:;|$)/i;
/** Bodies that are never one file: texts, XML, and forms with several parts. */
const NO_FILE_TYPE = /^(?:text|multipart)\/|^[^;]*[/+]xml\s*(?:;|$)/i;
const FULL_TYPE = /^[^/;\s]+\/[^/;\s]+\s*(?:;|$)/;
const NO_BODY = new Set(['GET', 'HEAD', 'TRACE']);
/** The sender writes these headers. */
const SENDER_HEADERS = new Set(['host', 'content-length', 'transfer-encoding']);

/** A server of the OpenAPI file, or one that the user typed: only that one can have placeholders. */
export interface RequestServer {
  url: string;
  typed: boolean;
}

/** Names of placeholders. Two different values never share one. */
class Names {
  private readonly used = new Set<string>();
  /** The next number to try. Without it, many equal names would take forever. */
  private readonly numbers = new Map<string, number>();
  private readonly byOriginal = new Map<string, string>();

  /** A new name for one value, for example of a login. */
  reserve(name: string): string {
    let free = name;
    let number = this.numbers.get(name) ?? 2;
    while (this.used.has(free)) {
      free = name + '_' + String(number++);
    }
    this.numbers.set(name, number);
    this.used.add(free);
    return free;
  }

  /** The placeholder of a name in the file. The same name always gives the same placeholder. */
  readonly placeholder = (original: string): string => {
    let name = this.byOriginal.get(original);
    if (name === undefined) {
      name = this.reserve(placeholderName(original));
      this.byOriginal.set(original, name);
    }
    return '${' + name + '}';
  };
}

/** The headers in their order. The first one with a name wins. */
class Headers {
  readonly lines: string[] = [];
  private readonly names = new Set<string>();

  /** The value is text of a template. */
  add(name: string, value: string): void {
    const key = name.toLowerCase();
    if (TOKEN.test(name) && value !== '' && !this.names.has(key)) {
      this.names.add(key);
      this.lines.push(name + ': ' + value);
    }
  }

  has(name: string): boolean {
    return this.names.has(name);
  }
}

export function fillRequest(operation: ApiOperation, server: RequestServer | undefined): string {
  const { endpoint, responses } = operation;
  const names = new Names();
  for (const { name } of server?.typed ? parseApi(server.url).placeholders : []) {
    names.reserve(name);
  }
  const start = readBase(server).isRelative ? '${' + names.reserve('baseUrl') + '}' : '';
  const login = readSecurity(operation, names);

  const sampler = new Sampler(names.placeholder);
  const parameters = operation.parameters.filter(({ name }) => sampler.spend(name));
  const valuesOf = (place: ApiParameter['in']) =>
    parameters
      .filter((parameter) => parameter.in === place)
      .map((parameter) => ({
        name: parameter.name,
        values: parameterValues(parameter, sampler, names),
      }));

  const inPath = new Map(
    parameters.filter(({ in: place }) => place === 'path').map((item) => [item.name, item]),
  );
  const path = fillAddress(endpoint.path, (name) => {
    const parameter = inPath.get(name);
    const text = parameter
      ? parameterValues(parameter, sampler, names).map(encodeTemplate).join(',')
      : '';
    // "." and ".." would change the path.
    return /^\.{0,2}$/.test(text) ? names.placeholder(name) : text;
  });
  const query = [
    ...valuesOf('query').flatMap(({ name, values }) =>
      values.map((value) => encode(name) + '=' + encodeTemplate(value)),
    ),
    ...login.query,
  ].join('&');
  const separator = query === '' ? '' : path.includes('?') ? '&' : '?';
  const address = start + serverText(server, names) + path + separator + query;

  const headers = new Headers();
  const cookies = [
    ...login.cookies,
    ...valuesOf('cookie')
      .filter(({ name }) => TOKEN.test(name))
      .map(({ name, values }) => ({ name, value: values.map(encodeCookie).join(',') }))
      .filter(({ value }) => value !== '')
      .map(({ name, value }) => name + '=' + value),
  ].join('; ');
  for (const { name, value } of login.headers) {
    headers.add(name, value);
  }
  if (login.cookies.length > 0) {
    headers.add('Cookie', cookies);
  }
  const body = NO_BODY.has(endpoint.method) ? undefined : operation.body;
  const isFile = body !== undefined && isFileBody(body, sampler);
  // "*/*" is a pattern and no type.
  if (body && !body.contentType.includes('*')) {
    headers.add('Content-Type', headerText(body.contentType));
  } else if (isFile) {
    headers.add('Content-Type', 'application/octet-stream');
  }
  const answer = responses.find(
    ({ status, contentType }) => status.startsWith('2') && contentType !== undefined,
  );
  headers.add('Accept', headerText(answer?.contentType ?? ''));
  for (const parameter of parameters) {
    const { name } = parameter;
    const key = name.toLowerCase();
    if (
      parameter.in !== 'header' ||
      !parameter.required ||
      headers.has(key) ||
      SENDER_HEADERS.has(key)
    ) {
      continue;
    }
    if (key === 'authorization') {
      headers.add(name, '${' + names.reserve('token') + ':secret}');
      continue;
    }
    const value = mapTemplate(parameterValues(parameter, sampler, names).join(','), cleanHeader);
    headers.add(name, value === '' ? names.placeholder(name) : value);
  }
  headers.add('Cookie', cookies);

  const head = [endpoint.method + ' ' + address, ...headers.lines].join('\n');
  const bodyText = isFile ? uploadField('file', names) : body ? fillBody(body, sampler, names) : '';
  return bodyText === '' ? head : head + '\n\n' + bodyText;
}

/** The server as text of a template, for the address of a request. "" or "/..." for a relative one. */
export function serverText(server: RequestServer | undefined, names = new Names()): string {
  const { url } = readBase(server);
  return server?.typed ? mapTemplate(url, encodeLiteral) : fillAddress(url, names.placeholder);
}

/** The address of the server without the last "/". A relative one starts with "/" or is empty. */
function readBase(server: RequestServer | undefined): { url: string; isRelative: boolean } {
  const text = server?.url.trim() ?? '';
  // The argument of a placeholder can have any character, so only its place counts.
  let shape = text;
  for (const { range } of server?.typed ? parseApi(text).placeholders : []) {
    const place = '{' + '_'.repeat(range.end - range.start - 2) + '}';
    shape = shape.slice(0, range.start) + place + shape.slice(range.end);
  }
  const end = shape.search(/[?#]/);
  const url = (end < 0 ? text : text.slice(0, end)).replace(/\/$/, '');
  if (url.startsWith('//')) {
    return { url: 'https:' + url, isRelative: false };
  }
  // A variable at the start holds the whole address.
  if (/^(?:[^/]+:\/\/|\{[^{}]+\})/.test(shape)) {
    return { url, isRelative: false };
  }
  const path = url.replace(/^\.?\//, '');
  return { url: path === '' || path === '.' ? '' : '/' + path, isRelative: true };
}

function readSecurity({ security }: ApiOperation, names: Names) {
  const headers: { name: string; value: string }[] = [];
  const query: string[] = [];
  const cookies: string[] = [];
  let hasAuthorization = false;
  for (const item of security) {
    if (item.kind === 'apiKey') {
      if (item.in !== 'query' && !TOKEN.test(item.name)) {
        continue;
      }
      const value = '${' + names.reserve('apiKey') + ':secret}';
      if (item.in === 'header') {
        headers.push({ name: item.name, value });
      } else if (item.in === 'query') {
        query.push(encode(item.name) + '=' + value);
      } else {
        cookies.push(item.name + '=' + value);
      }
    } else if (!hasAuthorization) {
      hasAuthorization = true;
      const value =
        item.kind === 'bearer'
          ? 'Bearer ${' + names.reserve('token') + ':secret}'
          : 'Basic ${' + names.reserve('user') + '}:${' + names.reserve('password') + ':secret}';
      headers.push({ name: 'Authorization', value });
    }
  }
  return { headers, query, cookies };
}

/** The values as text of a template. A list has several. [] = the parameter is left out. */
function parameterValues(parameter: ApiParameter, sampler: Sampler, names: Names): string[] {
  const { name, required, schema, example } = parameter;
  const value = sampler.example(schema, example, !required);
  const values = (Array.isArray(value) ? (value as unknown[]) : [value]).filter(
    (entry) => entry !== undefined && entry !== null,
  );
  return values.length === 0 && required ? [names.placeholder(name)] : values.map(valueText);
}

function valueText(value: unknown): string {
  return typeof value === 'string' ? value : toJson(value, '');
}

/** Fills "{name}" and encodes what would end the address or start a placeholder. */
function fillAddress(template: string, valueOf: (name: string) => string): string {
  let result = '';
  let end = 0;
  for (const match of template.matchAll(/\{([^{}]+)\}/g)) {
    result += encodeLiteral(template.slice(end, match.index)) + valueOf(match[1] ?? '');
    end = match.index + match[0].length;
  }
  return result + encodeLiteral(template.slice(end));
}

function encodeLiteral(text: string): string {
  return text.toWellFormed().replace(/[\s\p{Cc}#]|\$(?=\{|$)/gu, (char) => encode(char));
}

function encode(text: string): string {
  return encodeURIComponent(text.toWellFormed());
}

function parseApi(template: string) {
  return parseTemplate(template, API_PLACEHOLDER_TYPES);
}

/** Changes only the text and keeps the placeholders. */
function mapTemplate(template: string, change: (text: string) => string): string {
  return parseApi(template)
    .parts.map((part) =>
      part.kind === 'text'
        ? escapeTemplate(change(part.text))
        : template.slice(part.placeholder.range.start, part.placeholder.range.end),
    )
    .join('');
}

function encodeTemplate(template: string): string {
  return mapTemplate(template, encode);
}

function encodeCookie(template: string): string {
  return mapTemplate(template, (text) =>
    text.toWellFormed().replace(NOT_IN_COOKIE, (char) => encode(char)),
  );
}

function cleanHeader(text: string): string {
  return text.replace(LINE_BREAKS, ' ').trim();
}

function headerText(text: string): string {
  return escapeTemplate(cleanHeader(text));
}

/**
 * The whole body is one file: its type is no text and no form, and its schema says nothing else. Without a
 * schema, a text as example is the body.
 */
function isFileBody({ contentType, schema, example }: ApiBody, sampler: Sampler): boolean {
  const type = cleanHeader(contentType);
  return (
    FULL_TYPE.test(type) &&
    ![JSON_TYPE, FORM_TYPE, NO_FILE_TYPE].some((other) => other.test(type)) &&
    (Object.keys(schema).length === 0 ? typeof example !== 'string' : sampler.isFile(schema))
  );
}

function uploadField(name: string, names: Names): string {
  return '${' + names.reserve(placeholderName(name)) + ':upload}';
}

/** One line per field, and one per entry of a list of simple values. */
function fillForm(
  { schema, example, encoding = {} }: ApiBody,
  sampler: Sampler,
  names: Names,
): string {
  return sampler
    .formFields(schema, example)
    .filter(({ name }) => isFormName(name))
    .flatMap(({ name, isFile, value }) => {
      const type = Object.hasOwn(encoding, name) ? encoding[name] : undefined;
      const line = (text: string, partType = type) =>
        escapeTemplate(name) + '=' + text + (partType === undefined ? '' : ';type=' + partType);
      if (isFile) {
        return [line(uploadField(name, names))];
      }
      const values: unknown[] = Array.isArray(value) ? value : [value];
      if (!values.every(isSimple)) {
        return [line(toJson(value, ''), type ?? 'application/json')];
      }
      return values.map((entry) => {
        const text = valueText(entry);
        return line(/[\r\n]/.test(text) || endsWithPartType(text) ? names.placeholder(name) : text);
      });
    })
    .join('\n');
}

function isSimple(value: unknown): boolean {
  return typeof value !== 'object' || value === null || value instanceof NumberText;
}

function fillBody(body: ApiBody, sampler: Sampler, names: Names): string {
  const { contentType, schema, example } = body;
  if (hasFormLines(cleanHeader(contentType))) {
    return fillForm(body, sampler, names);
  }
  const isJson = JSON_TYPE.test(contentType);
  const isForm = FORM_TYPE.test(contentType);
  if (typeof example === 'string' && (!isJson || isJsonText(example, schema))) {
    return sampler.spend(example) ? escapeTemplate(example) : '';
  }
  if (!isJson && !isForm) {
    return '';
  }
  const value = sampler.example(schema, example) ?? sampler.sample(schema, 'body');
  if (isJson) {
    return value === undefined ? '' : toJson(value);
  }
  return isData(value) && !(value instanceof NumberText)
    ? Object.entries(value)
        .flatMap(([name, field]) =>
          (Array.isArray(field) ? (field as unknown[]) : [field]).map(
            (entry) => encodeTemplate(name) + '=' + encodeTemplate(valueText(entry)),
          ),
        )
        .join('&')
    : '';
}

/** Some files have the example of an object or a list as JSON text. */
function isJsonText(example: string, schema: Schema): boolean {
  if (schema['type'] === 'string' || !/^\s*[[{]/.test(example)) {
    return false;
  }
  try {
    JSON.parse(example);
    return true;
  } catch {
    return false;
  }
}

/** Like JSON.stringify, but a NumberText has no quotes. */
function toJson(value: unknown, step = '  ', indent = '\n'): string {
  if (value instanceof NumberText) {
    return value.text;
  }
  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value);
  }
  const inner = step === '' ? '' : indent + step;
  const [open, close, items] = Array.isArray(value)
    ? ['[', ']', value.map((entry) => toJson(entry, step, inner))]
    : [
        '{',
        '}',
        Object.entries(value).map(
          ([key, entry]) =>
            JSON.stringify(key) + (step === '' ? ':' : ': ') + toJson(entry, step, inner),
        ),
      ];
  return items.length === 0
    ? open + close
    : open + inner + items.join(',' + inner) + (step === '' ? '' : indent) + close;
}
