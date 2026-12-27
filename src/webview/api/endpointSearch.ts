// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Pure: the groups of the endpoint list, and its search. */

import type { ApiEndpoint } from '../../api/types';
import { t } from '../strings';

interface EndpointGroup {
  tag: string;
  items: ApiEndpoint[];
}

/** The groups in the order of the file. An endpoint is in the group of each of its tags. */
export function groupsOf(endpoints: readonly ApiEndpoint[], query: string): EndpointGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, ApiEndpoint[]>();
  for (const endpoint of endpoints) {
    const text = searchText(endpoint);
    if (words.every((word) => text.includes(word))) {
      for (const tag of endpoint.tags.length > 0 ? new Set(endpoint.tags) : ['']) {
        const items = groups.get(tag);
        if (items) {
          items.push(endpoint);
        } else {
          groups.set(tag, [endpoint]);
        }
      }
    }
  }
  return [...groups].map(([tag, items]) => ({ tag: tag === '' ? t('Other') : tag, items }));
}

function searchText({ method, path, title, tags, operationId = '' }: ApiEndpoint): string {
  return [method, path, title, operationId, ...tags].join('\n').toLowerCase();
}

export function countText(count: number): string {
  if (count === 0) {
    return t('No endpoints found.');
  }
  return count === 1 ? t('1 endpoint') : t('{0} endpoints', count);
}
