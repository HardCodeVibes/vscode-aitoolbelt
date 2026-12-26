// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { cleanup as cleanupAnnounce } from '@atlaskit/pragmatic-drag-and-drop-live-region';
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

import { isBoardMessage } from '../../src/boards/protocol';
import type { BoardFromWebview, BoardToWebview, BoardViewState } from '../../src/boards/protocol';
import type { Board, Card } from '../../src/boards/types';
import { App } from '../../src/webview/board/App';
import { dropTarget } from '../../src/webview/board/dragAndDrop';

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
  cleanupAnnounce();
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

const operations = () => applies().flatMap((value) => value.operations);
const menuButton = (id: number): HTMLElement => screen.getByRole('button', { name: `Move #${id}` });
const item = (name: string): HTMLElement =>
  within(screen.getByRole('menu')).getByRole(/^menuitem/.test(name) ? name : 'menuitem', {
    name,
  });
const radio = (name: string): HTMLElement =>
  within(screen.getByRole('menu')).getByRole('menuitemradio', { name });
const ids = (rowName: string, status: string): number[] =>
  [...cell(rowName, status).querySelectorAll<HTMLElement>('[data-card]')].map((element) =>
    Number(element.dataset['card']),
  );
const announced = async (text: string): Promise<void> => {
  await waitFor(
    () => {
      expect(screen.getAllByRole('status').map((element) => element.textContent)).toContain(text);
    },
    { timeout: 3000 },
  );
};

describe('dropTarget', () => {
  const target = { epic: 1, status: 'todo' } as const;

  it.each([
    ['the top edge', { id: 4, edge: 'top' as const }, { ...target, before: 4 }],
    ['the bottom edge', { id: 4, edge: 'bottom' as const }, { ...target, after: 4 }],
    ['an empty cell', undefined, target],
  ])('gives the place for %s', (_name, over, expected) => {
    expect(dropTarget({ cell: target, ...(over ? { card: over } : {}) })).toEqual(expected);
  });
});

describe('focus after a move that fails late', () => {
  it('does not move when a much later board comes', async () => {
    show();
    await userEvent.click(menuButton(5));
    await userEvent.click(radio('In Review'));
    // The board has the move already, but the answer is still a failure.
    receive(message(CARDS.map((c) => (c.id === 5 ? { ...c, status: 'in-review' } : c))));
    await answer(false);
    const search = screen.getByLabelText('Search cards');
    search.focus();
    receive(message(structuredClone(CARDS)));
    expect(document.activeElement).toBe(search);
  });
});

