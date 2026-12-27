// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Pure: the start of new steps. */

import { freeId } from '../../../workflows/ids';
import type { RequestStep, ScriptLanguage, WorkflowStep } from '../../../workflows/types';

export type StepKind = 'request' | ScriptLanguage;

const REQUEST = 'GET /products?limit=20\nAccept: application/json';

const TYPESCRIPT = [
  'export async function execute(ctx: StepContext) {',
  "  const list = await ctx.request('GET', '/products?limit=20');",
  "  ctx.debug('count', list.body.items.length);",
  '  return { productId: list.body.items[0].id };',
  '}',
].join('\n');

const PYTHON = [
  'async def execute(ctx):',
  '    res = await ctx.request("GET", "/products?limit=20")',
  '    ctx.debug("count", len(res["body"]["items"]))',
  '    return {"productId": res["body"]["items"][0]["id"]}',
].join('\n');

/** "used" are the ids of the other steps. */
export function newStep(kind: StepKind, used: readonly string[]): WorkflowStep {
  return kind === 'request'
    ? { id: freeId('request', used, 'step'), type: 'request', request: REQUEST }
    : {
        id: freeId('script', used, 'step'),
        type: 'script',
        language: kind,
        script: kind === 'python' ? PYTHON : TYPESCRIPT,
      };
}

/** "POST https://shop.example/carts/${cartId}/items" gives "postItems". */
export function stepOfRequest(request: string, title?: string): RequestStep {
  const [method = '', address = ''] = (request.trimStart().split('\n')[0] ?? '').split(/\s+/);
  const path = address
    .replace(/\$\{[^}]*\}/g, '')
    .replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '')
    .replace(/[?#].*$/, '');
  const last = path.split('/').findLast((part) => part !== '') ?? '';
  return {
    id: freeId(method.toLowerCase() + ' ' + last, [], 'step'),
    type: 'request',
    ...(title === undefined || title.trim() === '' ? {} : { title }),
    request,
  };
}
