// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Hides credentials in everything that an agent reads about a run. A field with a name that looks like a
 * secret is hidden at its place. Its value is also hidden everywhere else, for example when a script gives it
 * another name. Pure: no vscode import.
 */

import type { ApiRequest } from '../../api/build';
import { ALL_HIDDEN, maskText } from '../../api/mask';
import { wholeText } from '../../api/responseView';
import { type ApiResponse, type HiddenValue, MAX_SHOWN_BYTES } from '../../api/types';
import type { StepRun, WorkflowRun } from '../runData';
import type { ShownForm } from '../shownForm';
import type { Json } from '../types';
import { decodeFormValue, HIDDEN, hideSecretFields } from './secretFields';
import { looksSecret } from './secretNames';

export { HIDDEN } from './secretFields';

/** Shorter values are in many other texts by accident. */
const MIN_VALUE_LENGTH = 6;
/** Below an object with a secret name, a text without spaces and of this length looks like a credential. */
const LONG_TEXT = /^\S{16,}$/;
const NUMBER = /^-?\d+(?:\.\d+)?$/;
/** A search for more values takes too long. Then everything is hidden. */
export const MAX_VALUES = 1000;
/** Also without its "}": in a line of text, a "}" at the end can be a part of the sentence. */
const PLACEHOLDER = /\$\{[^{}]*(?:\}|$)/;
/** Between the parts of a value, for example the ":" of a login. Not "-" and "_": tokens have them. */
const SEPARATORS = /^[\s:=|;,.&"']+|[\s:=|;,.&"']+$/g;
/** The type of a login is no secret. */
const LOGIN_TYPE = /^(?:bearer|basic|digest|token|api-?key)\s+/i;

/** The search for fields in a text ends at these characters. A value with one of them would be hidden only in part. */
const FIELD_END = /[\s&#"'\\<;]/;

/** Encoded addresses are only searched in the value of a field. This name is no secret, so it always stays. */
const AS_FIELD = 'x=';

/** One pair of quotes around a value, for example in YAML. */
const QUOTED = /^(["'])(.*)\1$/s;

/**
 * The credentials of one request and its answer, if it has one. For requests of scripts: a run does not store
 * their answers.
 * The result has real secrets. Give it only to AgentMask, and never store, log or show it.
 */
export function credentialsOf(
  request: Pick<ApiRequest, 'url' | 'headers' | 'body'>,
  response?: Pick<ApiResponse, 'headers' | 'body'>,
): string[] {
  const collector = new SecretCollector();
  collector.addText(request.url);
  collector.addMessage(request);
  if (response) {
    collector.addMessage(response);
  }
  return [...collector.values];
}

/**
 * What to search for a value. A run has placeholders in place of the values of its fields, also in the middle
 * of a token. So the rest of the token counts too. A placeholder alone is no secret.
 */
function searchedTexts(value: string): string[] {
  if (!PLACEHOLDER.test(value)) {
    return [value];
  }
  const parts = value.split(PLACEHOLDER).map((part) => part.replace(SEPARATORS, ''));
  return parts.join('').length < MIN_VALUE_LENGTH
    ? []
    : [value, ...parts.filter((part) => part.length >= MIN_VALUE_LENGTH)];
}

/** Finds the numbers, but not as a part of a longer number. "%20" before a number is a space. */
function wholeNumbers(numbers: readonly string[]): RegExp | undefined {
  const any = numbers.map((text) => text.replace('.', '\\.')).join('|');
  return any === ''
    ? undefined
    : new RegExp(`(?:(?<=%[\\da-f]{2})|(?<!\\d|\\d\\.))(?:${any})(?!\\d|\\.\\d)`, 'gi');
}

export class AgentMask {
  /** All values except numbers. */
  private readonly values: readonly HiddenValue[];
  /** The ones from the parts of forms that a text can show only in part, see FIELD_END. */
  private readonly formValues: readonly HiddenValue[];
  private readonly numbers: RegExp | undefined;
  private readonly hasTooMany: boolean;

  /** "credentials" are values that the run does not have, see credentialsOf. */
  constructor(run: Pick<WorkflowRun, 'steps'>, credentials: Iterable<string> = []) {
    const collector = new SecretCollector();
    const ofForms = new SecretCollector();
    for (const step of run.steps) {
      collector.addStep(step);
      ofForms.addParts(step.form?.parts ?? []);
    }
    const found = [...collector.values, ...ofForms.values, ...credentials];
    const all = [...new Set(found.flatMap(searchedTexts))];
    this.hasTooMany = all.length > MAX_VALUES;
    this.values = all
      .filter((value) => !NUMBER.test(value))
      .map((value) => ({ placeholder: HIDDEN, value }));
    this.formValues = [...ofForms.values]
      .flatMap(searchedTexts)
      .filter((value) => FIELD_END.test(value))
      .map((value) => ({ placeholder: HIDDEN, value }));
    this.numbers = wholeNumbers(all.filter((value) => NUMBER.test(value)));
  }

  /** Also for the text of a request: its headers, and the fields of its body. */
  text(text: string): string {
    return this.withoutValues(hideSecretFields(this.withoutFormValues(text)));
  }

  /** The parts one by one: in the whole text, nobody knows where a value ends. */
  form({ head, parts }: ShownForm): ShownForm {
    return {
      head: this.text(head),
      parts: parts.map(({ name, type, value }) => ({
        name: this.text(name),
        ...(type === undefined ? {} : { type: this.text(type) }),
        value: looksSecret(name) ? HIDDEN : this.partValue(value),
      })),
    };
  }

  /** Also without the name of a field: the value starts a line, and it can be an encoded address. */
  private partValue(value: string): string {
    return hideSecretFields(AS_FIELD + this.text(value)).slice(AS_FIELD.length);
  }

  address(url: string): string {
    return this.text(url);
  }

  headers(headers: readonly [string, string][]): [string, string][] {
    return headers.map(([name, value]) => [
      this.text(name),
      looksSecret(name) ? HIDDEN : this.text(value),
    ]);
  }

  json(value: Json): Json {
    try {
      // All texts and names together: thousands of small searches would take too long.
      const known =
        this.formValues.length === 0
          ? value
          : (JSON.parse(this.withoutFormValues(JSON.stringify(value))) as Json);
      return JSON.parse(this.withoutValues(JSON.stringify(this.withoutFields(known)))) as Json;
    } catch {
      // Too deep, or no JSON after the search. It must not be shown then.
      return HIDDEN;
    }
  }

  /** undefined: binary, or over 1 MB. */
  body(headers: readonly [string, string][], body: Uint8Array): string | undefined {
    const text = body.length > MAX_SHOWN_BYTES ? undefined : wholeText(headers, body);
    return text === undefined ? undefined : this.text(text);
  }

  private withoutFields(value: Json): Json {
    if (typeof value === 'string') {
      return hideSecretFields(value);
    }
    if (typeof value === 'number') {
      // As text it would be replaced too, but then the JSON is broken.
      const text = String(value);
      return this.withoutNumbers(text) === text ? value : HIDDEN;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.withoutFields(item));
    }
    if (typeof value !== 'object' || value === null) {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        hideSecretFields(name),
        looksSecret(name) && item !== null && typeof item !== 'boolean'
          ? HIDDEN
          : this.withoutFields(item),
      ]),
    );
  }

  /** Before the search for fields: it would hide the start of such a value, and the rest is not found then. */
  private withoutFormValues(text: string): string {
    return this.hasTooMany ? HIDDEN : replaceValues(text, this.formValues);
  }

  private withoutValues(text: string): string {
    // Numbers come last: they can be a part of another value.
    return this.hasTooMany ? HIDDEN : this.withoutNumbers(replaceValues(text, this.values));
  }

  private withoutNumbers(text: string): string {
    return this.numbers ? text.replace(this.numbers, HIDDEN) : text;
  }
}

function replaceValues(text: string, values: readonly HiddenValue[]): string {
  // Most texts have no value. The search for all of them together takes much longer.
  const found = values.filter((item) => maskText(text, [item]) !== text);
  const masked = found.length === 0 ? text : maskText(text, found);
  return masked === ALL_HIDDEN ? HIDDEN : masked;
}

/** Collects the values of all fields that look like a secret. */
class SecretCollector {
  readonly values = new Set<string>();
  private readonly found = (name: string, value: Json): void => {
    this.addJson(value, name);
  };

  /** The parts of a form with a secret name are in addParts. */
  addStep({ request, form, response, result, requests, debug, log, error }: StepRun): void {
    const texts = [form ? form.head : request, response?.url, error?.message, ...log];
    for (const { name, type, value } of form?.parts ?? []) {
      texts.push(name, type);
      if (!looksSecret(name)) {
        texts.push(value, AS_FIELD + value);
      }
    }
    for (const { url, error: message } of requests ?? []) {
      texts.push(url, message);
    }
    if (response) {
      this.addMessage(response);
    }
    for (const text of texts) {
      this.addText(text ?? '');
    }
    this.addJson(result ?? null);
    for (const { name, value } of debug) {
      this.addJson({ [name]: value });
    }
  }

  /** Only the parts with a secret name. The whole value is the secret. */
  addParts(parts: ShownForm['parts']): void {
    for (const { name, value } of parts) {
      if (looksSecret(name)) {
        this.addSecret(name, value);
      }
    }
  }

  /** Headers and body of a request or an answer. */
  addMessage({ headers, body }: Pick<ApiResponse, 'headers' | 'body'>): void {
    for (const [name, value] of headers) {
      this.addJson({ [name]: value });
    }
    this.addText(wholeText(headers, body) ?? '');
  }

  addText(text: string): void {
    hideSecretFields(text, this.found);
  }

  /**
   * With "secretName", the value and the items of a list are secrets. An object below a secret name also has
   * normal data, for example the id of a user. There, only fields with a secret name and long texts count.
   * No recursion: the data can be very deep.
   */
  private addJson(json: Json, secretName?: string): void {
    interface Item {
      value: Json;
      secretName: string | undefined;
      inSecretObject: boolean;
    }
    const open: Item[] = [{ value: json, secretName, inSecretObject: false }];
    for (let next = open.pop(); next; next = open.pop()) {
      const { value, secretName: name, inSecretObject } = next;
      if (typeof value === 'string') {
        if (name === undefined || (inSecretObject && !LONG_TEXT.test(value))) {
          this.addText(value);
        } else {
          this.addSecret(name, value);
        }
      } else if (typeof value === 'number') {
        if (name !== undefined && !inSecretObject) {
          this.addSecret(name, String(value));
        }
      } else if (Array.isArray(value)) {
        for (const item of value) {
          open.push({ ...next, value: item });
        }
      } else if (typeof value === 'object' && value !== null) {
        for (const [key, item] of Object.entries(value)) {
          this.addText(key);
          open.push(
            looksSecret(key)
              ? { value: item, secretName: key, inSecretObject: false }
              : { value: item, secretName: name, inSecretObject: name !== undefined },
          );
        }
      }
    }
  }

  private addSecret(name: string, text: string): void {
    this.addValue(name, text);
    // A secret can have more fields, for example: Token token="...". Only one level, so this always ends.
    hideSecretFields(text, (innerName, value) => {
      if (typeof value === 'string') {
        this.addValue(innerName, value);
      }
    });
  }

  private addValue(name: string, text: string): void {
    for (const part of /cookie/i.test(name) ? cookieValues(name, text) : [text]) {
      const value = part.trim().replace(QUOTED, '$2').replace(LOGIN_TYPE, '');
      if (value.length >= MIN_VALUE_LENGTH && !value.includes(HIDDEN) && !HIDDEN.includes(value)) {
        this.values.add(value);
      }
    }
  }
}

/** After the first ";", Set-Cookie has only attributes, for example "Path=/". */
function cookieValues(name: string, text: string): string[] {
  const cookies = /set/i.test(name) ? text.split(';', 1) : text.split(';');
  return cookies.map((cookie) => decodeFormValue(cookie.slice(cookie.indexOf('=') + 1)));
}
