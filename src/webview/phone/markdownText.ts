// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** What the preview changes in a Markdown text before it shows it. Pure. */

import type { Element, Nodes as HtmlNodes, Root as HtmlRoot } from 'hast';
import type { Nodes, Root } from 'mdast';

const FRONT_MATTER = /^---[ \t]*\r?\n([^]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Markdown would show the YAML at the start of a file as a line and a heading. */
export function splitFrontMatter(text: string): { yaml?: string; body: string } {
  const [all, yaml] = FRONT_MATTER.exec(text) ?? [];
  return all === undefined || yaml === undefined
    ? { body: text }
    : { yaml, body: text.slice(all.length) };
}

/** So the id of a heading is never one of the page. */
export const HEADING_PREFIX = 'md-';

const textOf = (node: HtmlNodes): string =>
  node.type === 'text' ? node.value : 'children' in node ? node.children.map(textOf).join('') : '';

/** Like GitHub, so links to headings work here too. */
const slugOf = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replaceAll(' ', '-');

function headingsIn(node: HtmlNodes): Element[] {
  if (node.type === 'element' && /^h[1-6]$/.test(node.tagName)) {
    return [node];
  }
  return 'children' in node ? node.children.flatMap(headingsIn) : [];
}

/** For rehype. */
export function headingIds(): (tree: HtmlRoot) => void {
  return (tree) => {
    const counts = new Map<string, number>();
    for (const heading of headingsIn(tree)) {
      const slug = slugOf(textOf(heading));
      const count = counts.get(slug) ?? 0;
      counts.set(slug, count + 1);
      heading.properties['id'] ??= `${HEADING_PREFIX}${slug}${count === 0 ? '' : `-${count}`}`;
    }
  };
}

function withoutComments(node: Nodes): void {
  if (!('children' in node)) {
    return;
  }
  for (const child of node.children) {
    if (child.type === 'html') {
      child.value = child.value.replace(/<!--[^]*?-->/g, '').trim();
    } else {
      withoutComments(child);
    }
  }
  // The type of the list is different for each kind of node, and taking away keeps it right.
  const children = node.children as Nodes[];
  children.splice(
    0,
    children.length,
    ...children.filter((child) => child.type !== 'html' || child.value !== ''),
  );
}

/** For remark. All other HTML stays, and the page shows it as text. */
export function hideComments(): (tree: Root) => void {
  return withoutComments;
}

/** One part of the text, for example a paragraph or a whole list. */
export interface Block {
  tag: string;
  /** Its Markdown. */
  source: string;
}

export interface KeyedBlock extends Block {
  key: number;
}

/**
 * Keys for React that stay with their block when others come or go. So the page can keep the place of the
 * reader, and pictures and diagrams stay as they are. Blocks between the equal ones at the start and at the
 * end are changed ones: they keep their key by order.
 */
export function blockKeys(old: readonly KeyedBlock[], blocks: readonly Block[]): KeyedBlock[] {
  const isSame = (a: Block | undefined, b: Block | undefined): boolean =>
    a !== undefined && a.tag === b?.tag && a.source === b.source;
  const shorter = Math.min(old.length, blocks.length);
  let start = 0;
  while (start < shorter && isSame(old[start], blocks[start])) {
    start++;
  }
  let end = 0;
  while (end < shorter - start && isSame(old.at(-1 - end), blocks.at(-1 - end))) {
    end++;
  }
  const moved = blocks.length - old.length;
  let next = old.reduce((most, { key }) => Math.max(most, key + 1), 0);
  return blocks.map((block, index) => {
    const isAtEnd = index >= blocks.length - end;
    const before = isAtEnd ? old[index - moved] : index < old.length - end ? old[index] : undefined;
    return { ...block, key: before?.tag === block.tag ? before.key : next++ };
  });
}

/** For rehype. All children of the root become elements, and `found` gets them as blocks. */
export function collectBlocks(text: string, found: (blocks: Block[]) => void) {
  return () =>
    (tree: HtmlRoot): void => {
      const elements = tree.children.flatMap((node): Element[] => {
        if (node.type === 'element') {
          return [node];
        }
        const isEmpty = node.type === 'text' && node.value.trim() === '';
        return isEmpty || node.type === 'doctype'
          ? []
          : [
              {
                type: 'element',
                tagName: 'p',
                properties: {},
                children: [node],
                ...(node.position && { position: node.position }),
              },
            ];
      });
      tree.children = elements;
      found(
        elements.map(({ tagName, position }) => ({
          tag: tagName,
          source: text.slice(position?.start.offset ?? 0, position?.end.offset ?? 0),
        })),
      );
    };
}