describe('menu of a card', () => {
  it('has the statuses, the epics and Move Up and Move Down', async () => {
    show();
    await userEvent.click(menuButton(5));
    const menu = within(screen.getByRole('menu'));
    expect(menu.getAllByRole('menuitemradio').map((element) => element.textContent)).toEqual([
      'TODOs',
      'In Progress',
      'In Review',
      'Done',
      'New checkout',
      'Faster search',
      'Without epic',
    ]);
    expect(menu.getAllByRole('menuitem').map((element) => element.textContent)).toEqual([
      'Move Up',
      'Move Down',
    ]);
    expect(radio('TODOs').getAttribute('aria-checked')).toBe('true');
    expect(radio('New checkout').getAttribute('aria-checked')).toBe('true');
    expect(radio('Done').getAttribute('aria-checked')).toBe('false');
  });

  it('does not open the card', async () => {
    show();
    await userEvent.click(menuButton(5));
    await userEvent.click(radio('TODOs'));
    expect(sent).toEqual([{ type: 'ready' }]);
  });

  it('works with the keyboard and gives the focus back', async () => {
    show();
    menuButton(5).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(radio('TODOs'));
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(radio('In Progress'));
    await userEvent.keyboard('{End}');
    expect(document.activeElement).toBe(item('Move Down'));
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(radio('TODOs'));
    await userEvent.keyboard('{ArrowUp}{Home}');
    expect(document.activeElement).toBe(radio('TODOs'));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(menuButton(5));
    expect(applies()).toEqual([]);
  });

  it('closes on a click outside', async () => {
    show();
    await userEvent.click(menuButton(5));
    await userEvent.click(screen.getByRole('heading', { level: 1 }));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes when the board scrolls its button away, not for other scroll events', async () => {
    show();
    await userEvent.click(menuButton(5));
    const board = document.querySelector('.board') as Element;
    // A scroll that came before the menu was there: the button has not moved.
    fireEvent.scroll(board);
    expect(screen.queryByRole('menu')).not.toBeNull();
    menuButton(5).getBoundingClientRect = () => new DOMRect(0, -40, 22, 22);
    fireEvent.scroll(board);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(menuButton(5));
  });

  it('closes with a second click on its button', async () => {
    show();
    await userEvent.click(menuButton(5));
    await userEvent.click(menuButton(5));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it.each([
    ['In Review', { status: 'in-review' }],
    ['Faster search', { parent: 7 }],
    ['Without epic', { parent: null }],
  ])('sends the move to %s', async (name, change) => {
    show();
    await userEvent.click(menuButton(5));
    await userEvent.click(radio(name));
    expect(operations()).toEqual([{ op: 'move', id: 5, ...change }]);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('sends nothing for the place that the card has', async () => {
    show();
    await userEvent.click(menuButton(5));
    await userEvent.click(radio('TODOs'));
    expect(applies()).toEqual([]);
    expect(document.activeElement).toBe(menuButton(5));
  });

  it('moves up and down relative to the visible cards', async () => {
    show();
    await userEvent.click(menuButton(5));
    await userEvent.click(item('Move Up'));
    expect(operations().at(-1)).toEqual({ op: 'move', id: 5, before: 4 });
    await answer(false);
    await userEvent.click(menuButton(5));
    await userEvent.click(item('Move Down'));
    expect(operations().at(-1)).toEqual({ op: 'move', id: 5, after: 6 });
  });

  it('disables Move Up and Move Down at the ends', async () => {
    show();
    const disabled = (name: string) => (item(name) as HTMLButtonElement).disabled;
    await userEvent.click(menuButton(4));
    expect([disabled('Move Up'), disabled('Move Down')]).toEqual([true, false]);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(menuButton(6));
    expect([disabled('Move Up'), disabled('Move Down')]).toEqual([false, true]);
  });
});

describe('after a move', () => {
  const toReview = async (): Promise<void> => {
    await userEvent.click(menuButton(5));
    await userEvent.click(radio('In Review'));
  };

  it('shows the result at once, keeps the focus and tells the screen reader', async () => {
    show();
    await userEvent.click(menuButton(5));
    await userEvent.click(radio('Faster search'));
    expect(ids('Faster search', 'TODOs')).toEqual([5]);
    expect(document.activeElement).toBe(cardButton(5));
    await announced('#5 moved to TODOs, Faster search.');
    const moved = CARDS.map((c) => (c.id === 5 ? { ...c, parent: 7 } : c));
    receive(message(moved));
    await answer(true);
    expect(ids('Faster search', 'TODOs')).toEqual([5]);
    expect(document.activeElement).toBe(cardButton(5));
  });

  it('says the new column', async () => {
    show();
    await toReview();
    await announced('#5 moved to In Review, New checkout.');
  });

  it('goes back and shows the error when the move fails', async () => {
    show();
    await toReview();
    expect(ids('New checkout', 'In Review')).toEqual([5]);
    await answer(false, 'The file has just changed on disk.');
    expect(ids('New checkout', 'In Review')).toEqual([]);
    expect(ids('New checkout', 'TODOs')).toEqual([4, 5, 6]);
    expect(screen.getByRole('alert').textContent).toContain('just changed');
    expect(document.activeElement).toBe(cardButton(5));
  });

  it('keeps two moves that run at the same time, each one once', async () => {
    show();
    await toReview();
    await userEvent.click(menuButton(4));
    await userEvent.click(radio('In Review'));
    expect(applies()).toHaveLength(2);
    expect(ids('New checkout', 'In Review')).toEqual([4, 5]);
    // The board with the first move comes while the second one still runs.
    receive(message(CARDS.map((c) => (c.id === 5 ? { ...c, status: 'in-review' } : c))));
    expect(ids('New checkout', 'In Review')).toEqual([4, 5]);
  });

  it('gives the focus to Show More when the card is behind it', async () => {
    const done = Array.from({ length: 21 }, (_, index) => card(100 + index, { status: 'done' }));
    show(message(done));
    await userEvent.click(menuButton(119));
    await userEvent.click(item('Move Down'));
    expect(screen.queryByRole('button', { name: /^#119, / })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show More' }));
    await announced('#119 moved to Done, Without epic.');
  });

  it('gives the focus to the row when the card is in a collapsed one', async () => {
    show(message(CARDS, { view: { ...VIEW, collapsed: [7] } }));
    await userEvent.click(menuButton(5));
    await userEvent.click(radio('Faster search'));
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Cards of Faster search' }),
    );
    await announced('#5 moved to TODOs, Faster search.');
  });
});

describe('a move that fails while another one runs', () => {
  const answerTo = async (index: number, ok: boolean): Promise<void> => {
    const request = applies()[index]?.request ?? -1;
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: ok
            ? { type: 'applied', request, ok, added: [] }
            : { type: 'applied', request, ok, error: 'The file has just changed on disk.' },
        }),
      );
      await Promise.resolve();
    });
  };
  const moveBoth = async (): Promise<void> => {
    for (const id of [4, 5]) {
      await userEvent.click(menuButton(id));
      await userEvent.click(radio('In Review'));
    }
  };

  it('keeps the error when the other one works', async () => {
    show();
    await moveBoth();
    await answerTo(0, false);
    await answerTo(1, true);
    expect(screen.getByRole('alert').textContent).toContain('just changed');
  });

  it('tells the screen reader about the failure', async () => {
    show();
    await moveBoth();
    await answerTo(0, false);
    await announced('#4 was not moved. The file has just changed on disk.');
  });
});

describe('a board that comes while the menu is open', () => {
  it.each([
    ['an entry', () => Promise.resolve()],
    ['the button', async () => userEvent.keyboard('{Escape}')],
  ])('gives the focus of %s to the card that moved', async (_name, act_) => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    show();
    await userEvent.click(menuButton(5));
    await act_();
    receive(message(CARDS.map((c) => (c.id === 5 ? { ...c, status: 'done' } : c))));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(cardButton(5));
  });
});

