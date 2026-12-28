// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: what agents read about the endpoints of an OpenAPI file, with few tokens. All texts of the
// file come from strangers, so each of them stays on its line.

import type { Parsed } from '../bridge/checks';
import type { EndpointsArgs } from '../workflows/agent/toolArgs';
import type { ApiDocument } from './openapi';
import { cut, type NameOf, oneLine, schemaText } from './schemaText';
import type { ApiEndpoint, ApiInfo, ApiOperation, Schema } from './types';

const PAGE_SIZE = 50;
const NEAREST = 3;
/** All lines of a page together. With the other parts, a page has fewer than 10,000 characters. */
const MAX_LINES_LENGTH = 8500;
/** What the shortest format of a line adds to the method and the path, with the line break. */
const SHORTEST_REST = 35;
/** The title of an endpoint is cut, so that its line gets about so long. */
const LINE_LENGTH = 160;
const MIN_TITLE_LENGTH = 20;
const MAX_NAME_LENGTH = 60;
const MAX_LISTED_STATUSES = 10;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_SHORT_TEXT_LENGTH = 100;
/** The shorter ones are used when all parts of an endpoint are too long together. */
const SCHEMA_LENGTHS = [3000, 1500, 700, 300];
/** The details of all endpoints of a call. */
const MAX_DETAILS_LENGTH = 16_000;
const CUT_NOTE = '\n(cut, the rest is not shown)';
const MAX_NOTES = 3;
const MAX_NOTE_LENGTH = 200;
/** Characters of an id that are compared to find the nearest ones. */
const COMPARED_LENGTH = 200;

const shortLine = (text: string, max: number): string => cut(oneLine(text), max);
const quoted = (text: string, max: number): string => JSON.stringify(shortLine(text, max));

function notes(problems: readonly string[]): string[] {
  const more = problems.length - MAX_NOTES;
  return [
    ...problems.slice(0, MAX_NOTES).map((text) => 'note: ' + shortLine(text, MAX_NOTE_LENGTH)),
    ...(more > 0 ? ['note: ' + String(more) + ' more problems'] : []),
  ];
}

/** How much of an endpoint its line shows. */
interface LineFormat {
  hasTitle: boolean;
  /** Of the tags and the operation id. 0: they are left out. */
  nameLength: number;
  /** Of the name of the body. 0: it is left out. */
  bodyLength: number;
}

const FULL_LINE: LineFormat = {
  hasTitle: true,
  nameLength: MAX_NAME_LENGTH,
  bodyLength: MAX_NAME_LENGTH,
};
/** The first one that fits is used for all lines of a page. */
const LINE_FORMATS: readonly LineFormat[] = [
  FULL_LINE,
  ...[MAX_NAME_LENGTH, 30, 15].map((length) => ({
    hasTitle: false,
    nameLength: length,
    bodyLength: length,
  })),
  // The name of the body says the most when there is not much room.
  ...[30, 15, 0].map((bodyLength) => ({ hasTitle: false, nameLength: 0, bodyLength })),
];
const MIN_STATUS_LENGTH = 15;

/** For example: POST /carts addCart [Carts] "Add a cart" body:Cart -> 201,404 */
export function endpointLine(
  operation: ApiOperation,
  nameOf: NameOf,
  { hasTitle, nameLength, bodyLength } = FULL_LINE,
): string {
  const { endpoint, body, responses } = operation;
  const { id, operationId = '', tags, title, deprecated } = endpoint;
  const statuses = responses.slice(0, MAX_LISTED_STATUSES).map(({ status }) => status);
  const hasNames = nameLength > 0;
  const before = [
    oneLine(id),
    hasNames ? shortLine(operationId, nameLength) : '',
    hasNames && tags.length > 0 ? '[' + shortLine(tags.join(', '), nameLength) + ']' : '',
  ];
  const after = [
    bodyLength > 0 && body ? 'body:' + cut(schemaText(body.schema, nameOf, 0), bodyLength) : '',
    statuses.length > 0
      ? '-> ' + shortLine(statuses.join(','), Math.max(nameLength, MIN_STATUS_LENGTH))
      : '',
    deprecated ? 'deprecated' : '',
  ];
  const room = LINE_LENGTH - [...before, ...after].join(' ').length;
  // Without a summary, the title is the operation id.
  const shownTitle =
    !hasTitle || title === '' || title === operationId
      ? ''
      : quoted(title, Math.max(room, MIN_TITLE_LENGTH));
  return [...before, shownTitle, ...after].filter((part) => part !== '').join(' ');
}

