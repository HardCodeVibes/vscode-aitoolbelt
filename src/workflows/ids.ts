// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Ids of new workflows and steps. Pure: it imports nothing, so the view can use it too. */

export type IdKind = 'workflow' | 'step';

const MAX_ID_LENGTH = 50;

/** An id from a name that is not in "used": "Buy a product" gives "buy-a-product". */
export function freeId(wanted: string, used: Iterable<string>, kind: IdKind): string {
  const words = wanted
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .split(kind === 'workflow' ? /[^a-zA-Z0-9]+/ : /[^a-zA-Z0-9_]+/)
    .filter((word) => word !== '');
  let id =
    kind === 'workflow'
      ? words.join('-').toLowerCase()
      : words
          .map((word, index) => {
            const first = word.charAt(0);
            return (index === 0 ? first.toLowerCase() : first.toUpperCase()) + word.slice(1);
          })
          .join('');
  if (kind === 'step' && /^\d/.test(id)) {
    id = `step${id}`;
  }
  id = id.slice(0, MAX_ID_LENGTH) || kind;
  const taken = new Set(used);
  let result = id;
  for (let number = 2; taken.has(result); number++) {
    result = `${id}${kind === 'workflow' ? '-' : ''}${number}`;
  }
  return result;
}
