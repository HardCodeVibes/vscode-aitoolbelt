// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Makes the HTML of the website. Pure. */

import { cropHeight, HEIGHT, type PageTool, WIDTH } from './tools.ts';

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);
}

const size = (width: number, height: number): string => `width="${width}" height="${height}"`;

const cropSize = ({ crop }: PageTool): string => size(crop[2], cropHeight(crop));

function renderLink(tool: PageTool, pictures: readonly string[]): string {
  return [
    `<a class="demo" href="demos/${tool.id}.gif">`,
    ...pictures.map((line) => `  ${line}`),
    '  <span class="demo-open">Open the recording</span>',
    '</a>',
  ].join('\n');
}

/**
 * The GIF, and the still picture that the styles show instead when the demos are paused.
 * Up to the width `small`, the text in the GIF is too small to read. A part of the still is there
 * instead.
 */
export function renderDemo(tool: PageTool, small: '45rem' | '60rem'): string {
  const picture = `${size(WIDTH, HEIGHT)} loading="lazy" alt="${escapeHtml(tool.alt)}"`;
  const crop = `<source media="(max-width: ${small})" srcset="stills/${tool.id}-crop.png" ${cropSize(tool)}>`;
  return renderLink(tool, [
    '<picture class="demo-gif">',
    `  ${crop}`,
    // Without this, the GIF loads with reduced motion too, although the styles hide it.
    `  <source media="(prefers-reduced-motion: reduce)" srcset="stills/${tool.id}.png">`,
    `  <img src="demos/${tool.id}.gif" ${picture}>`,
    '</picture>',
    '<picture class="demo-still">',
    `  ${crop}`,
    `  <img src="stills/${tool.id}.png" ${picture}>`,
    '</picture>',
  ]);
}

/** Never moves: many small GIFs at once are hard to read. */
export function renderStill(tool: PageTool): string {
  return renderLink(tool, [
    `<img src="stills/${tool.id}-crop.png" ${cropSize(tool)} loading="lazy" alt="${escapeHtml(tool.alt)}">`,
  ]);
}

function renderText(tool: PageTool, wiki: string): string {
  const link = escapeHtml(`${wiki}/${tool.wikiPage}`);
  const name = escapeHtml(tool.name);
  return [
    `<h3 class="tool-name">${name}</h3>`,
    `<p class="tool-text">${escapeHtml(tool.text)}</p>`,
    `<p class="tool-more"><a class="external" href="${link}">Details in the wiki<span class="hidden">: ${name}</span></a></p>`,
  ].join('\n');
}

export function renderAgentTools(tools: readonly PageTool[], wiki: string): string {
  return tools
    .map((tool) =>
      [
        '<article class="row">',
        '<div>',
        `<div class="tile" style="--color: ${tool.color ?? ''}" aria-hidden="true"><svg viewBox="0 0 64 64">${tool.icon ?? ''}</svg></div>`,
        renderText(tool, wiki),
        '</div>',
        renderDemo(tool, '60rem'),
        '</article>',
      ].join('\n'),
    )
    .join('\n');
}

export function renderMoreTools(tools: readonly PageTool[], wiki: string): string {
  return tools
    .map((tool) =>
      ['<article>', renderStill(tool), renderText(tool, wiki), '</article>'].join('\n'),
    )
    .join('\n');
}

/** Values {{name}} are escaped. Blocks <!-- name --> get HTML as it is. */
export function fillTemplate(
  template: string,
  values: Readonly<Record<string, string>>,
  blocks: Readonly<Record<string, string>>,
): string {
  const unused = new Set([
    ...Object.keys(values).map((name) => `{{${name}}}`),
    ...Object.keys(blocks).map((name) => `<!-- ${name} -->`),
  ]);
  // One pass with a function: text in a value is never read as a placeholder or as "$&".
  const html = template.replace(
    /\{\{(\w+)\}\}|<!-- ([\w:]+) -->/g,
    (mark, value: string | undefined, block: string | undefined) => {
      const result = value === undefined ? blocks[block ?? ''] : escapeHtmlOrMissing(values[value]);
      if (result === undefined) {
        throw new Error(`The template has ${mark}, but there is no value for it.`);
      }
      unused.delete(mark);
      return result;
    },
  );
  if (unused.size > 0) {
    throw new Error(`The template does not use ${[...unused].join(', ')}.`);
  }
  return html;
}

function escapeHtmlOrMissing(text: string | undefined): string | undefined {
  return text === undefined ? undefined : escapeHtml(text);
}
