// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: ({ secondary, ...props }: ComponentProps<'button'> & { secondary?: boolean }) => (
    <button data-secondary={secondary} {...props} />
  ),
  VscodeIcon: () => null,
  VscodeTextfield: ({ label, children, ...props }: ComponentProps<'input'> & { label: string }) => (
    <>
      <input aria-label={label} {...props} />
      {children}
    </>
  ),
}));

import { BOARD_STRINGS, isBoardMessage } from '../../src/boards/protocol';
import type { BoardFromWebview, BoardToWebview, BoardViewState } from '../../src/boards/protocol';
import type { Board, Card } from '../../src/boards/types';
import { App } from '../../src/webview/board/App';
import { MarkdownText } from '../../src/webview/board/MarkdownText';
import { createRequests } from '../../src/webview/board/requests';

type BoardMessage = Extract<BoardToWebview, { type: 'board' }>;

const VIEW: BoardViewState = {
  filter: { text: '', types: [], priorities: [], blocked: false },
  collapsed: [],
  withoutEpicCollapsed: false,
};

const card = (id: number, more: Partial<Card> = {}): Card => ({
  id,
  type: 'task',
  title: `Card ${id}`,
  status: 'todo',
  priority: 'medium',
  createdAt: '2026-12-26T10:00:00Z',
  createdBy: { kind: 'user', name: 'Sam' },
  ...more,
});

/** Epic 1 with a story, its task and three more cards. Epic 7 with one bug. Card 9 has no epic. */
const CARDS: Card[] = [
  card(1, { type: 'epic', title: 'New checkout', status: 'in-progress', priority: 'high' }),
  card(2, {
    type: 'story',
    title: 'Pay as a guest',
    status: 'in-progress',
    priority: 'urgent',
    parent: 1,
    storyPoints: 5,
    checklist: [
      { text: 'a', done: true },
      { text: 'b', done: false },
    ],
  }),
  card(3, { parent: 2, status: 'done' }),
  card(4, { parent: 1, blockedBy: [2] }),
  card(5, { parent: 1 }),
  card(6, { parent: 1, priority: 'low' }),
  card(7, { type: 'epic', title: 'Faster search' }),
  card(8, { type: 'bug', title: 'Search is slow', status: 'in-review', parent: 7 }),
  card(9, { title: 'Update the libraries' }),
];

const message = (
  cards: Card[] = CARDS,
  more: Partial<BoardMessage> = {},
  board: Partial<Board> = {},
): BoardMessage => ({
  type: 'board',
  uri: 'file:///shop.ai-board',
  board: { version: 1, title: 'Web shop', agentAccess: true, nextId: 5000, cards, ...board },
  revisions: {},
  boardRevision: 'abc123',
  access: 'on',
  canSend: true,
  view: VIEW,
  ...more,
});

let sent: BoardFromWebview[] = [];

beforeEach(() => {
  sent = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function receive(data: BoardToWebview): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
}

function show(data: BoardToWebview = message()): void {
  render(
    <App
      api={{
        postMessage: (value) => {
          // The extension refuses everything else without an answer.
          expect(isBoardMessage(value)).toBe(true);
          sent.push(value);
        },
        getState: () => undefined,
        setState: () => undefined,
      }}
    />,
  );
  receive(data);
}

const row = (name: string): HTMLElement => screen.getByRole('region', { name });
const cell = (rowName: string, status: string): HTMLElement =>
  within(row(rowName)).getByRole('list', { name: status });
const cardButton = (id: number): HTMLElement =>
  screen.getByRole('button', { name: new RegExp(`^#${id}, `) });
const tile = (id: number): HTMLElement => {
  const item = cardButton(id).closest('li');
  if (!item) {
    throw new Error('The card is no list item.');
  }
  return item;
};
const searchField = (): HTMLElement => screen.getByLabelText('Search cards');
const lastView = (): BoardViewState | undefined => {
  const last = sent.findLast((value) => value.type === 'view');
  return last?.view;
};
const applies = () => sent.filter((value) => value.type === 'apply');

async function answer(ok: boolean, error = 'It failed.'): Promise<void> {
  const request = applies().at(-1)?.request ?? -1;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: ok
          ? { type: 'applied', request, ok, added: [] }
          : { type: 'applied', request, ok, error },
      }),
    );
    await Promise.resolve();
  });
}

