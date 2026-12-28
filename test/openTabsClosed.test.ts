// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { expect, it } from 'vitest';

import { closedTabs, type OpenTab } from '../src/openTabs/closedTabs';

const tab = (key: string, column = 1, isPreview = false): OpenTab => ({ key, column, isPreview });

it.each<[string, OpenTab[], OpenTab[], string[]]>([
  ['a closed tab', [tab('a'), tab('b')], [tab('b')], ['a']],
  ['a tab in another group', [tab('a')], [tab('a', 2)], []],
  ['one of two tabs', [tab('a'), tab('a', 2)], [tab('a', 2)], []],
  ['a replaced preview tab', [tab('a', 1, true)], [tab('b', 1, true)], []],
  ['a closed preview tab', [tab('a', 1, true), tab('b')], [tab('b')], ['a']],
  ['a closed normal tab beside a new one', [tab('a')], [tab('b')], ['a']],
  [
    'a preview tab replaced by a file that is also open in another group',
    [tab('a', 1, true), tab('b', 2)],
    [tab('b', 1, true), tab('b', 2)],
    [],
  ],
  [
    'a preview tab replaced by one more tab with the same key',
    [tab('a', 1, true), tab('')],
    [tab(''), tab('')],
    [],
  ],
  [
    'a closed preview tab alone in its group, so the next group gets its column',
    [tab('a', 1, true), tab('b', 2)],
    [tab('b', 1)],
    ['a'],
  ],
  [
    'a closed preview tab, with a new tab in another group',
    [tab('a', 1, true), tab('b')],
    [tab('b'), tab('c', 2)],
    ['a'],
  ],
])('%s', (_name, before, after, keys) => {
  expect(closedTabs(before, after).map(({ key }) => key)).toEqual(keys);
});