describe('menu of an epic with a search', () => {
  it('takes the neighbors from the visible rows', async () => {
    const cards = [
      card(1, { type: 'epic', title: 'alpha' }),
      card(2, { type: 'epic', title: 'hidden' }),
      card(3, { type: 'epic', title: 'alpha too' }),
    ];
    show(message(cards, { view: { ...VIEW, filter: { ...VIEW.filter, text: 'alpha' } } }));
    await userEvent.click(menuButton(3));
    await userEvent.click(item('Move Up'));
    expect(operations()).toEqual([{ op: 'move', id: 3, before: 1 }]);
    await userEvent.click(menuButton(3));
    expect((item('Move Up') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('menu of an epic', () => {
  it('moves the row up and down', async () => {
    show();
    await userEvent.click(menuButton(7));
    const menu = within(screen.getByRole('menu'));
    expect(menu.queryAllByRole('menuitemradio')).toEqual([]);
    expect((item('Move Down') as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(item('Move Up'));
    expect(operations()).toEqual([{ op: 'move', id: 7, before: 1 }]);
    expect(
      screen.getAllByRole('region').map((element) => element.getAttribute('aria-label')),
    ).toEqual(['Faster search', 'New checkout', 'Without epic']);
    expect(document.activeElement).toBe(menuButton(7));
    // The real board with the move comes before the answer.
    receive(message([CARDS[6] as Card, ...CARDS.filter((c) => c.id !== 7)]));
    await answer(true);
    await userEvent.click(menuButton(1));
    expect((item('Move Up') as HTMLButtonElement).disabled).toBe(false);
  });

  it('moves down after the next epic of the file', async () => {
    show();
    await userEvent.click(menuButton(1));
    expect((item('Move Up') as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(item('Move Down'));
    expect(operations()).toEqual([{ op: 'move', id: 1, after: 7 }]);
  });
});

describe('read only board', () => {
  it('has no menu and no dragging', () => {
    show(message(CARDS, { readOnly: 'This workspace is not trusted.' }));
    expect(screen.queryByRole('button', { name: /^Move #/ })).toBeNull();
    expect(document.querySelectorAll('[draggable="true"]')).toHaveLength(0);
  });

  it('can be dragged and moved when it is not read only', () => {
    show();
    expect(document.querySelectorAll('[draggable="true"]')).toHaveLength(7);
    expect(tile(5).getAttribute('draggable')).toBe('true');
  });
});

/** A drag with the events of the browser. The elements get places below each other. */
describe('drag and drop', () => {
  const HEIGHT = 50;
  const layout = (): void => {
    for (const list of document.querySelectorAll('.cell ul')) {
      [...list.children].forEach((element, index) => {
        element.getBoundingClientRect = () => new DOMRect(0, index * HEIGHT, 100, HEIGHT - 8);
      });
    }
  };
  const fire = async (element: Element, type: string, y: number): Promise<void> => {
    const event = new DragEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: y });
    Object.defineProperties(event, {
      clientX: { value: 10 },
      clientY: { value: y },
      dataTransfer: { value: transfer },
    });
    await act(async () => {
      element.dispatchEvent(event);
      // Pragmatic waits for the next frame.
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  };
  let transfer: DataTransfer;
  const start = async (id: number): Promise<Element> => {
    transfer = new DataTransfer();
    const source = tile(id);
    layout();
    document.elementFromPoint = () => source;
    await fire(source, 'dragstart', 1);
    return source;
  };
  const drop = async (source: Element, over: Element, y: number): Promise<void> => {
    layout();
    await fire(over, 'dragenter', y);
    await fire(over, 'dragover', y);
    await fire(over, 'drop', y);
    await fire(source, 'dragend', y);
  };
  const done = (count: number): Card[] => [
    ...Array.from({ length: count }, (_, index) => card(100 + index, { status: 'done' })),
    card(5),
  ];

  it('sends the move of a drop before a card', async () => {
    show();
    await drop(await start(6), cell('New checkout', 'TODOs'), 5);
    expect(operations()).toEqual([{ op: 'move', id: 6, before: 4 }]);
    expect(ids('New checkout', 'TODOs')).toEqual([6, 4, 5]);
    expect(document.querySelectorAll('[data-over], [data-drop], [data-dragging]')).toHaveLength(0);
  });

  it('sends nothing for a drop on the own place', async () => {
    show();
    await drop(await start(5), cell('New checkout', 'TODOs'), HEIGHT + 30);
    expect(applies()).toEqual([]);
  });

  it('puts a card below the last visible one of Done after it', async () => {
    show(message(done(25)));
    await drop(await start(5), cell('Without epic', 'Done'), 5000);
    expect(operations()).toEqual([{ op: 'move', id: 5, status: 'done', after: 119 }]);
  });

  it('uses the newest board and ignores a card that is gone', async () => {
    const errors = vi.spyOn(console, 'error');
    show();
    let source = await start(6);
    receive(message(CARDS.filter((c) => c.id !== 6)));
    await drop(source, cell('New checkout', 'In Review'), 5);
    expect(applies()).toEqual([]);
    source = await start(5);
    receive(message(CARDS.filter((c) => c.id !== 4 && c.id !== 6)));
    await drop(source, cell('New checkout', 'In Review'), 5);
    expect(operations()).toEqual([{ op: 'move', id: 5, status: 'in-review' }]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('ignores a drag of text from outside', async () => {
    show();
    transfer = new DataTransfer();
    transfer.setData('text/plain', 'Hello');
    layout();
    await fire(cell('New checkout', 'Done'), 'dragenter', 5);
    await fire(cell('New checkout', 'Done'), 'drop', 5);
    expect(applies()).toEqual([]);
    expect(document.querySelectorAll('[data-over]')).toHaveLength(0);
  });
});
