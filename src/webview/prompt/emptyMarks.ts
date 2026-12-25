// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { EMPTY_MARK_END, EMPTY_MARK_START } from '../../prompts/protocol';
import { t } from '../strings';

/** The few fields of a Markdown (mdast) node that this plugin uses. */
interface MdNode {
  type: string;
  value?: string;
  alt?: string | null;
  url?: string;
  title?: string | null;
  children?: MdNode[];
  data?: unknown;
}

const MARK = new RegExp(`${EMPTY_MARK_START}(\\d+)${EMPTY_MARK_END}`, 'g');

function removeMarks(text: string): string {
  return text.replace(MARK, '');
}

/** A span with the name of the empty placeholder (mdast-util-to-hast reads hName and hProperties). */
function markNode(name: string): MdNode {
  return {
    type: 'emphasis',
    data: {
      hName: 'span',
      hProperties: { className: ['empty-mark'], title: t('Empty value: {0}', name) },
    },
    children: [{ type: 'text', value: name }],
  };
}

function splitText(node: MdNode, names: readonly string[]): MdNode[] {
  const text = node.value ?? '';
  const result: MdNode[] = [];
  let last = 0;
  for (const match of text.matchAll(MARK)) {
    if (match.index > last) {
      result.push({ type: 'text', value: text.slice(last, match.index) });
    }
    result.push(markNode(names[Number(match[1])] ?? ''));
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    result.push({ type: 'text', value: text.slice(last) });
  }
  return result;
}

function visit(node: MdNode, names: readonly string[]): void {
  // Code, link targets and image texts cannot show a mark: the marker is removed there.
  if (node.type !== 'text' && typeof node.value === 'string') {
    node.value = removeMarks(node.value);
  }
  if (typeof node.alt === 'string') {
    node.alt = removeMarks(node.alt);
  }
  if (typeof node.url === 'string') {
    node.url = removeMarks(node.url);
  }
  if (typeof node.title === 'string') {
    node.title = removeMarks(node.title);
  }
  if (!node.children) {
    return;
  }
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text') {
      return splitText(child, names);
    }
    visit(child, names);
    return [child];
  });
}

/**
 * A remark plugin: shows the empty placeholders of `PromptState.previewMarked` as small marks
 * with the field name. `names` is `PromptState.previewEmpty`.
 */
export function remarkEmptyMarks(names: readonly string[]) {
  return () =>
    (tree: MdNode): void => {
      visit(tree, names);
    };
}
