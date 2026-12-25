// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Makes the HTML of the website. Pure. */

import type { PageTool } from './tools.ts';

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

/** The GIF, and the still picture that the styles show instead when motion is off. */
export function renderDemo(tool: PageTool): string {
  const alt = escapeHtml(tool.alt);
  const picture = `width="960" height="540" loading="lazy" alt="${alt}"`;
  return [
    '<div class="demo">',
    '  <picture class="demo-gif">',
    // Without this, the GIF loads with reduced motion too, although the styles hide it.
    `    <source media="(prefers-reduced-motion: reduce)" srcset="stills/${tool.id}.png">`,
    `    <img src="demos/${tool.id}.gif" ${picture}>`,
    '  </picture>',
    `  <a class="demo-still" href="demos/${tool.id}.gif"><img src="stills/${tool.id}.png" ${picture}><span class="hidden">, play the demo</span></a>`,
    '</div>',
  ].join('\n');
}

function renderText(tool: PageTool, wiki: string): string {
  const link = escapeHtml(`${wiki}/${tool.wikiPage}`);
  return [
    `<h3 class="tool-name"><a href="${link}">${escapeHtml(tool.name)}</a></h3>`,
    `<p class="tool-text">${escapeHtml(tool.text)}</p>`,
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
        renderDemo(tool),
        '</article>',
      ].join('\n'),
    )
    .join('\n');
}

export function renderMoreTools(tools: readonly PageTool[], wiki: string): string {
  return tools
    .map((tool) => ['<article>', renderDemo(tool), renderText(tool, wiki), '</article>'].join('\n'))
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
