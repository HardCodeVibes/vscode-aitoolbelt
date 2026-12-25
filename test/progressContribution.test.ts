// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

interface Contributes {
  viewsContainers: { activitybar: { id: string; title: string; icon: string }[] };
  views: Record<string, { id: string; name: string; type?: string }[]>;
  commands: { command: string; title: string; category?: string; icon?: string }[];
  menus: Record<string, { command?: string; when?: string; group?: string }[]>;
}

const read = (name: string): string => readFileSync(path.join(__dirname, '..', name), 'utf8');
const { contributes } = JSON.parse(read('package.json')) as { contributes: Contributes };
const names = JSON.parse(read('package.nls.json')) as Record<string, string>;
const textOf = (key: string | undefined): string | undefined => names[key?.slice(1, -1) ?? ''];

describe('AI Progress in package.json', () => {
  it('has an own area with an icon that takes the theme color', () => {
    const [container] = contributes.viewsContainers.activitybar;
    expect(container?.id).toBe('aitoolbelt-sidebar');
    expect(textOf(container?.title)).toBe('AI ToolBelt');
    expect(container?.icon).toBe('resources/ai-progress.svg');
    expect(read('.vscodeignore')).toContain('!resources/ai-progress.svg');
    const svg = read('resources/ai-progress.svg');
    expect(svg).toContain('currentColor');
    expect(svg).not.toMatch(/#[0-9a-f]{3}|rgb/i);
  });

  it('has the WebView view', () => {
    const [view] = contributes.views['aitoolbelt-sidebar'] ?? [];
    expect(view).toMatchObject({ id: 'aitoolbelt.progress', type: 'webview' });
    expect(textOf(view?.name)).toBe('AI Progress');
  });

  it.each([
    ['aitoolbelt.showProgress', 'Show AI progress', undefined, false],
    ['aitoolbelt.removeFinishedProgress', 'Remove Finished', '$(clear-all)', true],
    ['aitoolbelt.collapseProgress', 'Collapse All', '$(collapse-all)', true],
  ])('%s has a title and its place', (id, title, icon, isViewButton) => {
    const command = contributes.commands.find((item) => item.command === id);
    expect(textOf(command?.title)).toBe(title);
    expect(command?.category).toBe('%command.category%');
    if (icon !== undefined) {
      expect(command?.icon).toBe(icon);
    }
    const inPalette = contributes.menus['commandPalette']?.find((item) => item.command === id);
    const inView = contributes.menus['view/title']?.find((item) => item.command === id);
    expect(inPalette?.when).toBe(isViewButton ? 'false' : undefined);
    expect(inView?.when).toBe(isViewButton ? 'view == aitoolbelt.progress' : undefined);
  });
});
