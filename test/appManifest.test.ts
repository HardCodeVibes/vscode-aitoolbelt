// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  AI_APP_EXT,
  APP_EDITOR,
  APP_ENTRY,
  APP_MANIFEST,
  ICON_FILES,
  appNameOf,
  parseManifest,
  pickIcon,
} from '../src/apps/manifest';

describe('parseManifest', () => {
  it('parses JSON5 with comments and single quotes', () => {
    const result = parseManifest(`{
      // the author
      author: 'Marcel Kloubert',
      displayName: "My app", // shown in lists
      description: 'Lorem ipsum',
      version: '1.0.0',
    }`);
    expect(result).toEqual({
      ok: true,
      value: {
        author: 'Marcel Kloubert',
        displayName: 'My app',
        description: 'Lorem ipsum',
        version: '1.0.0',
      },
      warnings: [],
    });
  });

  it('accepts an empty file as an empty manifest', () => {
    expect(parseManifest('  \n')).toEqual({ ok: true, value: {}, warnings: [] });
  });

  it('rejects text that is not JSON5', () => {
    const result = parseManifest('{ author: ');
    expect(result.ok).toBe(false);
  });

  it('rejects a value that is not an object', () => {
    for (const text of ['[]', '"x"', '42', 'null']) {
      expect(parseManifest(text).ok).toBe(false);
    }
  });

  it('rejects a version that is not semver', () => {
    const result = parseManifest("{ version: '1.0' }");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('version');
    }
  });

  it('accepts semver with pre-release and build parts', () => {
    const result = parseManifest("{ version: '1.2.3-beta.1+build.5' }");
    expect(result.ok).toBe(true);
  });

  it('warns about unknown keys', () => {
    const result = parseManifest('{ foo: 1 }');
    expect(result).toEqual({ ok: true, value: {}, warnings: ['Unknown key "foo"'] });
  });

  it('rejects non-string values', () => {
    for (const key of ['author', 'displayName', 'description', 'version']) {
      const result = parseManifest(`{ ${key}: 5 }`);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain(key);
      }
    }
  });
});

describe('appNameOf', () => {
  it('strips the .ai-app extension, case-insensitive', () => {
    expect(appNameOf('My Tool.AI-APP')).toBe('My Tool');
    expect(appNameOf('tool.ai-app')).toBe('tool');
  });

  it('keeps folder names', () => {
    expect(appNameOf('my-folder')).toBe('my-folder');
  });
});

describe('pickIcon', () => {
  it('prefers svg, then png, jpg, jpeg, webp, gif', () => {
    expect(pickIcon(['icon.png', 'icon.svg'])).toBe('icon.svg');
    expect(pickIcon(['icon.gif', 'icon.webp'])).toBe('icon.webp');
    expect(ICON_FILES).toEqual([
      'icon.svg',
      'icon.png',
      'icon.jpg',
      'icon.jpeg',
      'icon.webp',
      'icon.gif',
    ]);
  });

  it('returns undefined without an icon', () => {
    expect(pickIcon(['view.tsx', 'icon.bmp'])).toBeUndefined();
  });
});

describe('constants', () => {
  it('names the app files', () => {
    expect([APP_ENTRY, APP_EDITOR, APP_MANIFEST, AI_APP_EXT]).toEqual([
      'view.tsx',
      'editor.ts',
      '.manifest',
      '.ai-app',
    ]);
  });
});
