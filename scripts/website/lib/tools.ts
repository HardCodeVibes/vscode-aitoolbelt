// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Reads website/tools.json and joins it with the demos. Pure. */

import type { Catalog } from '../../demos/lib/catalog.ts';

const SECTIONS = ['start', 'agents', 'more', 'files'] as const;

export type Section = (typeof SECTIONS)[number];

export type Crop = readonly [x: number, y: number, width: number];

/** Size of the GIFs and the still pictures. */
export const WIDTH = 960;
export const HEIGHT = 540;

export const cropHeight = ([, , width]: Crop): number => (width * 2) / 3;

export interface Tool {
  /** Id of the demo in demos.json. */
  id: string;
  name: string;
  section: Section;
  /** Empty for the section "start": the template has its text. */
  text: string;
  /** Color (#rrggbb) of the tile. Only for the section "agents". */
  color?: string;
  /** Inner SVG (64 x 64) of the tile. Only for the section "agents". */
  icon?: string;
  /** Part of the still picture for small sizes: x, y and width. It is 3:2. */
  crop: Crop;
}

export interface PageTool extends Tool {
  alt: string;
  wikiPage: string;
}

function problem(text: string): Error {
  return new Error(`website/tools.json: ${text}`);
}

function fields(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw problem(`${where} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, where: string, pattern = /\S/): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw problem(`${where} is missing or wrong.`);
  }
  return value;
}

function parseCrop(value: unknown, where: string): Crop {
  const [x, y, width, ...rest] = Array.isArray(value) ? (value as unknown[]) : [];
  if (
    !isWhole(x) ||
    !isWhole(y) ||
    !isWhole(width) ||
    rest.length > 0 ||
    width === 0 ||
    width % 3 !== 0 ||
    x + width > WIDTH ||
    y + (width * 2) / 3 > HEIGHT
  ) {
    throw problem(`${where} must be [x, y, width] inside the picture, width a multiple of 3.`);
  }
  return [x, y, width];
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function parseTool(value: unknown, at: string): Tool {
  const entry = fields(value, at);
  const section = SECTIONS.find((name) => name === entry['section']);
  if (section === undefined) {
    throw problem(`${at}.section must be one of: ${SECTIONS.join(', ')}.`);
  }
  return {
    id: text(entry['id'], `${at}.id`, /^[a-z0-9]+(-[a-z0-9]+)*$/),
    name: text(entry['name'], `${at}.name`),
    section,
    text: section === 'start' ? '' : text(entry['text'], `${at}.text`),
    ...(section === 'agents'
      ? {
          color: text(entry['color'], `${at}.color`, /^#[0-9a-f]{6}$/),
          icon: text(entry['icon'], `${at}.icon`),
        }
      : {}),
    crop: parseCrop(entry['crop'], `${at}.crop`),
  };
}

/** Throws an error that names the wrong field. */
export function parseTools(json: string): Tool[] {
  const list = fields(JSON.parse(json), 'the file')['tools'];
  if (!Array.isArray(list)) {
    throw problem('tools must be a list.');
  }
  const tools = list.map((value, i) => parseTool(value, `tools[${i}]`));
  const ids = tools.map((tool) => tool.id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice !== undefined) {
    throw problem(`${twice} is there more than once.`);
  }
  if (tools.filter((tool) => tool.section === 'start').length !== 1) {
    throw problem('exactly one tool must have the section "start".');
  }
  return tools;
}

/** Order of tools.json. Leaves out pending demos. Throws one error that names all problems. */
export function pageTools(
  tools: readonly Tool[],
  catalog: Catalog,
): { tools: PageTool[]; warnings: string[] } {
  const waiting = new Set(catalog.pending.map((entry) => entry.id));
  const demos = new Map(catalog.demos.map((demo) => [demo.id, demo]));
  const known = new Set(tools.map((tool) => tool.id));
  const problems = catalog.demos
    .filter((demo) => !known.has(demo.id) && !waiting.has(demo.id))
    .map((demo) => `${demo.id} is missing.`);
  const warnings: string[] = [];
  const result: PageTool[] = [];
  for (const tool of tools) {
    const demo = demos.get(tool.id);
    if (demo === undefined) {
      problems.push(`${tool.id} has no demo in demos.json.`);
    } else if (waiting.has(tool.id)) {
      warnings.push(`${tool.id} has no GIF yet (pending). The page leaves it out.`);
    } else {
      result.push({ ...tool, alt: demo.alt, wikiPage: demo.wikiPage });
    }
  }
  if (problems.length > 0) {
    throw problem(problems.join(' '));
  }
  return { tools: result, warnings };
}
