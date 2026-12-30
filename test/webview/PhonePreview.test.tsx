// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../src/webview/phone/App';
import { RemoteRequestError } from '../../src/webview/phone/client';
import { FakeClient, FakeHistory, shop, tab, textOf } from './phoneFakes';

let client: FakeClient;
let entries: FakeHistory;
let blobs: Blob[];
const revoked = vi.fn<(url: string) => void>();

beforeEach(() => {
  localStorage.clear();
  client = new FakeClient();
  entries = new FakeHistory();
  blobs = [];
  revoked.mockReset();
  vi.stubGlobal('history', entries);
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    blobs.push(blob as Blob);
    return `blob:${blobs.length}`;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoked);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const setText = (text: string): void => {
  client.text.mockImplementation((_windowId, tabId) =>
    Promise.resolve(textOf(tabId.replace(/^id-/, ''), text)),
  );
};

async function openTab(name: string, text: string): Promise<void> {
  setText(text);
  client.page = {
    windows: [shop([tab('a.md'), tab('other.md'), tab('a.ts')])],
    cards: [],
  };
  render(<App client={client} />);
  await screen.findByRole('heading', { name: 'Windows' });
  act(() => {
    client.emit({ kind: 'tabs' });
  });
  await settle();
  await userEvent.click(button(name));
}

/** Opens a.md as preview. */
async function openPreview(text: string): Promise<HTMLElement> {
  await openTab('a.md', text);
  await userEvent.click(await screen.findByRole('button', { name: 'Show Preview' }));
  return screen.findByRole('article', { name: 'a.md' });
}

async function changeText(text: string): Promise<void> {
  setText(text);
  act(() => {
    client.emit({ kind: 'text', windowId: 'w1', tabId: 'id-a.md' });
  });
  await settle();
}

describe('the switch', () => {
  it('starts with the source', async () => {
    await openTab('a.md', '# T');
    expect(await screen.findByRole('textbox', { name: 'a.md' })).toBeDefined();
    expect(button('Show Preview')).toBeDefined();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('switches and remembers', async () => {
    const page = await openPreview('# T');
    expect(within(page).getByRole('heading', { name: 'T' })).toBeDefined();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Markdown' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Wrap Long Lines' })).toBeNull();
    await userEvent.click(button('Large Text'));
    expect(page.classList.contains('is-large')).toBe(true);
    await userEvent.click(button('Back'));
    await settle();
    await userEvent.click(button('other.md'));
    expect(await screen.findByRole('article', { name: 'other.md' })).toBeDefined();
    await userEvent.click(button('Show Source'));
    expect(await screen.findByRole('textbox', { name: 'other.md' })).toBeDefined();
    expect(button('Markdown')).toBeDefined();
  });

  it('has the button only for Markdown', async () => {
    localStorage.setItem('aitoolbelt.reader', '{"isPreview":true}');
    await openTab('a.ts', 'let a;');
    expect(await screen.findByRole('textbox', { name: 'a.ts' })).toBeDefined();
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
  });
});

