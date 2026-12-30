// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { drawDiagram, MAX_DIAGRAM } from '../../src/webview/phone/diagrams';

const svgOf = async (text: string, isDark = false): Promise<string> => {
  const drawn = await drawDiagram(text, isDark);
  return 'svg' in drawn ? drawn.svg : `problem: ${drawn.problem}`;
};

describe('drawDiagram', () => {
  it('makes an SVG with its size, for light and dark', async () => {
    const drawn = await drawDiagram('flowchart TD\n  A --> B', false);
    expect(drawn).toMatchObject({ svg: expect.stringMatching(/^<svg /) as string });
    expect('svg' in drawn && drawn.width > 0).toBe(true);
    expect(await svgOf('flowchart TD\n  A --> B', true)).not.toBe(
      await svgOf('flowchart TD\n  A --> B'),
    );
  });

  it.each([
    'sequenceDiagram\n  A->>B: Hi',
    'classDiagram\n  A <|-- B',
    'stateDiagram-v2\n  [*] --> A',
    'erDiagram\n  A ||--o{ B : has',
    'gantt\n  title T\n  dateFormat YYYY-MM-DD\n  A :a, 2026-01-01, 3d',
    'pie\n  "A" : 1\n  "B" : 2',
    'gitGraph\n  commit\n  branch b\n  commit',
    'mindmap\n  root\n    A',
  ])('draws %j', async (text) => {
    expect(await svgOf(text)).toMatch(/^<svg /);
  });

  it('gives one line about an error', async () => {
    const drawn = await drawDiagram('flowchart TD\n  A --', false);
    expect(drawn).toEqual({ problem: expect.stringMatching(/^This diagram.*line 2.*$/) as string });
  });

  it('has no scripts and no links to run', async () => {
    const svg = await svgOf(
      [
        '%%{init: {"securityLevel": "loose"}}%%',
        'flowchart TD',
        '  A["<img src=x onerror=alert(1)><script>alert(1)</script>"] --> B',
        '  click B "javascript:alert(1)"',
      ].join('\n'),
    );
    expect(svg).toMatch(/^<svg /);
    expect(svg).not.toMatch(/<script|<img|javascript:/i);
  });

  it('does not draw a very long text', async () => {
    const problem = 'This diagram is too large to show.';
    expect(await drawDiagram('x'.repeat(MAX_DIAGRAM + 1), false)).toEqual({ problem });
  });
});
