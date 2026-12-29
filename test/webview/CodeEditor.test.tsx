// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CodeEditor, type CodeEditorHandle } from '../../src/webview/shared/CodeEditor';

beforeEach(() => {
  document.body.innerHTML = '<div id="root" data-nonce="abc"></div>';
});
afterEach(() => {
  cleanup();
});

function open(more: Partial<Parameters<typeof CodeEditor>[0]> = {}) {
  const ref = createRef<CodeEditorHandle>();
  const changes: string[] = [];
  render(
    <CodeEditor
      ref={ref}
      text="GET /a"
      language="http-request"
      label="Request"
      onChange={(text) => {
        changes.push(text);
      }}
      {...more}
    />,
  );
  const box = screen.getByRole('textbox', { name: 'Request' });
  const press = (key: string, code = 'Key' + key.toUpperCase()): void => {
    act(() => {
      box.dispatchEvent(
        new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
  };
  return { ref, changes, box, press };
}

describe('CodeEditor', () => {
  it('replaces the text as one undo step', () => {
    const { ref, changes, box, press } = open();
    act(() => {
      ref.current?.replaceAll('POST /b');
    });
    expect(box.textContent).toBe('POST /b');
    // Only the user changes the text.
    expect(changes).toEqual([]);
    press('z');
    expect(box.textContent).toBe('GET /a');
    expect(changes).toEqual(['GET /a']);
  });

  it('sends with Ctrl+Enter', () => {
    let count = 0;
    const { press, box } = open({
      onSubmit: () => {
        count++;
      },
    });
    press('Enter', 'Enter');
    expect(count).toBe(1);
    expect(box.textContent).toBe('GET /a');
  });

  it('opens the endpoint list with Ctrl+K and keeps the text', () => {
    let count = 0;
    const { press, box } = open({
      onOpenList: () => {
        count++;
      },
    });
    press('k');
    expect(count).toBe(1);
    expect(box.textContent).toBe('GET /a');
  });

  it('marks the line of a problem', () => {
    const { box } = open({ text: 'GET /a\nbad', problems: [{ line: 2, message: 'No header' }] });
    expect(box.querySelector('[title="No header"]')?.textContent).toBe('bad');
  });

  it('shows "Sent as Base64" at a basic login', () => {
    const { box } = open({ text: 'GET /a\nAuthorization: Basic a:b' });
    expect(box.querySelectorAll('.cm-line')[1]?.textContent).toContain('Sent as Base64');
  });

  it('shows "Sent as multipart" at the header of a form, and follows the text', () => {
    const { box, ref } = open({
      text: 'POST /a\nContent-Type: multipart/form-data\nAuthorization: Basic a:b\n\na=1',
    });
    const lines = (): string[] => [...box.querySelectorAll('.cm-line')].map((l) => l.textContent);
    expect(lines()[1]).toBe('Content-Type: multipart/form-dataSent as multipart');
    expect(lines()[2]).toContain('Sent as Base64');
    expect(box.querySelectorAll('.cm-hint')).toHaveLength(2);
    act(() => {
      ref.current?.replaceAll('POST /a\nContent-Type: multipart/form-data; boundary=x');
    });
    expect(box.querySelector('.cm-hint')).toBeNull();
  });

  it('uses the nonce of the page for its styles', () => {
    open();
    const styles = [...document.querySelectorAll('style')];
    expect(styles.map((style) => style.getAttribute('nonce'))).toContain('abc');
  });
});
