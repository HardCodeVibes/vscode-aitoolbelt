// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

interface Contributes {
  languages: { id: string; extensions: string[] }[];
  customEditors: {
    viewType: string;
    displayName: string;
    priority: string;
    selector: { filenamePattern: string }[];
  }[];
  commands: { command: string; title: string; category?: string; icon?: string }[];
  menus: Record<string, { command?: string; when?: string; group?: string }[]>;
}

const read = (name: string): string => readFileSync(path.join(__dirname, '..', name), 'utf8');
const { contributes } = JSON.parse(read('package.json')) as { contributes: Contributes };
const names = JSON.parse(read('package.nls.json')) as Record<string, string>;
const textOf = (key: string | undefined): string | undefined => names[key?.slice(1, -1) ?? ''];

describe('boards in package.json', () => {
  it('opens .ai-board files in the board editor', () => {
    const editor = contributes.customEditors.find((item) => item.viewType === 'aitoolbelt.board');
    expect(editor).toMatchObject({
      priority: 'default',
      selector: [{ filenamePattern: '*.ai-board' }],
    });
    expect(textOf(editor?.displayName)).toBe('Board');
    const json = contributes.languages.find((item) => item.id === 'json');
    expect(json?.extensions).toContain('.ai-board');
  });

  it.each([
    ['aitoolbelt.createBoard', 'Create board', undefined],
    ['aitoolbelt.openBoard', 'Open board', undefined],
    ['aitoolbelt.openBoardAsJson', 'Open board as JSON', 'resourceExtname == .ai-board'],
  ])('%s has a title and its place', (id, title, when) => {
    const command = contributes.commands.find((item) => item.command === id);
    expect(textOf(command?.title)).toBe(title);
    expect(command?.category).toBe('%command.category%');
    const inPalette = contributes.menus['commandPalette']?.find((item) => item.command === id);
    expect(inPalette?.when).toBe(when);
  });

  it('has the button "Open board as JSON" in the title of the board editor', () => {
    const id = 'aitoolbelt.openBoardAsJson';
    expect(contributes.menus['editor/title']?.find((item) => item.command === id)).toMatchObject({
      when: 'activeCustomEditorId == aitoolbelt.board',
      group: 'navigation',
    });
  });

  it('has the button "Open board" in the title of the text editor', () => {
    const id = 'aitoolbelt.openBoard';
    expect(contributes.menus['editor/title']?.find((item) => item.command === id)).toMatchObject({
      when: 'resourceExtname == .ai-board && activeCustomEditorId != aitoolbelt.board',
      group: 'navigation',
    });
    expect(contributes.commands.find((item) => item.command === id)?.icon).toBe('$(project)');
  });

  it('names boards in the description for untrusted folders', () => {
    expect(names['capabilities.untrustedWorkspaces.description']).toContain('boards');
  });
});
