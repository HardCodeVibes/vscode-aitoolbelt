// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

interface Contributes {
  commands: { command: string; title: string; category?: string }[];
  submenus?: { id: string; label: string }[];
  menus: Record<string, Record<string, string>[]>;
}

const root = join(__dirname, '..');
const readJson = (name: string): unknown => JSON.parse(readFileSync(join(root, name), 'utf8'));
const { contributes } = readJson('package.json') as { contributes: Contributes };
const nls = readJson('package.nls.json') as Record<string, string>;

const IDS = ['aitoolbelt.submitText', 'aitoolbelt.sendText'];

it('has the submenu at the top of the editor menu', () => {
  expect(contributes.submenus).toContainEqual({
    id: 'aitoolbelt.editorContext',
    label: '%submenu.editorContext.label%',
  });
  expect(contributes.menus['editor/context']).toEqual([
    {
      submenu: 'aitoolbelt.editorContext',
      when: 'aitoolbelt.hasCodingEnvironment',
      group: 'navigation@-100',
    },
  ]);
  expect(nls['submenu.editorContext.label']).toBe('AI Tools');
});

it('lists Submit text before Send text', () => {
  expect(contributes.menus['aitoolbelt.editorContext']).toEqual([
    { command: IDS[0], group: 'navigation@1' },
    { command: IDS[1], group: 'navigation@2' },
  ]);
  expect(nls['command.submitText.title']).toBe('Submit text');
  expect(nls['command.sendText.title']).toBe('Send text');
});

it.each(IDS)('%s is hidden in the palette, but key bindings work', (id) => {
  expect(contributes.menus.commandPalette).toContainEqual({ command: id, when: 'false' });
  const command = contributes.commands.find((c) => c.command === id);
  expect(command?.category).toBe('%command.category%');
  expect(command).not.toHaveProperty('enablement');
});
