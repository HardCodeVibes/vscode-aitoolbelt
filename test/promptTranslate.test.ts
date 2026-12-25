// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { PROMPT_MESSAGES, formatMessage, type PromptMessageId } from '../src/prompts/messages';
import { PathChangedError } from '../src/prompts/paths';
import { RESOLVE_MESSAGES, type ResolveMessage } from '../src/prompts/resolver';
import { ScriptError } from '../src/prompts/scriptRunner';
import { SEND_BLOCK_REASONS } from '../src/prompts/send';
import {
  translateErrorText,
  translatePromptMessage,
  translateResolveMessage,
  translateSendBlockReason,
  type L10n,
} from '../src/prompts/translate';

/** Formats like VS Code's l10n.t (format2 in microsoft/vscode src/vs/base/common/strings.ts). */
function format2(message: string, args: readonly string[]): string {
  return message.replace(/{([^}]+)}/g, (match, key: string) => {
    // Like format2: the key is looked up as it is ("{0" is no key, so the match stays).
    const value: unknown = Reflect.get(args, key);
    return typeof value === 'string' ? value : match;
  });
}

/** A fake vscode.l10n: records the literal text and formats it like VS Code. */
function fakeL10n(): L10n & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    t: (message: string, ...args: string[]) => {
      seen.push(message);
      return format2(message, args);
    },
  };
}

describe('message texts', () => {
  it('have no "{" right before a placeholder (VS Code would not format it)', () => {
    const texts = [
      ...Object.values(PROMPT_MESSAGES),
      ...Object.values(RESOLVE_MESSAGES),
      ...Object.values(SEND_BLOCK_REASONS),
    ];
    for (const text of texts) {
      expect(text, text).not.toMatch(/{{/);
    }
  });
});

describe('translatePromptMessage', () => {
  it('has a literal translation for every message of the pure modules', () => {
    for (const id of Object.keys(PROMPT_MESSAGES) as PromptMessageId[]) {
      const l10n = fakeL10n();
      const args = ['A', 'B'];
      const text = translatePromptMessage(l10n, id, args);
      // The literal must be exactly the English text, else the lookup finds no translation.
      expect(l10n.seen, id).toEqual([PROMPT_MESSAGES[id]]);
      expect(text, id).toBe(formatMessage(PROMPT_MESSAGES[id], args));
    }
  });
});

describe('translateResolveMessage', () => {
  it('has a literal translation for every resolver message', () => {
    for (const key of Object.keys(RESOLVE_MESSAGES) as ResolveMessage[]) {
      const l10n = fakeL10n();
      translateResolveMessage(l10n, key, 'x');
      expect(l10n.seen, key).toEqual([RESOLVE_MESSAGES[key]]);
    }
  });
});

describe('translateSendBlockReason', () => {
  it('has a literal translation for every reason', () => {
    for (const reason of Object.values(SEND_BLOCK_REASONS)) {
      const l10n = fakeL10n();
      expect(translateSendBlockReason(l10n, reason, false)).toBe(reason);
      expect(l10n.seen).toEqual([reason]);
    }
  });
  it('asks to choose an environment when the form can do that', () => {
    expect(translateSendBlockReason(fakeL10n(), SEND_BLOCK_REASONS.noEnvironment, true)).toBe(
      'Choose a coding environment first.',
    );
  });
});

describe('translateErrorText', () => {
  it('translates errors with a message id and keeps other texts', () => {
    const l10n = fakeL10n();
    expect(translateErrorText(l10n, ScriptError.of('moduleNotFound', ['./x']))).toBe(
      "Cannot find the module './x'.",
    );
    expect(l10n.seen).toEqual([PROMPT_MESSAGES.moduleNotFound]);
    expect(translateErrorText(l10n, new ScriptError('from the script'))).toBe('from the script');
    expect(translateErrorText(l10n, new PathChangedError('/a'))).toBe(RESOLVE_MESSAGES.changed);
    expect(translateErrorText(l10n, 'text')).toBe('text');
  });
});
