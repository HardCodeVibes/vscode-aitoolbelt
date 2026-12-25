// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { BRIDGE_TOOLS, SHOW_DESIGN_MOCKUPS_TOOL, parseShowMockupsArgs } from '../src/bridge/tools';

const FOLDER = '/workspace/.aitools/mockups';
const d = { path: `${FOLDER}/a.html`, title: 'A', device: 'smartphone' };

function sizeOf(design: Record<string, unknown>): unknown {
  const parsed = parseShowMockupsArgs({ designs: [design] });
  return parsed.ok ? parsed.value.designs[0]?.size : parsed.error;
}

function errorOf(args: unknown): string {
  const parsed = parseShowMockupsArgs(args);
  return parsed.ok ? '' : parsed.error;
}

describe('tool vscode_show_design_mockups', () => {
  it('is offered with examples, the HTML rules and the stop rule', () => {
    expect(BRIDGE_TOOLS).toContain(SHOW_DESIGN_MOCKUPS_TOOL);
    const text = SHOW_DESIGN_MOCKUPS_TOOL.description;
    expect(text.split('Example:').length - 1).toBe(2);
    for (const part of ['data:', 'Do not call this tool again to wait', FOLDER]) {
      expect(text).toContain(part);
    }
  });

  it('describes every field of a design', () => {
    const items = SHOW_DESIGN_MOCKUPS_TOOL.inputSchema.properties['designs']?.items;
    expect(items?.required).toEqual(['path', 'title', 'device']);
    expect(items?.additionalProperties).toBe(false);
    for (const property of Object.values(items?.properties ?? {})) {
      expect(property.description.length).toBeGreaterThan(20);
    }
  });

  it('keeps all fields', () => {
    const design = { ...d, description: 'Text' };
    expect(parseShowMockupsArgs({ message: 'Hi', designs: [design] })).toEqual({
      ok: true,
      value: { message: 'Hi', designs: [{ ...design, size: { width: 390, height: 844 } }] },
    });
  });

  it('allows emojis that have a joiner', () => {
    const joiner = String.fromCodePoint(0x200d);
    const title = ['👩', '💻'].join(joiner);
    expect(errorOf({ designs: [{ ...d, title }] })).toBe('');
  });

  it('knows the sizes of the devices', () => {
    expect(sizeOf(d)).toEqual({ width: 390, height: 844 });
    expect(sizeOf({ ...d, orientation: 'landscape' })).toEqual({ width: 844, height: 390 });
    expect(sizeOf({ ...d, device: 'tablet' })).toEqual({ width: 820, height: 1180 });
    expect(sizeOf({ ...d, device: 'desktop' })).toEqual({ width: 1440, height: 900 });
    expect(sizeOf({ ...d, device: 'desktop', orientation: 'portrait' })).toEqual({
      width: 900,
      height: 1440,
    });
    expect(sizeOf({ ...d, device: 'custom', width: 100, height: 8000 })).toEqual({
      width: 100,
      height: 8000,
    });
  });

  it.each([
    ['custom without a side', { ...d, device: 'custom', width: 100 }],
    ['custom too small', { ...d, device: 'custom', width: 99, height: 100 }],
    ['custom too big', { ...d, device: 'custom', width: 100, height: 8001 }],
    ['custom with a fraction', { ...d, device: 'custom', width: 100.5, height: 100 }],
    [
      'custom with orientation',
      { ...d, device: 'custom', width: 100, height: 100, orientation: 'portrait' },
    ],
    ['device with width', { ...d, width: 100 }],
    ['unknown device', { ...d, device: 'watch' }],
    ['device from the prototype', { ...d, device: 'constructor' }],
    ['unknown orientation', { ...d, orientation: 'up' }],
    ['empty title', { ...d, title: '' }],
    ['blank title', { ...d, title: '   ' }],
    ['long title', { ...d, title: 'x'.repeat(101) }],
    ['title with a line break', { ...d, title: 'a\nb' }],
    ['title with invisible characters', { ...d, title: `a${String.fromCodePoint(0x202e)}b` }],
    ['path with a line break', { ...d, path: `${FOLDER}/a\n2. b.html` }],
    [
      'path with invisible characters',
      { ...d, path: `${FOLDER}/${String.fromCodePoint(0x200b)}.html` },
    ],
    ['long description', { ...d, description: 'x'.repeat(1001) }],
    ['other folder', { ...d, path: '/workspace/a.html' }],
    ['path out of the folder', { ...d, path: `${FOLDER}/../a.html` }],
    ['not .html', { ...d, path: `${FOLDER}/a.htm` }],
    ['unknown key', { ...d, color: 'red' }],
    ['not an object', 'a.html'],
  ])('refuses a design: %s', (_name, design) => {
    // Another path, so the error is not only about the same path twice.
    const first = { ...d, path: `${FOLDER}/first.html` };
    const error = errorOf({ designs: [first, design] });
    expect(error).toMatch(/^designs\[1\]/);
    expect(error).not.toContain('twice');
  });

  it('refuses wrong calls', () => {
    expect(errorOf(undefined)).not.toBe('');
    expect(errorOf({})).not.toBe('');
    expect(errorOf({ designs: [] })).not.toBe('');
    const many = Array.from({ length: 11 }, (_, i) => ({ ...d, path: `${FOLDER}/${i}.html` }));
    expect(errorOf({ designs: many })).not.toBe('');
    expect(parseShowMockupsArgs({ designs: many.slice(1) }).ok).toBe(true);
    expect(errorOf({ designs: [d], message: 'x'.repeat(2001) })).toContain('message');
    expect(errorOf({ designs: [d], extra: 1 })).toContain('extra');
  });

  it('refuses the same path twice, also when it is written in another way', () => {
    expect(errorOf({ designs: [d, { ...d, path: `${FOLDER}/./a.html` }] })).toMatch(
      /^designs\[1\]/,
    );
  });
});
