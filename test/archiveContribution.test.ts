// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ARCHIVE_SCHEME } from '../src/archives/archiveUri';
import { DEFAULT_ENDINGS, OPTION_ENDINGS } from '../src/archives/formats';

interface CustomEditor {
  viewType: string;
  displayName: string;
  priority: string;
  selector: { filenamePattern: string }[];
}

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(__dirname, '..', name), 'utf8'));
const { activationEvents, contributes } = readJson('package.json') as {
  activationEvents: string[];
  contributes: { customEditors: CustomEditor[]; commands: { command: string }[] };
};

function editor(viewType: string): CustomEditor {
  const found = contributes.customEditors.filter((item) => item.viewType === viewType);
  expect(found).toHaveLength(1);
  return found[0] as CustomEditor;
}

const patterns = (viewType: string): string[] =>
  editor(viewType).selector.map(({ filenamePattern }) => filenamePattern);

describe('archive editors in package.json', () => {
  it('opens common archives on a click', () => {
    expect(editor('aitoolbelt.archive').priority).toBe('default');
    expect(patterns('aitoolbelt.archive')).toEqual(DEFAULT_ENDINGS.map((e) => '*.' + e));
  });

  it('offers other files in Open With', () => {
    expect(editor('aitoolbelt.archiveOption').priority).toBe('option');
    expect(patterns('aitoolbelt.archiveOption')).toEqual(OPTION_ENDINGS.map((e) => '*.' + e));
  });

  it('has a name for both', () => {
    const names = readJson('package.nls.json') as Record<string, string>;
    for (const viewType of ['aitoolbelt.archive', 'aitoolbelt.archiveOption']) {
      const key = /^%(.+)%$/.exec(editor(viewType).displayName)?.[1] ?? '';
      expect(names[key]).toBe('Archive Editor');
    }
  });

  it('starts the extension for files in archives', () => {
    expect(activationEvents).toContain('onFileSystem:' + ARCHIVE_SCHEME);
  });

  it('adds no command', () => {
    expect(contributes.commands.filter(({ command }) => /archive/i.test(command))).toEqual([]);
  });
});
