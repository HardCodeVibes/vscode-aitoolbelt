// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Reads demos.json and finds features without a demo. Pure. */

export interface Demo {
  /** Name of the GIF and of the scene file. */
  id: string;
  title: string;
  /** Tells the story of the GIF in one sentence. */
  alt: string;
  /** Name of the wiki page, without ".md". */
  wikiPage: string;
  /** The GIF shows the replayed agent. */
  agent: boolean;
  /** Second of the recording that shows the feature best. The GIF starts with this picture. */
  poster: number;
  /** Items of the extension, for example "command:aitoolbelt.runApp". */
  covers: string[];
}

export interface Catalog {
  demos: Demo[];
  exceptions: { item: string; reason: string }[];
  /** `id` is the id of a demo or an item. `since` is a date like 2026-12-25. */
  pending: { id: string; reason: string; since: string }[];
}

type Fields = Record<string, unknown>;

function fields(value: unknown, where: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${where} must be an object.`);
  }
  return value as Fields;
}

function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${where} must be a list.`);
  }
  return value;
}

function text(value: unknown, where: string, pattern = /\S/): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error(`${where} is missing or wrong.`);
  }
  return value;
}

function date(value: unknown, where: string): string {
  const result = text(value, where, /^\d{4}-\d{2}-\d{2}$/);
  if (Number.isNaN(Date.parse(result))) {
    throw new Error(`${where} is not a date.`);
  }
  return result;
}

/** Throws an error that names the wrong field. */
export function parseCatalog(json: string): Catalog {
  const root = fields(JSON.parse(json), 'demos.json');
  return {
    demos: list(root['demos'], 'demos').map((value, i) => {
      const at = `demos[${i}]`;
      const demo = fields(value, at);
      if (typeof demo['agent'] !== 'boolean') {
        throw new Error(`${at}.agent must be true or false.`);
      }
      const poster = demo['poster'];
      if (typeof poster !== 'number' || !(poster >= 0)) {
        throw new Error(`${at}.poster must be a number of seconds.`);
      }
      return {
        id: text(demo['id'], `${at}.id`, /^[a-z0-9]+(-[a-z0-9]+)*$/),
        title: text(demo['title'], `${at}.title`),
        alt: text(demo['alt'], `${at}.alt`),
        wikiPage: text(demo['wikiPage'], `${at}.wikiPage`, /^[A-Za-z0-9-]+$/),
        agent: demo['agent'],
        poster,
        covers: list(demo['covers'], `${at}.covers`).map((item) => text(item, `${at}.covers`)),
      };
    }),
    exceptions: list(root['exceptions'], 'exceptions').map((value, i) => {
      const at = `exceptions[${i}]`;
      const entry = fields(value, at);
      return {
        item: text(entry['item'], `${at}.item`),
        reason: text(entry['reason'], `${at}.reason`),
      };
    }),
    pending: list(root['pending'], 'pending').map((value, i) => {
      const at = `pending[${i}]`;
      const entry = fields(value, at);
      return {
        id: text(entry['id'], `${at}.id`),
        reason: text(entry['reason'], `${at}.reason`),
        since: date(entry['since'], `${at}.since`),
      };
    }),
  };
}

/** Everything that users or agents can use: commands, custom editors, views and MCP tools. */
export function extensionItems(pkg: unknown, toolNames: readonly string[]): string[] {
  const contributes = fields(fields(pkg, 'package.json')['contributes'], 'contributes');
  const ids = (value: unknown, key: string, prefix: string): string[] =>
    list(value ?? [], prefix).map((entry) => `${prefix}:${text(fields(entry, prefix)[key], key)}`);
  return [
    ...ids(contributes['commands'], 'command', 'command'),
    ...ids(contributes['customEditors'], 'viewType', 'editor'),
    ...Object.values(fields(contributes['views'] ?? {}, 'views')).flatMap((views) =>
      ids(views, 'id', 'view'),
    ),
    ...toolNames.map((name) => `tool:${name}`),
  ];
}

/** Returns one sentence for each problem. */
export function catalogProblems(catalog: Catalog, items: readonly string[]): string[] {
  const demoIds = catalog.demos.map((demo) => demo.id);
  const used = [
    ...catalog.demos.flatMap((demo) => demo.covers),
    ...catalog.exceptions.map((entry) => entry.item),
    ...catalog.pending.map((entry) => entry.id).filter((id) => !demoIds.includes(id)),
  ];
  const twice = [...used, ...demoIds].filter((id, i, all) => all.indexOf(id) !== i);
  return [
    ...used
      .filter((item) => !items.includes(item))
      .map((item) => `${item} does not exist in the extension.`),
    ...[...new Set(twice)].map((id) => `${id} is there more than once.`),
    ...items
      .filter((item) => !used.includes(item))
      .map((item) => `${item} is not covered. Add it to a demo, to the exceptions or to pending.`),
  ];
}
