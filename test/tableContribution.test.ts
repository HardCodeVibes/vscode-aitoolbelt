// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { READ_ONLY_ENDINGS, TEXT_ENDINGS } from '../src/tables/formats';

interface Contributes {
  customEditors: {
    viewType: string;
    displayName: string;
    priority: string;
    selector: { filenamePattern: string }[];
  }[];
  commands: { command: string; title: string; category?: string; icon?: string }[];
  menus: Record<string, { command?: string; when?: string; group?: string }[]>;
}

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(__dirname, '..', name), 'utf8'));
const { contributes } = readJson('package.json') as { contributes: Contributes };
const names = readJson('package.nls.json') as Record<string, string>;

const editorOf = (viewType: string) =>
  contributes.customEditors.find((item) => item.viewType === viewType);
const patterns = (viewType: string): string[] | undefined =>
  editorOf(viewType)?.selector.map(({ filenamePattern }) => filenamePattern);

describe('table editors in package.json', () => {
  it('offers Open as text only in the table', () => {
    for (const menu of ['commandPalette', 'editor/title']) {
      const items = contributes.menus[menu]?.filter(
        ({ command }) => command === 'aitoolbelt.openTableAsText',
      );
      expect(items?.map(({ when }) => when)).toEqual([
        'activeCustomEditorId == aitoolbelt.tableText',
      ]);
    }
  });

  it('opens the read-only formats on a click', () => {
    expect(editorOf('aitoolbelt.table')?.priority).toBe('default');
    expect(patterns('aitoolbelt.table')).toEqual(READ_ONLY_ENDINGS.map((ending) => '*.' + ending));
  });

  it('opens CSV and TSV as text, with the table as an option', () => {
    expect(editorOf('aitoolbelt.tableText')?.priority).toBe('option');
    expect(patterns('aitoolbelt.tableText')).toEqual(TEXT_ENDINGS.map((ending) => '*.' + ending));
  });

  it('keeps XLSX and ODS in the archive editor', () => {
    expect(patterns('aitoolbelt.archiveOption')).toEqual(
      expect.arrayContaining(['*.xlsx', '*.ods']),
    );
  });

  it('has a name for both', () => {
    for (const viewType of ['aitoolbelt.table', 'aitoolbelt.tableText']) {
      expect(editorOf(viewType)?.displayName).toBe('%customEditor.table.displayName%');
    }
    expect(names['customEditor.table.displayName']).toBe('Table Editor');
  });

  it.each([
    ['aitoolbelt.openAsTable', 'openAsTable', 'Open as table', '$(table)'],
    ['aitoolbelt.openTableAsText', 'openTableAsText', 'Open as text', '$(go-to-file)'],
  ])('%s has a title, a condition and a button', (id, key, title, icon) => {
    const command = contributes.commands.find((item) => item.command === id);
    expect(command).toEqual({
      command: id,
      title: `%command.${key}.title%`,
      category: '%command.category%',
      icon,
    });
    expect(names[`command.${key}.title`]).toBe(title);
    for (const menu of ['commandPalette', 'editor/title']) {
      const items = contributes.menus[menu]?.filter((item) => item.command === id) ?? [];
      expect(items).toHaveLength(1);
      expect(items[0]?.when).toMatch(/resourceExtname|activeCustomEditorId/);
    }
  });
});
