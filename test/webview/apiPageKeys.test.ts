// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, expect, it } from 'vitest';

import { pageKey } from '../../src/webview/api/pageKeys';

afterEach(() => {
  document.body.replaceChildren();
});

it('keeps Ctrl+G only in the code editor: elsewhere VS Code needs it', () => {
  const editor = document.createElement('div');
  editor.className = 'code-editor';
  const [inside, outside] = [document.createElement('input'), document.createElement('input')];
  editor.append(inside);
  document.body.append(editor, outside);
  const keyOn = (element: HTMLElement, key: string): string | undefined => {
    let result: string | undefined;
    const listener = (event: KeyboardEvent): void => {
      result = pageKey(event);
    };
    document.addEventListener('keydown', listener, { once: true });
    element.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true }));
    return result;
  };
  expect([keyOn(inside, 'g'), keyOn(outside, 'g')]).toEqual(['g', undefined]);
  expect([keyOn(inside, 'k'), keyOn(outside, 'k')]).toEqual(['k', 'k']);
});