/** The type with as many levels as fit, else with as many fields as fit. */
function fittingSchema(schema: Schema, nameOf: NameOf, maxLength: number): string {
  for (const levels of [3, 2, 1]) {
    const text = schemaText(schema, nameOf, levels);
    if (text.length <= maxLength) {
      return text;
    }
  }
  let best: string | undefined;
  let low = 1;
  let high = maxLength;
  while (low <= high) {
    const fields = Math.floor((low + high) / 2);
    const text = schemaText(schema, nameOf, 1, fields);
    if (text.length <= maxLength) {
      best = text;
      low = fields + 1;
    } else {
      high = fields - 1;
    }
  }
  return best ?? cut(schemaText(schema, nameOf, 0), maxLength);
}

function loginText({ security, hasUnsupportedLogin }: ApiOperation): string {
  const parts = security.map((login) =>
    login.kind === 'apiKey'
      ? 'apiKey in ' + login.in + ' ' + shortLine(login.name, MAX_SHORT_TEXT_LENGTH)
      : login.kind,
  );
  if (hasUnsupportedLogin) {
    parts.push('not supported, see note');
  }
  return parts.length > 0 ? parts.join(' and ') : 'none';
}

function detailLines(operation: ApiOperation, nameOf: NameOf, schemaLength: number): string[] {
  const { description, parameters, body, responses, problems } = operation;
  const typed = (contentType: string | undefined, schema: Schema | undefined): string =>
    [
      shortLine(contentType ?? '', MAX_SHORT_TEXT_LENGTH),
      schema ? fittingSchema(schema, nameOf, schemaLength) : '',
    ]
      .filter((part) => part !== '')
      .join(': ');
  return [
    endpointLine(operation, nameOf),
    ...(oneLine(description) === ''
      ? []
      : ['description: ' + shortLine(description, MAX_DESCRIPTION_LENGTH)]),
    // Before the long parts: very long details are cut at their end.
    'login: ' + loginText(operation),
    ...notes(problems),
    ...parameters.map(
      ({ name, in: place, required, schema }) =>
        place +
        ' ' +
        shortLine(name, MAX_SHORT_TEXT_LENGTH) +
        ': ' +
        fittingSchema(schema, nameOf, schemaLength) +
        (required ? ' required' : ''),
    ),
    ...(body ? [(body.required ? 'body ' : 'body? ') + typed(body.contentType, body.schema)] : []),
    ...responses.map((response) =>
      [
        shortLine(response.status, MAX_SHORT_TEXT_LENGTH),
        response.description === '' ? '' : quoted(response.description, MAX_SHORT_TEXT_LENGTH),
        typed(response.contentType, response.schema),
      ]
        .filter((part) => part !== '')
        .join(' '),
    ),
  ];
}

/** Everything that a request needs, and what comes back. */
export function endpointDetails(
  operation: ApiOperation,
  nameOf: NameOf,
  maxLength = MAX_DETAILS_LENGTH,
): string {
  let text = '';
  for (const schemaLength of SCHEMA_LENGTHS) {
    text = detailLines(operation, nameOf, schemaLength).join('\n');
    if (text.length <= maxLength) {
      return text;
    }
  }
  return text.slice(0, maxLength - CUT_NOTE.length) + CUT_NOTE;
}

/** How much of "total" each text gets. Short texts leave their rest to the long ones. */
function fairLengths(lengths: readonly number[], total: number): number[] {
  const shares = [...lengths];
  let left = total;
  const byLength = [...lengths.entries()].sort(([, one], [, other]) => one - other);
  for (const [position, [index, length]] of byLength.entries()) {
    const share = Math.min(length, Math.floor(left / (byLength.length - position)));
    shares[index] = share;
    left -= share;
  }
  return shares;
}

