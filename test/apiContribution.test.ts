// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, it } from 'vitest';

interface Contributes {
  customEditors: { viewType: string; priority: string; selector: unknown }[];
  commands: { command: string; title: string; category?: string; icon?: string }[];
  menus: Record<string, { command?: string; when?: string; group?: string }[]>;
}

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(__dirname, '..', name), 'utf8'));
const { contributes } = readJson('package.json') as { contributes: Contributes };
const names = readJson('package.nls.json') as Record<string, string>;
const whenIn = (menu: string, command: string): (string | undefined)[] | undefined =>
  contributes.menus[menu]?.filter((item) => item.command === command).map(({ when }) => when);

it('has the editor as an option for JSON and YAML', () => {
  expect(contributes.customEditors).toContainEqual({
    viewType: 'aitoolbelt.apiClient',
    displayName: '%customEditor.apiClient.displayName%',
    selector: [
      { filenamePattern: '*.json' },
      { filenamePattern: '*.yaml' },
      { filenamePattern: '*.yml' },
    ],
    priority: 'option',
  });
  expect(names['customEditor.apiClient.displayName']).toBe('API Client');
});

it('has the two commands', () => {
  for (const [command, title] of [
    ['openApiClient', 'Open as API client'],
    ['openApiFileAsText', 'Open API file as text'],
  ]) {
    const item = contributes.commands.find((entry) => entry.command === `aitoolbelt.${command}`);
    expect(item).toMatchObject({
      title: `%command.${command}.title%`,
      category: '%command.category%',
    });
    expect(item?.icon).toMatch(/^\$\([a-z-]+\)$/);
    expect(names[`command.${command}.title`]).toBe(title);
  }
});

it('shows each button only where it helps', () => {
  expect(whenIn('editor/title', 'aitoolbelt.openApiClient')).toEqual([
    'aitoolbelt.isOpenApi && activeCustomEditorId != aitoolbelt.apiClient',
  ]);
  expect(whenIn('commandPalette', 'aitoolbelt.openApiClient')).toEqual(['aitoolbelt.isOpenApi']);
  for (const menu of ['editor/title', 'commandPalette']) {
    expect(whenIn(menu, 'aitoolbelt.openApiFileAsText')).toEqual([
      'activeCustomEditorId == aitoolbelt.apiClient',
    ]);
  }
});
