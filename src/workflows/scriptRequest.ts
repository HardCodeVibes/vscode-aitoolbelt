// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * A request of a script as text of a template. The script and its data are not trusted: a text never
 * makes a new header, and only a marker of ctx.secret() becomes a placeholder. Pure.
 */

import { TOKEN } from '../api/httpText';
import { escapeTemplate } from '../api/sample';
import { hasFormLines } from '../api/types';
import { type ScriptCall, ScriptCallError } from './engine/client';
import type { WorkflowField } from './types';

/** The secrets of "fields" by their marker. Nothing else of a script becomes a placeholder. */
class Markers {
  private readonly fields = new Map<string, WorkflowField>();
  private readonly pattern: RegExp | undefined;

  constructor(fields: readonly WorkflowField[], markers: Readonly<Record<string, string>>) {
    for (const field of fields) {
      const marker = Object.hasOwn(markers, field.name) ? markers[field.name] : undefined;
      if (marker !== undefined && (field.type === 'secret' || field.type === 'env')) {
        this.fields.set(marker, field);
      }
    }
    // A marker has only letters and digits, so it needs no escape.
    this.pattern =
      this.fields.size > 0 ? new RegExp([...this.fields.keys()].join('|'), 'g') : undefined;
  }

  /** All other text is sent as it is written, also "${password:secret}". */
  templateOf(text: string): string {
    let result = '';
    let end = 0;
    for (const { field, index, marker } of this.find(text)) {
      const before = text.slice(end, index);
      if (before.endsWith('$')) {
        // In a template, "$${" is plain text, so this would send the name and not the value.
        throw new ScriptCallError(`A "$" cannot be right before the secret "${field.name}".`);
      }
      result += escapeTemplate(before) + '${' + field.name + ':' + field.type + '}';
      end = index + marker.length;
    }
    return result + escapeTemplate(text.slice(end));
  }

  refuseIn(text: string, place: string): void {
    const [found] = this.find(text);
    if (found) {
      throw new ScriptCallError(`The secret "${found.field.name}" cannot be in ${place}.`);
    }
  }

  private find(text: string): { field: WorkflowField; index: number; marker: string }[] {
    return [...(this.pattern ? text.matchAll(this.pattern) : [])].flatMap((match) => {
      const field = this.fields.get(match[0]);
      return field ? [{ field, index: match.index, marker: match[0] }] : [];
    });
  }
}

function checkOneLine(text: string, what: string): void {
  if (/[\r\n]/.test(text)) {
    throw new ScriptCallError(`${what} cannot have a line break.`);
  }
}

/**
 * The request text of ctx.request, for buildRequest. "markers" are the ones of this run of the step,
 * see secretMarkers. Throws a ScriptCallError.
 */
export function scriptRequestText(
  { method, address, options }: Extract<ScriptCall, { name: 'request' }>,
  fields: readonly WorkflowField[],
  markers: Readonly<Record<string, string>>,
): string {
  const secrets = new Markers(fields, markers);
  secrets.refuseIn(method, 'the method');
  secrets.refuseIn(address, 'the address');
  if (!TOKEN.test(method)) {
    throw new ScriptCallError('The method is not valid.');
  }
  checkOneLine(address, 'The address');
  // Without spaces, so the end of the address is never read as "HTTP/1.1".
  const target = address.trim().replace(/\s/g, (space) => encodeURIComponent(space));
  const lines = [`${method} ${escapeTemplate(target)}`];

  const headers = Object.entries(options.headers ?? {});
  for (const [name, value] of headers) {
    secrets.refuseIn(name, 'the name of a header');
    if (!TOKEN.test(name)) {
      throw new ScriptCallError('The name of a header is not valid.');
    }
    checkOneLine(value, `The value of the header "${name}"`);
    if (name.toLowerCase() === 'content-type' && hasFormLines(value.trim())) {
      // The values are already in the text, so a line break in one of them could add a part.
      throw new ScriptCallError(
        'ctx.request cannot send a form as multipart/form-data without a boundary. Use a request step.',
      );
    }
    lines.push(`${name}: ${secrets.templateOf(value)}`);
  }

  const { body } = options;
  if (body === undefined || body === null || body === '') {
    return lines.join('\n');
  }
  if (typeof body !== 'string') {
    if (!headers.some(([name]) => name.toLowerCase() === 'content-type')) {
      lines.push('Content-Type: application/json');
    }
  } else if (body.includes('\r')) {
    // The text of a request has only "\n". Without a message, the server would get another text.
    throw new ScriptCallError('A text as body cannot have "\\r". Use only "\\n" for line breaks.');
  }
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return `${lines.join('\n')}\n\n${secrets.templateOf(text)}`;
}
