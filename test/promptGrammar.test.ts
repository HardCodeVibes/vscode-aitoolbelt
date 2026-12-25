// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');

function readJson(relative: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, relative), 'utf8')) as unknown;
}

/** Collects the value of every "match", "begin" and "end" key. */
function collectPatterns(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectPatterns(item, found);
    }
  } else if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if ((key === 'match' || key === 'begin' || key === 'end') && typeof value === 'string') {
        found.push(value);
      } else {
        collectPatterns(value, found);
      }
    }
  }
  return found;
}

interface Injection {
  injectionSelector: string;
  repository: { placeholder: { match: string }; escape: { match: string } };
}

const main = readJson('syntaxes/ai-prompt.tmLanguage.json') as { scopeName: string };
const injection = readJson('syntaxes/ai-prompt-placeholder.tmLanguage.json') as Injection;
const placeholder = new RegExp(injection.repository.placeholder.match, 'g');

describe('grammar files', () => {
  it('have the right scopes', () => {
    expect(main.scopeName).toBe('text.aiprompt');
    expect(injection.injectionSelector).toBe('L:text.aiprompt');
  });

  it('use patterns that compile', () => {
    const patterns = [...collectPatterns(main), ...collectPatterns(injection)];
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) {
      expect(() => new RegExp(pattern)).not.toThrow();
    }
  });

  it('are listed in package.json', () => {
    const pkg = readJson('package.json') as {
      activationEvents: string[];
      contributes: {
        languages: { id: string; extensions: string[] }[];
        grammars: { scopeName: string; injectTo?: string[] }[];
      };
    };
    expect(pkg.activationEvents).toContain('onLanguage:ai-prompt');
    expect(pkg.contributes.languages[0]).toMatchObject({
      id: 'ai-prompt',
      extensions: ['.ai-prompt'],
    });
    expect(pkg.contributes.grammars.map((g) => g.scopeName)).toEqual([
      'text.aiprompt',
      'aiprompt.placeholder.injection',
    ]);
  });

  it('have a language configuration with auto-closing for "${"', () => {
    const config = readJson('language-configuration.json') as {
      autoClosingPairs: { open: string; close: string }[];
    };
    expect(config.autoClosingPairs).toContainEqual({ open: '${', close: '}' });
    expect(config.autoClosingPairs.some((pair) => pair.open === "'")).toBe(true);
  });
});

describe('placeholder pattern', () => {
  it('captures name, type and argument', () => {
    const match = new RegExp(injection.repository.placeholder.match).exec("${Name:file:'./a'}");
    expect(match?.slice(1)).toEqual(['${', 'Name', ':', 'file', ':', "'./a'", '}']);
  });

  it('matches a name without a type', () => {
    const match = new RegExp(injection.repository.placeholder.match).exec('${WORKSPACE_PATH}');
    expect(match?.[2]).toBe('WORKSPACE_PATH');
    expect(match?.[4]).toBeUndefined();
  });

  it('keeps escaped quotes inside the argument', () => {
    const match = new RegExp(injection.repository.placeholder.match).exec("${A:env:'it\\'s'}");
    expect(match?.[6]).toBe("'it\\'s'");
  });

  it('does not match after a dollar sign', () => {
    expect('$${Name}'.match(placeholder)).toBeNull();
    expect(new RegExp(injection.repository.escape.match).test('$${Name}')).toBe(true);
  });
});