describe('the text', () => {
  it('shows tables, task lists and the YAML at the start', async () => {
    const page = await openPreview('---\nname: x\n---\n| A |\n| - |\n| b |\n\n- [x] c\n- [ ] d');
    expect(page.querySelector('pre')?.textContent).toBe('name: x');
    expect(within(page).getByRole('cell', { name: 'b' })).toBeDefined();
    const boxes = within(page).getAllByRole('checkbox');
    expect(boxes.map((box) => box.getAttribute('aria-checked'))).toEqual(['true', 'false']);
  });

  it('shows HTML as text', async () => {
    const page = await openPreview(
      '<img src=x onerror=alert(1)>\n\n<!-- hidden -->\n\nend <b>x</b>',
    );
    expect(page.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(page.textContent).toContain('end <b>x</b>');
    expect(page.textContent).not.toContain('hidden');
    expect(page.querySelector('img, b')).toBeNull();
  });

  it('colors code blocks', async () => {
    const page = await openPreview('```ts\nconst a = 1;\n```\n\n```nothing\nplain text\n```');
    const [code, plain] = page.querySelectorAll('pre');
    await waitFor(() => {
      const part = [...(code?.querySelectorAll('span') ?? [])].find(
        ({ textContent }) => textContent === 'const',
      );
      expect(part?.className).toBeTruthy();
    });
    expect(code?.textContent).toBe('const a = 1;');
    expect(plain?.textContent).toBe('plain text');
    expect(plain?.querySelector('span')).toBeNull();
  });
});

describe('links', () => {
  it('opens web links in a new tab', async () => {
    await openPreview('[web](https://a.b/) [mail](mailto:a@b.c)');
    for (const [name, href] of [
      ['web', 'https://a.b/'],
      ['mail', 'mailto:a@b.c'],
    ] as const) {
      const link = screen.getByRole('link', { name });
      expect(link.getAttribute('href')).toBe(href);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('makes other links plain text', async () => {
    const page = await openPreview(
      '[one](javascript:alert(1)) [two](data:text/html,a) [three](/etc/a) [four](vscode://x)',
    );
    expect(page.textContent).toBe('one two three four');
    expect(page.querySelector('a, [role=link], button')).toBeNull();
  });

  it('opens a linked file', async () => {
    client.openLink.mockResolvedValue({ tabId: 'id-other.md' });
    await openPreview('[x](other.md)');
    const before = entries.entries.length;
    await userEvent.click(screen.getByRole('link', { name: 'x' }));
    expect(client.openLink.mock.calls).toEqual([['w1', 'id-a.md', 'other.md']]);
    expect(await screen.findByRole('article', { name: 'other.md' })).toBeDefined();
    expect(entries.entries).toHaveLength(before);
  });

  it('says when a linked file is not there', async () => {
    client.openLink.mockRejectedValue(new RemoteRequestError('not-found'));
    await openPreview('[x](missing.md)');
    await userEvent.click(screen.getByRole('link', { name: 'x' }));
    expect(await screen.findByText('This file or folder is not there any more.')).toBeDefined();
    expect(screen.getByRole('article', { name: 'a.md' })).toBeDefined();
  });

  it('scrolls to a heading and to a footnote', async () => {
    const page = await openPreview('[x](#next-steps) a[^1]\n\n## Next steps\n\n[^1]: Note');
    const scrolled: string[] = [];
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (
      this: HTMLElement,
    ) {
      scrolled.push(this.id);
    });
    const before = entries.entries.length;
    await userEvent.click(screen.getByRole('link', { name: 'x' }));
    await userEvent.click(within(page).getByRole('link', { name: '1' }));
    expect(scrolled).toEqual(['md-next-steps', 'user-content-fn-1']);
    expect(entries.entries).toHaveLength(before);
    expect(location.hash).toBe('');
  });
});

describe('pictures', () => {
  const PICTURE = new Blob(['x'], { type: 'image/png' });

  it('shows a picture of the project', async () => {
    client.picture.mockResolvedValue(PICTURE);
    await openPreview('![Alt](a%20b.png)');
    expect((await screen.findByRole('img', { name: 'Alt' })).getAttribute('src')).toBe('blob:1');
    expect(client.picture.mock.calls).toEqual([['w1', 'id-a.md', 'a%20b.png']]);
  });

  it('shows a placeholder', async () => {
    const page = await openPreview('![Gone](gone.png) ![Web](https://a.b/x.png) ![Svg](a.svg)');
    await settle();
    expect(page.querySelector('img')).toBeNull();
    expect(page.textContent).toContain('Gone');
    expect(page.textContent).toContain('Svg');
    const web = screen.getByRole('link', { name: 'Web' });
    expect(web.getAttribute('href')).toBe('https://a.b/x.png');
    expect(client.picture.mock.calls).toEqual([['w1', 'id-a.md', 'gone.png']]);
  });

  it('puts no link into a link', async () => {
    const page = await openPreview('[![Badge](https://a.b/x.png)](https://c.d/)');
    expect(page.querySelectorAll('a')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Badge' }).getAttribute('href')).toBe('https://c.d/');
  });

  it('keeps pictures and the scroll place when the text changes', async () => {
    client.picture.mockResolvedValue(PICTURE);
    const page = await openPreview('one\n\n![Alt](a.png)');
    const picture = await screen.findByRole('img', { name: 'Alt' });
    page.scrollTop = 40;
    await changeText('one\n\n![Alt](a.png)\n\ntwo');
    expect(await screen.findByText('two')).toBeDefined();
    expect(screen.getByRole('article', { name: 'a.md' })).toBe(page);
    expect(page.scrollTop).toBe(40);
    expect(screen.getByRole('img', { name: 'Alt' })).toBe(picture);
    expect(client.picture).toHaveBeenCalledOnce();
  });

  it('keeps the line that is read when text is added above it', async () => {
    client.picture.mockResolvedValue(PICTURE);
    const rest = 'two\n\nthree\n\n![Alt](a.png)';
    const page = await openPreview(`one\n\n${rest}`);
    const picture = await screen.findByRole('img', { name: 'Alt' });
    // happy-dom has no layout: each block is 100 pixels high.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const index = [...page.children].indexOf(this);
      return new DOMRect(0, index < 0 ? 0 : index * 100 - page.scrollTop, 100, 100);
    });
    page.scrollTop = 130;
    await changeText(`new\n\nalso new\n\none\n\n${rest}`);
    expect(page.scrollTop).toBe(330);
    expect(screen.getByRole('img', { name: 'Alt' })).toBe(picture);
    expect(client.picture).toHaveBeenCalledOnce();
  });

  it('loads failed pictures again after a new connection', async () => {
    client.picture.mockRejectedValueOnce(new RemoteRequestError('offline'));
    await openPreview('![Alt](a.png)');
    await settle();
    expect(screen.queryByRole('img', { name: 'Alt' })).toBeNull();
    client.picture.mockResolvedValue(PICTURE);
    act(() => {
      client.lose();
    });
    await waitFor(
      () => {
        expect(client.streams).toBe(2);
      },
      { timeout: 10_000 },
    );
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    expect(await screen.findByRole('img', { name: 'Alt' })).toBeDefined();
    expect(client.picture).toHaveBeenCalledTimes(2);
  });
});

describe('diagrams', () => {
  const GOOD = '```mermaid\nflowchart TD\n  A --> B\n```\n\nafter it';
  const HALF = '```mermaid\nflowchart TD\n  A --\n```\n\nafter it';
  const PROBLEM = /^This diagram has an error\./;
  const picture = () => screen.findByRole('img', { name: 'Diagram' });

  it('shows a diagram only as a picture', async () => {
    const page = await openPreview(GOOD);
    expect((await picture()).getAttribute('src')).toMatch(/^blob:/);
    expect(page.querySelector('svg, pre')).toBeNull();
    expect(blobs.at(-1)?.type).toBe('image/svg+xml');
  });

  it('shows the problem and the source, and the diagram when it is right', async () => {
    const page = await openPreview(HALF);
    expect((await screen.findByText(PROBLEM)).textContent).toContain('line 2');
    expect(page.querySelector('pre')?.textContent).toBe('flowchart TD\n  A --');
    expect(screen.getByText('after it')).toBeDefined();
    await changeText(GOOD);
    expect(await picture()).toBeDefined();
    expect(screen.queryByText(PROBLEM)).toBeNull();
    expect(page.querySelector('pre')).toBeNull();
  });

  it('opens on the full screen', async () => {
    await openPreview(GOOD);
    await picture();
    const before = entries.entries.length;
    await userEvent.click(button('Open Diagram'));
    const sheet = await screen.findByRole('dialog', { name: 'Diagram' });
    expect(entries.entries).toHaveLength(before + 1);
    const large = await within(sheet).findByRole('img', { name: 'Diagram' });
    const widthOf = () => Number.parseFloat(large.style.width);
    const start = widthOf();
    expect(start).toBeGreaterThan(0);
    await userEvent.click(within(sheet).getByRole('button', { name: 'Larger' }));
    expect(widthOf()).toBeCloseTo(start * 1.25);
    for (let count = 0; count < 20; count++) {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Smaller' }));
    }
    expect(widthOf()).toBeCloseTo(start * 0.4);
    entries.go(-1);
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('article', { name: 'a.md' })).toBeDefined();
    expect(document.activeElement).toBe(button('Open Diagram'));
  });

  it('draws again for dark and light', async () => {
    let isDark = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return isDark;
      },
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }));
    await openPreview(GOOD);
    const light = (await picture()).getAttribute('src');
    isDark = true;
    act(() => {
      for (const listener of listeners) {
        listener();
      }
    });
    await waitFor(async () => {
      expect((await picture()).getAttribute('src')).not.toBe(light);
    });
    expect(revoked.mock.calls).toContainEqual([light]);
  });
});