/** How many characters must change to make "a" to "b" (Levenshtein). */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const replaced = (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(replaced, (row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** The ids that look most like the given one. Agents also give the operation id. */
function nearestIds(endpoints: readonly ApiEndpoint[], wanted: string): string[] {
  const comparable = (text: string): string => text.slice(0, COMPARED_LENGTH).toLowerCase();
  const target = comparable(wanted);
  return endpoints
    .map(({ id, operationId }) => ({
      id: oneLine(id),
      distance: Math.min(
        ...[id, operationId ?? id].map((text) => distance(target, comparable(text))),
      ),
    }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, NEAREST)
    .map(({ id }) => id);
}

/** The details of the endpoints with these ids. An error if there is none of them. */
export async function detailsText(
  document: ApiDocument,
  ids: readonly string[],
): Promise<Parsed<string>> {
  const { info, nameOf } = document;
  const { endpoints } = info;
  const found: ApiOperation[] = [];
  const unknown: string[] = [];
  for (const wanted of ids) {
    // The agent read the id on one line.
    const endpoint = endpoints.find(({ id }) => oneLine(id) === oneLine(wanted));
    const operation = endpoint && (await document.operation(endpoint.id));
    if (operation) {
      found.push(operation);
    } else {
      const nearest = nearestIds(endpoints, wanted).map((id) => JSON.stringify(id));
      unknown.push(
        quoted(wanted, COMPARED_LENGTH) +
          ' does not exist.' +
          (nearest.length > 0 ? ' Nearest: ' + nearest.join(', ') : ''),
      );
    }
  }
  if (unknown.length > 0) {
    unknown.push(
      endpoints.length > 0
        ? 'Try once with one of these ids, then stop and tell the user.'
        : 'This file has no endpoints. Stop and tell the user.',
    );
  }
  const total = Math.max(0, MAX_DETAILS_LENGTH - unknown.join('\n\n').length);
  const full = found.map((operation) => endpointDetails(operation, nameOf));
  const lengths = fairLengths(
    full.map(({ length }) => length),
    total,
  );
  const details = found.map((operation, index) =>
    endpointDetails(operation, nameOf, lengths[index]),
  );
  const text = [...details, ...unknown].join('\n\n');
  return found.length > 0 ? { ok: true, value: text } : { ok: false, error: text };
}

/** For example: "Shop API" 2.4.0, 9 endpoints */
export function apiHead({ title, version, endpoints }: ApiInfo): string {
  const count = endpoints.length;
  return [
    quoted(title, MAX_SHORT_TEXT_LENGTH) + ' ' + shortLine(version, MAX_NAME_LENGTH),
    String(count) + (count === 1 ? ' endpoint' : ' endpoints'),
  ].join(', ');
}

function matches(endpoint: ApiEndpoint, { tag, method, text }: EndpointsArgs): boolean {
  const lower = (value: string): string => oneLine(value).toLowerCase();
  const { path, title, operationId = '', tags } = endpoint;
  return (
    (tag === undefined || tags.some((name) => lower(name) === lower(tag))) &&
    (method === undefined || endpoint.method === method) &&
    (text === undefined ||
      [path, title, operationId].some((value) => lower(value).includes(lower(text))))
  );
}

/**
 * The endpoints of each page. Only the paths count, so the pages stay the same without reading all
 * endpoints. A path is never cut, so a page with very long paths has fewer endpoints.
 */
function pagesOf(endpoints: readonly ApiEndpoint[]): ApiEndpoint[][] {
  let page: ApiEndpoint[] = [];
  const pages = [page];
  let left = MAX_LINES_LENGTH;
  for (const endpoint of endpoints) {
    const length = oneLine(endpoint.id).length + SHORTEST_REST;
    if (page.length > 0 && (page.length === PAGE_SIZE || length > left)) {
      page = [];
      pages.push(page);
      left = MAX_LINES_LENGTH;
    }
    page.push(endpoint);
    left -= length;
  }
  return pages;
}

/** The lines of a page in the longest format that fits. */
function fittingLines(operations: readonly ApiOperation[], nameOf: NameOf): string[] {
  let lines: string[] = [];
  for (const format of LINE_FORMATS) {
    lines = operations.map((operation) => endpointLine(operation, nameOf, format));
    if (lines.join('\n').length <= MAX_LINES_LENGTH) {
      break;
    }
  }
  return lines;
}

/**
 * One line per endpoint of a page. Only these endpoints are read in full. "workflows" says where the
 * workflows of the file are. It is on the first page.
 */
export async function endpointsPage(
  document: ApiDocument,
  args: EndpointsArgs,
  workflows = '',
): Promise<Parsed<string>> {
  const { info, nameOf } = document;
  const { path, tag, method, text, page } = args;
  const found = info.endpoints.filter((endpoint) => matches(endpoint, args));
  const pages = pagesOf(found);
  const endpoints = pages[page - 1];
  if (!endpoints) {
    return {
      ok: false,
      error: 'The last page is ' + String(pages.length) + '. Do not ask for a later one.',
    };
  }
  const isFiltered = [tag, method, text].some((filter) => filter !== undefined);
  const head = apiHead(info) + (isFiltered ? ', ' + String(found.length) + ' found' : '');
  if (isFiltered && found.length === 0) {
    return { ok: true, value: head + '\nTry once with fewer filters, then stop.' };
  }
  const operations: ApiOperation[] = [];
  for (const { id } of endpoints) {
    const operation = await document.operation(id);
    if (operation) {
      operations.push(operation);
    }
  }
  const isFirst = page === 1;
  const count = 'Page ' + String(page) + ' of ' + String(pages.length) + '.';
  // JSON.stringify leaves out the filters that are not used.
  const next = JSON.stringify({ path, tag, method, text, page: page + 1 });
  const lines = [
    head + (isFirst ? workflows : ''),
    ...fittingLines(operations, nameOf),
    ...(isFirst ? notes(info.problems) : []),
    page < pages.length
      ? count +
        ' Next: ' +
        next +
        '. Call the next page only if you still need an endpoint. Else stop.'
      : count,
  ];
  return { ok: true, value: lines.join('\n') };
}
