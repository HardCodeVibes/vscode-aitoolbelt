// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import type { MockupDesign, MockupSet } from '../src/mockups/sets';
import {
  feedbackText,
  figmaAgentText,
  limitText,
  noticeText,
  shownText,
} from '../src/mockups/texts';

function design(name: string, extra: Partial<MockupDesign>): MockupDesign {
  return {
    id: name,
    path: `/workspace/.aitools/mockups/login-${name}.html`,
    title: `Login, variant ${name.toUpperCase()}`,
    device: 'smartphone',
    size: { width: 390, height: 844 },
    html: '',
    revision: 1,
    open: true,
    chosen: false,
    comment: '',
    dirty: false,
    ...extra,
  };
}

function setOf(...designs: MockupDesign[]): MockupSet {
  return { id: 's', environment: 'env', designs };
}

describe('texts for the agent', () => {
  it('lists the feedback of all designs', () => {
    const set = setOf(
      design('a', { chosen: true, comment: ' Make the button bigger. ' }),
      design('b', {}),
    );
    expect(feedbackText(set)).toBe(
      [
        'AI ToolBelt: the user reviewed your design mockups.',
        '1. "Login, variant A" (/workspace/.aitools/mockups/login-a.html): chosen. Comment: Make the button bigger.',
        '2. "Login, variant B" (/workspace/.aitools/mockups/login-b.html): not chosen. No comment.',
        'If the comments ask for changes, change the files and call vscode_show_design_mockups once.',
        'If not, continue with the chosen designs. Do not call the tool only to wait.',
      ].join('\n'),
    );
  });

  it('keeps long comments and makes titles safe', () => {
    const text = feedbackText(setOf(design('a', { title: 'The "best"', comment: 'one\ntwo' })));
    expect(text).toContain('1. "The \'best\'" (');
    expect(text).toContain('Comment: one\ntwo\n');
  });

  it('says what opened, what is blocked and when to stop', () => {
    const text = shownText([
      { title: 'A', path: '/workspace/.aitools/mockups/a.html', external: ['https://x.test/a.js'] },
      { title: 'B', path: '/workspace/.aitools/mockups/b.html', external: [] },
    ]);
    expect(text).toContain('Opened 2 designs in VS Code');
    expect(text).toContain('/workspace/.aitools/mockups/b.html');
    expect(text).toContain('https://x.test/a.js');
    expect(
      text.endsWith(
        'Do not call this tool again to wait. The feedback comes into your terminal. Stop now and wait for the user.',
      ),
    ).toBe(true);
    expect(shownText([{ title: 'A', path: 'p', external: [] }])).toContain('Opened 1 design in');
  });

  it('stops an agent that calls too often', () => {
    for (const part of ['Stop now', 'Allow More Mockups', 'Do not call this tool again']) {
      expect(limitText()).toContain(part);
    }
  });

  it('asks for the import into Figma', () => {
    const text = figmaAgentText('/workspace/.aitools/mockups/a.figma.html');
    expect(text.startsWith('AI ToolBelt:')).toBe(true);
    expect(text).toContain('/workspace/.aitools/mockups/a.figma.html');
    expect(text).toContain('html_to_figma');
    expect(text).toMatch(/ask the user/i);
    expect(text).toMatch(/stop/i);
  });
});

it('noticeText has no links that VS Code makes clickable', () => {
  expect(noticeText('see [a](command:x) and [b](https://x)')).toBe(
    'see [a] (command:x) and [b] (https://x)',
  );
});