describe('board view', () => {
  it('asks for the board and shows one row per epic and "Without epic"', () => {
    show();
    expect(sent).toEqual([{ type: 'ready' }]);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Web shop');
    expect(screen.getAllByRole('region').map((item) => item.getAttribute('aria-label'))).toEqual([
      'New checkout',
      'Faster search',
      'Without epic',
    ]);
    expect(cell('New checkout', 'TODOs').children).toHaveLength(3);
    expect(cell('New checkout', 'Done').children).toHaveLength(1);
    expect(cell('Without epic', 'TODOs').children).toHaveLength(1);
  });

  it('does not count epics in the columns', () => {
    show();
    const counts = [...document.querySelectorAll('.column-head .count')];
    expect(counts.map((item) => item.textContent)).toEqual(['4', '1', '1', '1']);
  });

  it('shows the error and opens the JSON', async () => {
    show({
      type: 'error',
      reason: 'broken',
      detail: 'This file is not a valid board.\nThe file is not valid JSON.',
    });
    expect(screen.getByText('This file is not a valid board.')).toBeTruthy();
    expect(screen.getByText('The file is not valid JSON.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Open as JSON' }));
    expect(sent.at(-1)).toEqual({ type: 'openJson' });
  });

  it('shows a short text and New Card for an empty board', () => {
    show(message([]));
    expect(screen.getByText('This board has no cards yet.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'New Card' })).toHaveLength(1);
  });

  it('has each text only once in the list of texts', () => {
    expect(new Set(BOARD_STRINGS).size).toBe(BOARD_STRINGS.length);
  });
});

describe('row of an epic', () => {
  it('shows the progress and moves the epic', async () => {
    show();
    const epic = within(row('New checkout'));
    expect(epic.getByText('1 of 5 done')).toBeTruthy();
    expect(epic.getByText('#1')).toBeTruthy();
    const status = epic.getByLabelText<HTMLSelectElement>('Status of New checkout');
    expect(status.value).toBe('in-progress');
    await userEvent.selectOptions(status, 'done');
    expect(applies()).toMatchObject([{ operations: [{ op: 'move', id: 1, status: 'done' }] }]);
    // The new value stays while the change runs.
    expect(status.value).toBe('done');
    receive(message(CARDS.map((c) => (c.id === 1 ? { ...c, status: 'done' } : c))));
    await answer(true);
    expect(status.value).toBe('done');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('goes back and shows the error when a change fails', async () => {
    show();
    const status = screen.getByLabelText<HTMLSelectElement>('Status of New checkout');
    await userEvent.selectOptions(status, 'done');
    await answer(false, 'The file has just changed on disk.');
    expect(status.value).toBe('in-progress');
    expect(screen.getByRole('alert').textContent).toContain('The file has just changed on disk.');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();

    await userEvent.selectOptions(status, 'done');
    await answer(false);
    expect(screen.getByRole('alert')).toBeTruthy();
    // The next change that works takes the error away.
    await userEvent.selectOptions(status, 'in-review');
    await answer(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not save each step of the arrow keys on the closed select', () => {
    show();
    const status = screen.getByLabelText('Status of New checkout');
    // fireEvent returns false when the default action is stopped.
    const steps = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'];
    for (const key of [...steps, 'Home', 'End', 'PageUp', 'PageDown']) {
      expect(fireEvent.keyDown(status, { key })).toBe(false);
    }
    // These keys open the list or leave the control.
    for (const key of [' ', 'Enter', 'F4', 'Tab', 'Escape']) {
      expect(fireEvent.keyDown(status, { key })).toBe(true);
    }
    expect(fireEvent.keyDown(status, { key: 'ArrowDown', altKey: true })).toBe(true);
  });

  it('collapses', async () => {
    show(message(CARDS, { view: { ...VIEW, collapsed: [7] } }));
    expect(within(row('Faster search')).queryByRole('list')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Cards of New checkout' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(row('New checkout')).queryByRole('list')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cards of Without epic' }));
    await vi.waitFor(() => {
      expect(lastView()).toEqual({ ...VIEW, collapsed: [7, 1], withoutEpicCollapsed: true });
    });
  });
});

describe('card', () => {
  it('shows only what is set', () => {
    show();
    const story = within(tile(2));
    for (const text of ['#2', 'New checkout', 'Pay as a guest', 'Urgent', '5 pts', '1/2']) {
      expect(story.getByText(text)).toBeTruthy();
    }
    expect(story.getByRole('img', { name: 'Story' }).title).toBe('Story');
    expect(tile(5).textContent).not.toContain('Medium');
    expect(tile(6).textContent).toContain('Low');
    expect(tile(5).querySelector('.meta')).toBeNull();
  });

  it('has a name with id, type, title and state', () => {
    show();
    expect(cardButton(8).getAttribute('aria-label')).toBe('#8, Bug, Search is slow, In Review');
    expect(cardButton(4).getAttribute('aria-label')).toBe('#4, Task, Card 4, TODOs, Blocked by #2');
    expect(cardButton(6).getAttribute('aria-label')).toBe('#6, Task, Card 6, TODOs, Low');
  });

  it('is not blocked any more when the other card is done', () => {
    show();
    expect(tile(4).textContent).toContain('Blocked by #2');
    receive(message(CARDS.map((c) => (c.id === 2 ? { ...c, status: 'done' } : c))));
    expect(tile(4).textContent).not.toContain('Blocked');
  });

  it('keeps the focus when a new board comes and when the card moves', () => {
    show();
    cardButton(5).focus();
    receive(message(structuredClone(CARDS)));
    expect(document.activeElement).toBe(cardButton(5));
    receive(message(CARDS.map((c) => (c.id === 5 ? { ...c, status: 'done', parent: 7 } : c))));
    expect(document.activeElement).toBe(cardButton(5));
    expect(cell('Faster search', 'Done').contains(document.activeElement)).toBe(true);
    receive(message(CARDS.filter((c) => c.id !== 5)));
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });
});

describe('focus on a board that gets read-only', () => {
  it('goes from the disabled control to the page', () => {
    show();
    screen.getByLabelText('Status of New checkout').focus();
    receive(message(CARDS, { readOnly: 'Because.' }));
    expect(document.activeElement).toBe(screen.getByRole('main'));
    // Reading still works, so this focus stays.
    searchField().focus();
    receive(message(CARDS));
    expect(document.activeElement).toBe(searchField());
  });
});

describe('many cards', () => {
  const many = (count: number, status: Card['status']): Card[] =>
    Array.from({ length: count }, (_, index) => card(index + 1, { status }));

  it('shows 20 of 25 done cards and Show More', async () => {
    show(message(many(25, 'done')));
    const list = cell('Without epic', 'Done');
    expect(list.children).toHaveLength(20);
    await userEvent.click(screen.getByRole('button', { name: 'Show More' }));
    expect(list.children).toHaveLength(25);
    expect(screen.queryByRole('button', { name: 'Show More' })).toBeNull();
    // The button is gone, so the first new card has the focus.
    expect(document.activeElement).toBe(cardButton(21));
  });

  it('shows 100 cards in the other columns', () => {
    show(message(many(130, 'in-review')));
    expect(cell('Without epic', 'In Review').children).toHaveLength(100);
    expect(screen.getByRole('button', { name: 'Show More' }).title).toBe('30 more cards');
  });
});

describe('description', () => {
  it('shows only the start of a long text', async () => {
    // happy-dom has no layout.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly changed: () => void) {}
        observe(): void {
          this.changed();
        }
        disconnect(): void {
          // Nothing to stop.
        }
      },
    );
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    show(message(CARDS, {}, { description: 'A long text.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show More' }));
    const less = screen.getByRole('button', { name: 'Show Less' });
    expect(less.getAttribute('aria-expanded')).toBe('true');
    height.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe('search and filters', () => {
  it('searches, says the result and sends the view after a short delay', async () => {
    show();
    const status = document.querySelector('.sr-only[role="status"]');
    expect(status?.textContent).toBe('');
    await userEvent.type(searchField(), 'search');
    expect(status?.textContent).toBe('2 cards found');
    expect(screen.getAllByRole('region')).toHaveLength(1);
    expect(tile(8)).toBeTruthy();
    await vi.waitFor(() => {
      expect(lastView()?.filter.text).toBe('search');
    });
    expect(sent.filter((value) => value.type === 'view').length).toBeLessThan(6);
  });

  it('filters by type, priority and blocked', async () => {
    show();
    const bug = screen.getByRole('button', { name: 'Bug' });
    expect(bug.getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(bug);
    expect(bug.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: /^#8/ })).toBeNull();
    await userEvent.click(bug);
    await userEvent.selectOptions(screen.getByLabelText('Priority'), 'urgent');
    expect(document.querySelectorAll('.card')).toHaveLength(1);
    await userEvent.selectOptions(screen.getByLabelText('Priority'), '');
    await userEvent.click(screen.getByRole('button', { name: 'Blocked' }));
    expect(document.querySelectorAll('.card')).toHaveLength(1);
    await vi.waitFor(() => {
      expect(lastView()).toEqual({ ...VIEW, filter: { ...VIEW.filter, blocked: true } });
    });
  });

  it('shows a text and Clear Filters without a result', async () => {
    show(message(CARDS, { view: { ...VIEW, filter: { ...VIEW.filter, text: 'xyz' } } }));
    expect(screen.queryAllByRole('region')).toHaveLength(0);
    expect(screen.getAllByText('No cards found.')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));
    expect(screen.getAllByRole('region')).toHaveLength(3);
    expect(document.activeElement).toBe(searchField());
  });

  it('shows the number of matches in a collapsed row', async () => {
    show(message(CARDS, { view: { ...VIEW, collapsed: [1, 7] } }));
    expect(row('Faster search').textContent).not.toContain('found');
    await userEvent.type(searchField(), 'slow');
    expect(within(row('Faster search')).getByText('1 card found')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'Cards of Faster search' });
    await userEvent.click(toggle);
    expect(row('Faster search').textContent).not.toContain('found');
    expect(tile(8)).toBeTruthy();
    await userEvent.click(toggle);
    await userEvent.clear(searchField());
    await userEvent.type(searchField(), 'card');
    expect(within(row('New checkout')).getByText('4 cards found')).toBeTruthy();
    // Only the epic matches, and it is in view.
    await userEvent.clear(searchField());
    await userEvent.type(searchField(), '#7');
    expect(row('Faster search').textContent).not.toContain('found');
  });

  it('uses the stored view only from the first message', async () => {
    show(message(CARDS, { view: { ...VIEW, filter: { ...VIEW.filter, text: 'guest' } } }));
    expect(document.querySelectorAll('.card')).toHaveLength(1);
    await userEvent.clear(searchField());
    receive(message(CARDS, { view: { ...VIEW, withoutEpicCollapsed: true } }));
    expect(document.querySelectorAll('.card')).toHaveLength(7);
  });

  it('sends a waiting view before the page goes away, and only once', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Blocked' }));
    expect(lastView()).toBeUndefined();
    fireEvent(window, new Event('pagehide'));
    expect(lastView()?.filter.blocked).toBe(true);
    fireEvent(window, new Event('pagehide'));
    expect(sent.filter((value) => value.type === 'view')).toHaveLength(1);
  });
});

describe('switch for agents', () => {
  it('changes the access and goes back after an error', async () => {
    show();
    const access = screen.getByRole('switch', { name: 'Available to agents' });
    expect(access.title).toContain('This is no protection');
    expect(access.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(access);
    expect(applies()).toMatchObject([{ operations: [{ op: 'access', value: false }] }]);
    expect(access.getAttribute('aria-checked')).toBe('false');
    await answer(false);
    expect(access.getAttribute('aria-checked')).toBe('true');
  });

  it('is disabled with the reason outside of an environment', async () => {
    show(message(CARDS, { access: 'outside' }));
    const access = screen.getByRole('switch');
    expect(access.getAttribute('aria-disabled')).toBe('true');
    expect(access.getAttribute('aria-checked')).toBe('false');
    expect(access.title).toBe(
      'Agents cannot use this board. They can use boards in the ".aitools" folder of a coding environment, and boards that are open as tabs. Possible reasons: this window has no coding environment, the setting "aitoolbelt.openTabs.share" is off, the window is not trusted, or the path has a symbolic link.',
    );
    await userEvent.click(access);
    expect(applies()).toEqual([]);
  });
});

describe('read-only board', () => {
  it('shows the reason and disables all changes, but not reading', async () => {
    show(message(CARDS, { readOnly: 'Because.' }));
    expect(screen.getByText('Because.')).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>('Status of New checkout').disabled).toBe(true);
    for (const name of ['New Card', 'Add a card to TODOs', 'Add a card to Done']) {
      expect(screen.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true);
    }
    await userEvent.click(screen.getByRole('switch'));
    expect(applies()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Cards of New checkout' }));
    await userEvent.type(searchField(), 'libraries');
    expect(document.querySelectorAll('.card')).toHaveLength(1);
  });
});

describe('Markdown', () => {
  const onLink = vi.fn();
  const onImage = vi.fn();
  const markdown = (text: string, images = new Map<string, string>()) =>
    render(<MarkdownText text={text} images={images} onLink={onLink} onImage={onImage} />);
  beforeEach(() => {
    onLink.mockClear();
    onImage.mockClear();
  });

  it('shows raw HTML as text', () => {
    markdown('**ok** <b onclick="x()">raw</b> <img src="a.png">');
    expect(screen.getByText('ok').tagName).toBe('STRONG');
    expect(document.querySelector('b, img')).toBeNull();
    expect(document.body.textContent).toContain('<b onclick="x()">raw</b>');
  });

  it('gives links only to onLink', async () => {
    markdown('[web](https://a.b/c) [file](../x.md) [js](javascript:alert) <https://d.e>');
    // VS Code opens every <a href> itself, without the checks of the extension.
    expect(document.querySelector('a, [href]')).toBeNull();
    for (const name of ['web', 'file', 'js', 'https://d.e']) {
      await userEvent.click(screen.getByRole('button', { name }));
    }
    expect(onLink.mock.calls).toEqual([
      ['https://a.b/c'],
      ['../x.md'],
      ['javascript:alert'],
      ['https://d.e'],
    ]);
  });

  it.each([
    ['a remote image', 'https://a.b/p.png'],
    ['an image without a scheme', '//a.b/p.png'],
    ['an SVG', 'images/a.svg'],
    ['a data address in the text', 'data:image/png;base64,AAAA'],
  ])('shows %s as a link', async (_name, src) => {
    markdown(`![pic](${src})`);
    expect(document.querySelector('img')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'pic' }));
    expect(onLink).toHaveBeenCalledWith(src);
    expect(onImage).not.toHaveBeenCalled();
  });

  it('shows a local image only with the data of the extension', () => {
    const { rerender } = markdown('![pic](a.png)');
    expect(onImage.mock.calls).toEqual([['a.png']]);
    expect(screen.getByRole('button', { name: 'pic' })).toBeTruthy();
    const props = { text: '![pic](a.png)', onLink, onImage };
    rerender(<MarkdownText {...props} images={new Map([['a.png', 'https://a.b/p.png']])} />);
    expect(document.querySelector('img')).toBeNull();
    const data = 'data:image/png;base64,AAAA';
    rerender(<MarkdownText {...props} images={new Map([['a.png', data]])} />);
    expect(screen.getByRole<HTMLImageElement>('img', { name: 'pic' }).src).toBe(data);
  });

  it('puts no button into a button', () => {
    markdown('[![pic](a.png)](https://a.b)');
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  const pictures = (addresses: string[], more: Partial<BoardMessage> = {}) =>
    message(CARDS, more, { description: addresses.map((src) => `![pic](${src})`).join(' ') });
  const asked = (): string[] =>
    sent.flatMap((value) => (value.type === 'image' ? [value.src] : []));
  const DATA = 'data:image/png;base64,AAAA';

  it('shows one file with many addresses from one answer with data', () => {
    show(pictures(['a.png', './a.png', 'a.png?1']));
    receive({ type: 'image', src: 'a.png', file: 1, data: DATA });
    receive({ type: 'image', src: './a.png', file: 1 });
    receive({ type: 'image', src: 'a.png?1', file: 1 });
    const shown = [...document.querySelectorAll('img')].map((image) => image.src);
    expect(shown).toEqual([DATA, DATA, DATA]);
  });

  it('asks for at most 200 addresses, and shows the others as links', () => {
    const addresses = Array.from({ length: 210 }, (_, i) => `a.png?${i}`);
    show(pictures(addresses));
    expect(asked()).toEqual(addresses.slice(0, 200));
    // One "act" for all answers: to draw the board 200 times takes too long on slow computers.
    act(() => {
      addresses.slice(0, 200).forEach((src, i) => {
        receive({ type: 'image', src, file: 1, ...(i === 0 ? { data: DATA } : {}) });
      });
    });
    expect(document.querySelectorAll('img')).toHaveLength(200);
    receive(pictures(addresses));
    expect(asked()).toHaveLength(200);
    expect(screen.getAllByRole('button', { name: 'pic' })).toHaveLength(10);
  });

  it('asks again for a missing image after a new board, once per message', () => {
    show(pictures(['a.png', 'b.png']));
    receive(pictures(['a.png', 'b.png']));
    // No answer came yet.
    expect(asked()).toEqual(['a.png', 'b.png']);
    receive({ type: 'image', src: 'a.png', file: 1, data: DATA });
    receive({ type: 'image', src: 'b.png' });
    expect(asked()).toHaveLength(2);
    receive(pictures(['a.png', 'b.png']));
    expect(asked()).toEqual(['a.png', 'b.png', 'b.png']);
    receive({ type: 'image', src: 'b.png' });
    expect(asked()).toHaveLength(3);
    receive(pictures(['a.png', 'b.png']));
    receive({ type: 'image', src: 'b.png', file: 2, data: DATA });
    receive(pictures(['a.png', 'b.png']));
    expect(asked()).toHaveLength(4);
    expect(document.querySelectorAll('img')).toHaveLength(2);
  });

  it('makes room for new addresses when missing ones leave the board', () => {
    const old = Array.from({ length: 200 }, (_, i) => `old${i}.png`);
    show(pictures(old));
    old.forEach((src) => {
      receive({ type: 'image', src });
    });
    receive(pictures(['new.png']));
    expect(asked().slice(200)).toEqual(['new.png']);
  });

  it('asks the extension once for an image in the description', () => {
    const text = '![one](a.png) ![two](a.png) [docs](docs.md)';
    show(message(CARDS, {}, { description: text }));
    receive(message(CARDS, {}, { description: text + ' more' }));
    expect(sent.filter((value) => value.type === 'image')).toEqual([
      { type: 'image', src: 'a.png' },
    ]);
    receive({ type: 'image', src: 'a.png', file: 1, data: 'data:image/png;base64,AAAA' });
    expect(document.querySelectorAll('img')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'docs' }));
    expect(sent.at(-1)).toEqual({ type: 'openLink', href: 'docs.md' });
  });
});

describe('requests', () => {
  const operation = { op: 'move', id: 1, status: 'done' } as const;

  it('gives each answer to its request', async () => {
    const posted: BoardFromWebview[] = [];
    const requests = createRequests((value) => posted.push(value));
    const first = requests.apply([operation]);
    const file = requests.attachFile();
    const [apply, attach] = posted as { request: number }[];
    requests.receive({ type: 'attached', request: attach?.request ?? 0, markdown: '[a](a)' });
    requests.receive({ type: 'applied', request: apply?.request ?? 0, ok: true, added: [3] });
    expect(await file).toBe('[a](a)');
    expect(await first).toMatchObject({ ok: true, added: [3] });
  });

  it('ends after 30 seconds without an answer', async () => {
    vi.useFakeTimers();
    const requests = createRequests(() => undefined);
    const applied = requests.apply([operation]);
    const pasted = expect(requests.pasteImage('AAAA')).rejects.toThrow('No answer came.');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await applied).toMatchObject({
      ok: false,
      error: 'No answer came. Look at the board before you try again: the change may be saved.',
    });
    await pasted;
  });

  it('does not send what the extension refuses without an answer', async () => {
    const posted: BoardFromWebview[] = [];
    const requests = createRequests((value) => posted.push(value));
    const title = 'a'.repeat(201);
    expect(await requests.apply([{ op: 'edit', id: 1, title }])).toMatchObject({ ok: false });
    await expect(requests.pasteImage('no base64')).rejects.toThrow('Only images up to 5 MB');
    expect(posted).toEqual([]);
  });
});
