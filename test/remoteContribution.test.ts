// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

interface Contributes {
  commands: { command: string; title: string; category?: string }[];
  menus: Record<string, { command?: string; when?: string }[]>;
  configuration: { properties: Record<string, Record<string, unknown>> };
}

const read = (name: string): string => readFileSync(path.join(__dirname, '..', name), 'utf8');
const { contributes } = JSON.parse(read('package.json')) as { contributes: Contributes };
const names = JSON.parse(read('package.nls.json')) as Record<string, string>;
const textOf = (key: unknown): string | undefined => names[String(key).slice(1, -1)];

describe('Remote control in package.json', () => {
  it.each([
    ['aitoolbelt.openRemoteControl', 'Open remote control', undefined],
    ['aitoolbelt.stopRemoteControl', 'Stop remote control', 'aitoolbelt.remoteControlOn'],
  ])('%s has a title, and its place in the Command Palette', (id, title, when) => {
    const command = contributes.commands.find((item) => item.command === id);
    expect(textOf(command?.title)).toBe(title);
    expect(command?.category).toBe('%command.category%');
    const entry = contributes.menus['commandPalette']?.find((item) => item.command === id);
    expect(entry?.when).toBe(when);
  });

  it.each([
    ['port', { type: 'integer', default: 21071, minimum: 1024, maximum: 65535 }],
    ['https', { type: 'boolean', default: true }],
    ['autoStart', { type: 'boolean', default: false }],
  ])('the setting %s cannot be changed by a workspace', (name, expected) => {
    const setting = contributes.configuration.properties[`aitoolbelt.remoteControl.${name}`];
    expect(setting).toMatchObject({ ...expected, scope: 'machine' });
    expect(textOf(setting?.['markdownDescription'])).toBeTruthy();
  });
});
