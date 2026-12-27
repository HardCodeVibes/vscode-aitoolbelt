// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Takes the values of secrets and the markers of ctx.secret() out of everything that a run stores or
 * shows. Pure: no vscode import.
 */

import { encodeLogin } from '../api/basicAuth';
import { isSecretText, shortBase64 } from '../api/hidden';
import { ALL_HIDDEN, maskResponse, maskText } from '../api/mask';
import { isHiddenType } from '../api/pieces';
import { hiddenValuesOf } from '../api/requestFields';
import type { ApiResponse, HiddenValue } from '../api/types';
import type { Json, WorkflowField } from './types';
import type { WorkflowFields } from './workflowFields';

/** Markers have only these characters, see secretMarkers. */
const MARKER_TEXT = /[\da-f]{32,}/g;
/** Characters of a text that is checked for each value alone first. */
const SHORT_TEXT = 10_000;
const BASE64 = /^[\w+/-]+=*$/;

function base64Of({ placeholder, value }: HiddenValue): HiddenValue[] {
  return isSecretText(value)
    ? shortBase64(encodeLogin([{ text: value, as: 'raw' }])).map((text) => ({
        placeholder,
        value: text,
      }))
    : [];
}

export class RunMask {
  private readonly hidden: HiddenValue[] = [];
  private readonly known = new Set<string>();
  /** Marker -> its placeholder. A script can give its marker to later steps, so all of them stay. */
  private readonly markers = new Map<string, string>();

  constructor({ fields }: WorkflowFields, values: Readonly<Record<string, string>>) {
    const sources = new Map(fields.map(({ name, type }) => [name, '${' + name + ':' + type + '}']));
    const full = hiddenValuesOf({ fields, sources }, values);
    this.add([...full, ...full.flatMap(base64Of)]);
  }

  /** The hidden values of a built request, for example the Base64 text of a login. */
  addRequest(values: readonly HiddenValue[]): void {
    this.add(
      values.flatMap((item) => [
        item,
        ...(BASE64.test(item.value)
          ? shortBase64(item.value).map((value) => ({ ...item, value }))
          : []),
      ]),
    );
  }

  private add(values: readonly HiddenValue[]): void {
    for (const item of values) {
      if (!this.known.has(item.value)) {
        this.known.add(item.value);
        this.hidden.push(item);
      }
    }
  }

  addMarkers(fields: readonly WorkflowField[], markers: Readonly<Record<string, string>>): void {
    for (const { name, type } of fields) {
      const marker = markers[name];
      if (marker !== undefined && isHiddenType(type)) {
        this.markers.set(marker, '${' + name + ':' + type + '}');
      }
    }
  }

  text(text: string): string {
    const safe = this.withoutMarkers(text);
    // A search for all values together also checks each placeholder for each value. With many secrets
    // and a long log, this takes seconds. Most lines have no secret, and that is known much faster.
    return safe.length <= SHORT_TEXT && this.hidden.every((item) => maskText(safe, [item]) === safe)
      ? safe
      : maskText(safe, this.hidden);
  }

  response(response: ApiResponse): ApiResponse {
    const { url, statusText, headers, body } = response;
    const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('latin1');
    const safe = this.withoutMarkers(bytes);
    return maskResponse(
      {
        ...response,
        url: this.withoutMarkers(url),
        statusText: this.withoutMarkers(statusText),
        headers: headers.map(([name, value]) => [
          this.withoutMarkers(name),
          this.withoutMarkers(value),
        ]),
        body: safe === bytes ? body : Uint8Array.from(Buffer.from(safe, 'latin1')),
      },
      this.hidden,
    );
  }

  /**
   * All texts, names and numbers of the data. They are searched together, one JSON text per line: a
   * JSON text has no line break, and thousands of small searches would take too long.
   */
  data(value: Json): Json {
    const lines: string[] = [];
    const collect = (item: Json): void => {
      if (typeof item === 'string' || typeof item === 'number') {
        lines.push(JSON.stringify(item));
      } else if (Array.isArray(item)) {
        item.forEach(collect);
      } else if (typeof item === 'object' && item !== null) {
        for (const [name, child] of Object.entries(item)) {
          lines.push(JSON.stringify(name));
          collect(child);
        }
      }
    };
    collect(value);
    const text = lines.join('\n');
    const masked = this.text(text);
    if (masked === text) {
      return value;
    }
    const maskedLines = masked.split('\n');
    if (maskedLines.length !== lines.length) {
      return ALL_HIDDEN;
    }

    let index = 0;
    const next = (): string => {
      const old = lines[index] ?? '';
      const line = maskedLines[index++] ?? '';
      if (line === old || !old.startsWith('"')) {
        return line;
      }
      try {
        const read: unknown = JSON.parse(line);
        return typeof read === 'string' ? line : JSON.stringify(ALL_HIDDEN);
      } catch {
        // A placeholder can have a character that ends the text.
        return JSON.stringify(ALL_HIDDEN);
      }
    };
    const rebuild = (item: Json): Json => {
      if (typeof item === 'string') {
        return JSON.parse(next()) as string;
      }
      if (typeof item === 'number') {
        const line = next();
        return line === JSON.stringify(item) ? item : line;
      }
      if (Array.isArray(item)) {
        return item.map(rebuild);
      }
      return typeof item === 'object' && item !== null
        ? Object.fromEntries(
            Object.entries(item).map(([, child]) => [JSON.parse(next()) as string, rebuild(child)]),
          )
        : item;
    };
    return rebuild(value);
  }

  private withoutMarkers(text: string): string {
    return this.markers.size === 0
      ? text
      : text.replace(MARKER_TEXT, (found) => {
          let result = found;
          for (const [marker, placeholder] of this.markers) {
            result = result.replaceAll(marker, () => placeholder);
          }
          return result;
        });
  }
}
