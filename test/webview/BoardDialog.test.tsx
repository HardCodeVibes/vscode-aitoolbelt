// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import type { Board, BoardComment, BoardOperation, Card } from '../../src/boards/types';
import { App } from '../../src/webview/board/App';

type BoardMessage = Extract<BoardToWebview, { type: 'board' }>;

const VIEW: BoardViewState = {
  filter: { text: '', types: [], priorities: [], blocked: false },
  collapsed: [],
  withoutEpicCollapsed: false,
};
const AT = '2026-12-26T10:00:00Z';
const sam = { kind: 'user', name: 'Sam' } as const;
const claude = { kind: 'agent', name: 'Claude Code' } as const;

const card = (id: number, more: Partial<Card> = {}): Card => ({
  id,
  type: 'task',
  title: `Card ${id}`,
  status: 'todo',
  priority: 'medium',
  createdAt: AT,
  createdBy: sam,
  ...more,
});
const comment = (id: number, more: Partial<BoardComment> = {}): BoardComment => ({
  id,
  text: `Text ${id}`,
  createdAt: AT,
  createdBy: sam,
  replies: [],
  ...more,
});

const CARDS: Card[] = [
  card(1, { type: 'epic', title: 'New checkout' }),
  card(2, {
    type: 'story',
    title: 'Pay as a guest',
    parent: 1,
    storyPoints: 5,
    description: 'Old **text**',
    checklist: [
      { text: 'Button', done: true },
      { text: 'Mail', done: false },
    ],
    comments: [comment(1, { replies: [comment(2, { createdBy: claude })] })],
  }),
  card(3, { parent: 2 }),
  card(4, { parent: 1, blockedBy: [9] }),
  card(9, { title: 'Update the libraries' }),
];
const withCard = (id: number, more: Partial<Card>): Card[] =>
  CARDS.map((c) => (c.id === id ? { ...c, ...more } : c));

const message = (
  cards: Card[] = CARDS,
  more: Partial<BoardMessage> = {},
  board: Partial<Board> = {},
): BoardMessage => ({
  type: 'board',
  uri: 'file:///shop.ai-board',
  board: { version: 1, title: 'Web shop', agentAccess: true, nextId: 5000, cards, ...board },
  revisions: Object.fromEntries(cards.map(({ id }) => [id, `r${id}`])),
  boardRevision: 'abc123',
  access: 'on',
  canSend: true,
  view: VIEW,
  ...more,
});

let sent: BoardFromWebview[] = [];
/** What the page keeps for the time when its tab is hidden. */
let stored: unknown;
/** The page that is open. A page that is gone cannot write any more, but its timers still run here. */
let page = 0;

beforeEach(() => {
  sent = [];
  stored = undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const user = userEvent.setup();

function receive(data: BoardToWebview): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
}

function show(data: BoardToWebview = message()) {
  const own = ++page;
  const view = render(
    <App
      api={{
        postMessage: (value) => {
          // The extension refuses everything else without an answer.
          expect(isBoardMessage(value)).toBe(true);
          sent.push(value);
        },
        getState: () => stored,
        setState: (value) => {
          if (own === page) {
            stored = structuredClone(value);
          }
        },
      }}
    />,
  );
  receive(data);
  return view;
}

const applies = () => sent.filter((value) => value.type === 'apply');
const operations = (): BoardOperation[] => applies().flatMap((value) => value.operations);

type Answer =
  | { ok: true; added?: number[] }
  | { ok: false; error?: string; stale?: number | 'board'; mayBeSaved?: true };
async function answer(value: Answer = { ok: true }): Promise<void> {
  const request = applies().at(-1)?.request ?? -1;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'applied', request, added: [], error: 'It failed.', ...value },
      }),
    );
    await Promise.resolve();
  });
}

const dialog = (): HTMLElement => screen.getByRole('dialog');
const inside = () => within(dialog());
const button = (name: string | RegExp): HTMLButtonElement =>
  inside().getByRole<HTMLButtonElement>('button', { name });
const click = (name: string | RegExp): Promise<void> => user.click(button(name));
const field = (name: string): HTMLInputElement =>
  inside().getByLabelText<HTMLInputElement>(name, { selector: 'input, textarea, select' });
const typesOf = (): HTMLOptionElement[] =>
  within(field('Type')).getAllByRole<HTMLOptionElement>('option');
const cardButton = (id: number): HTMLElement =>
  screen.getByRole('button', { name: new RegExp(`^#${id}, `) });
const open = (id: number): Promise<void> => user.click(cardButton(id));

async function typeDescription(text: string): Promise<void> {
  await click('Edit Description');
  await user.clear(field('Description'));
  await user.type(field('Description'), text);
}

describe('new card', () => {
  it('is sent only with Create, as one operation', async () => {
    show();
    await user.click(screen.getByRole('button', { name: 'Add a card to In Review' }));
    expect(document.activeElement).toBe(field('Title'));
    expect(button('Create').disabled).toBe(true);
    expect(dialog().textContent).toContain('A title is needed.');
    await user.type(field('Title'), 'Show the price');
    expect(applies()).toEqual([]);
    await click('Create');
    expect(operations()).toMatchObject([
      { op: 'add', status: 'in-review', type: 'task', title: 'Show the price' },
    ]);
    receive(message([...CARDS, card(10, { title: 'Show the price', status: 'in-review' })]));
    await answer({ ok: true, added: [10] });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(cardButton(10));
  });

  it('as a child of a story can be a bug or a task', async () => {
    show();
    await open(2);
    await click('Add Child');
    expect(
      typesOf()
        .filter((item) => !item.disabled)
        .map((item) => item.value),
    ).toEqual(['bug', 'task']);
    expect(typesOf()[0]?.textContent).toBe('Epic (does not fit to the parent)');
    expect(field('Parent').value).toBe('2');
    await user.type(field('Title'), 'Child');
    await click('Create');
    expect(operations()).toMatchObject([{ op: 'add', type: 'task', parent: 2 }]);
  });

  it('goes on in the dialog of the card with what the user typed after the click', async () => {
    show();
    await user.click(screen.getByRole('button', { name: 'New Card' }));
    await user.type(field('Title'), 'One');
    await click('Create');
    await user.type(field('Title'), ' two');
    receive(message([...CARDS, card(10, { title: 'One' })]));
    await answer({ ok: true, added: [10] });
    expect(dialog().getAttribute('aria-label')).toBe('Task #10, One');
    expect(field('Title').value).toBe('One two');
    await click('Save');
    expect(operations().at(-1)).toEqual({ op: 'edit', id: 10, rev: 'r10', title: 'One two' });
  });

  it('stays with its text after an error', async () => {
    show();
    await user.click(screen.getByRole('button', { name: 'New Card' }));
    await user.type(field('Title'), 'One');
    await click('Create');
    await answer({ ok: false, error: 'The file has just changed.' });
    expect(inside().getByRole('alert').textContent).toContain('The file has just changed.');
    expect(field('Title').value).toBe('One');
  });
});

describe('a card that an agent changes while the user types', () => {
  const theirs = withCard(2, {
    description: 'Theirs',
    status: 'done',
    updatedAt: new Date(Date.now() - 120_000).toISOString(),
    updatedBy: claude,
  });
  const changed = () => message(theirs, { revisions: { 2: 'new' } });

  it('keeps the typed text and shows the other new values at once', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    receive(changed());
    expect(field('Description').value).toBe('Mine');
    expect(field('Status').value).toBe('done');
  });

  async function conflict(): Promise<void> {
    show();
    await open(2);
    await typeDescription('Mine');
    receive(changed());
    await click('Save');
    // Of the card that the user saw.
    expect(operations()).toEqual([{ op: 'edit', id: 2, rev: 'r2', description: 'Mine' }]);
    await answer({ ok: false, stale: 2 });
    const alert = inside().getByRole('alert');
    expect(alert.textContent).toContain('This card was changed meanwhile.');
    expect(alert.textContent).toContain('Last change: Claude Code, 2 minutes ago.');
    expect(within(alert).getByLabelText<HTMLTextAreaElement>('Description').value).toBe('Theirs');
  }

  it('Keep Mine sends only the own fields with the new revision', async () => {
    await conflict();
    await click('Keep Mine');
    expect(applies()).toHaveLength(2);
    expect(operations().at(-1)).toEqual({ op: 'edit', id: 2, rev: 'new', description: 'Mine' });
    const cards = theirs.map((c) => (c.id === 2 ? { ...c, description: 'Mine' } : c));
    receive(message(cards, { revisions: { 2: 'last' } }));
    await answer();
    expect(inside().queryByRole('alert')).toBeNull();
    expect(inside().queryByRole('button', { name: 'Save' })).toBeNull();
    expect(dialog().textContent).toContain('Mine');
  });

  it('Use Theirs shows the new text and keeps the own one to copy', async () => {
    await conflict();
    await click('Use Theirs');
    expect(applies()).toHaveLength(1);
    expect(inside().getByText('Theirs')).toBeTruthy();
    expect(inside().getByDisplayValue('Mine')).toBeTruthy();
    await click('Close Message');
    expect(inside().queryByDisplayValue('Mine')).toBeNull();
  });

  it('says nothing about a person when nobody edited the card', async () => {
    show();
    await open(4);
    await click('Edit Title');
    await user.type(field('Title'), '!');
    // The blocker #9 is deleted.
    const cards = withCard(4, { blockedBy: [] }).filter((c) => c.id !== 9);
    receive(message(cards, { revisions: { 4: 'new' } }));
    await click('Save');
    await answer({ ok: false, stale: 4 });
    const text = inside().getByRole('alert').textContent;
    expect(text).toContain('This card was changed meanwhile.');
    expect(text).not.toContain('Last change');
  });

  it('is no conflict when the user checked an item', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    await user.click(field('Mail'));
    expect(operations()).toEqual([{ op: 'check', id: 2, rev: 'r2', item: 2, done: true }]);
    const checklist = [
      { text: 'Button', done: true },
      { text: 'Mail', done: true },
    ];
    receive(message(withCard(2, { checklist }), { revisions: { 2: 'checked' } }));
    await answer();
    await click('Save');
    expect(operations().at(-1)).toMatchObject({ rev: 'checked', description: 'Mine' });
  });

  it('checks two items one after the other, each with the newest revision', async () => {
    show();
    await open(2);
    await user.click(field('Button'));
    await user.click(field('Mail'));
    expect(operations()).toHaveLength(1);
    const checklist = [
      { text: 'Button', done: false },
      { text: 'Mail', done: false },
    ];
    receive(message(withCard(2, { checklist }), { revisions: { 2: 'checked' } }));
    await answer();
    await waitFor(() => {
      expect(operations().at(-1)).toEqual({
        op: 'check',
        id: 2,
        rev: 'checked',
        item: 2,
        done: true,
      });
    });
  });
});

describe('a text that must not get lost', () => {
  it('stays when the card is deleted', async () => {
    show();
    await open(4);
    await typeDescription('Mine');
    await user.type(field('New comment'), 'My comment');
    receive(message(CARDS.filter((c) => c.id !== 4)));
    expect(dialog().textContent).toContain('This card was deleted.');
    expect(inside().getByDisplayValue('Mine')).toBeTruthy();
    expect(inside().getByDisplayValue('My comment')).toBeTruthy();
    // An undo brings the card back.
    receive(message());
    expect(field('Description').value).toBe('Mine');
    expect(field('New comment').value).toBe('My comment');
  });

  it('stays while the file is broken', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    receive({ type: 'error', reason: 'broken', detail: 'Broken.' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('main').textContent).toContain('Your open card comes back');
    receive(message());
    expect(field('Description').value).toBe('Mine');
  });

  it('stays on a board that gets read-only', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    await user.type(field('New comment'), 'My comment');
    receive(message(CARDS, { readOnly: 'Because.' }));
    expect(field('Description').value).toBe('Mine');
    expect(field('Description').readOnly).toBe(true);
    expect(field('New comment').value).toBe('My comment');
    expect(field('Status').disabled).toBe(true);
    expect(button('Save').disabled).toBe(true);
    expect(button('Save').title).toBe('Because.');
    expect(button('Comment').disabled).toBe(true);
    fireEvent.keyDown(field('Description'), { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(field('New comment'), { key: 'Enter', ctrlKey: true });
    expect(applies()).toEqual([]);
  });

  it('asks on Escape only with typed text, and gives the focus back to the card', async () => {
    show();
    await open(2);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(cardButton(2));

    await open(2);
    await typeDescription('Mine');
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(button('Keep Editing'));
    await user.keyboard('{Escape}');
    expect(inside().queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(field('Description'));
    await user.keyboard('{Escape}');
    await click('Throw Away');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(cardButton(2));
  });

  it('is asked for on a click outside and before another card opens', async () => {
    show();
    await open(2);
    await user.type(field('New comment'), 'My comment');
    fireEvent.mouseDown(dialog());
    fireEvent.click(dialog());
    expect(button('Throw Away')).toBeTruthy();
    await click('Keep Editing');
    // A selection that ends outside is no click on the backdrop.
    fireEvent.mouseDown(field('New comment'));
    fireEvent.click(dialog());
    expect(inside().queryByRole('alertdialog')).toBeNull();
    await click(/Card 3/);
    expect(field('New comment').value).toBe('My comment');
    await click('Throw Away');
    expect(dialog().getAttribute('aria-label')).toBe('Task #3, Card 3');
  });

  it('is asked for on Cancel', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    await click('Cancel');
    await click('Keep Editing');
    expect(field('Description').value).toBe('Mine');
    await click('Cancel');
    await click('Throw Away');
    expect(inside().getByText('text').tagName).toBe('STRONG');
    expect(applies()).toEqual([]);
  });

  it('keeps what the user typed while the save runs', async () => {
    show();
    await open(2);
    await typeDescription('One');
    await click('Save');
    await user.type(field('Description'), ' two');
    receive(message(withCard(2, { description: 'One' }), { revisions: { 2: 'saved' } }));
    await answer();
    expect(field('Description').value).toBe('One two');
    await click('Save');
    expect(operations().at(-1)).toMatchObject({ rev: 'saved', description: 'One two' });
  });
});

describe('a hidden tab', () => {
  async function typeAndHide(): Promise<void> {
    const { unmount } = show();
    await open(2);
    await typeDescription('Mine');
    await user.type(field('New comment'), 'My comment');
    fireEvent(window, new Event('pagehide'));
    unmount();
  }

  it('brings the dialog and its texts back', async () => {
    await typeAndHide();
    show();
    expect(field('Description').value).toBe('Mine');
    expect(field('New comment').value).toBe('My comment');
    await click('Save');
    expect(operations()).toEqual([{ op: 'edit', id: 2, rev: 'r2', description: 'Mine' }]);
  });

  it('brings nothing to another board', async () => {
    await typeAndHide();
    show(message(CARDS, { uri: 'file:///other.ai-board' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('forgets the draft after a save and after the dialog is closed', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    await waitFor(() => {
      expect(stored).toMatchObject({ draft: { changed: { description: 'Mine' } } });
    });
    await click('Save');
    receive(message(withCard(2, { description: 'Mine' })));
    await answer();
    await waitFor(() => {
      expect(stored).toHaveProperty('draft.changed', {});
    });
    await user.keyboard('{Escape}');
    expect(stored).toBeUndefined();
  });

  it('says it when the text is too large to be kept', async () => {
    show();
    await open(2);
    await click('Edit Description');
    fireEvent.change(field('Description'), { target: { value: 'a'.repeat(1_000_001) } });
    fireEvent(window, new Event('pagehide'));
    expect(dialog().textContent).toContain('Your texts are very long.');
    expect(JSON.stringify(stored ?? '').length).toBeLessThan(1000);
  });

  it('says that the text can be older when only a smaller one was kept', async () => {
    const OLD = 'This text can be older than your last one: the last one was too long to be kept.';
    const { unmount } = show();
    await open(2);
    await click('Edit Description');
    fireEvent.change(field('Description'), { target: { value: 'Small' } });
    fireEvent(window, new Event('pagehide'));
    fireEvent.change(field('Description'), { target: { value: 'a'.repeat(1_000_001) } });
    fireEvent(window, new Event('pagehide'));
    unmount();
    const second = show();
    expect(field('Description').value).toBe('Small');
    expect(dialog().textContent).toContain(OLD);
    fireEvent.change(field('Description'), { target: { value: 'Small again' } });
    fireEvent(window, new Event('pagehide'));
    second.unmount();
    show();
    expect(field('Description').value).toBe('Small again');
    expect(dialog().textContent).not.toContain(OLD);
  });
});

describe('fields', () => {
  it('disables the types that do not fit to the children', async () => {
    show();
    await open(2);
    expect(typesOf().map((item) => [item.textContent, item.disabled])).toEqual([
      ['Epic (does not fit to the parent)', true],
      ['Story', false],
      ['Bug (does not fit to the children)', true],
      ['Task (does not fit to the children)', true],
    ]);
  });

  it('shows story points only for a story', async () => {
    show();
    await open(4);
    expect(inside().queryByLabelText('Story points')).toBeNull();
    receive(message(withCard(4, { type: 'story' })));
    expect(field('Story points').value).toBe('');
  });

  it('are all sent with Create for a new card, and nothing before', async () => {
    show();
    await user.click(screen.getByRole('button', { name: 'New Card' }));
    await user.type(field('Title'), 'Story');
    await user.selectOptions(field('Type'), 'story');
    await user.selectOptions(field('Status'), 'done');
    await user.selectOptions(field('Priority'), 'high');
    await user.selectOptions(field('Parent'), '1');
    await user.type(field('Story points'), 'x');
    expect(dialog().textContent).toContain('Story points are a number from 0 to 1000.');
    expect(button('Create').disabled).toBe(true);
    await user.clear(field('Story points'));
    await user.type(field('Story points'), '3');
    expect(applies()).toEqual([]);
    fireEvent.keyDown(field('Parent'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => {
      expect(operations()).toEqual([
        {
          op: 'add',
          title: 'Story',
          type: 'story',
          status: 'done',
          priority: 'high',
          parent: 1,
          storyPoints: 3,
        },
      ]);
    });
  });

  it('shows a counter near the limit and does not cut a text that is too long', async () => {
    show();
    await open(2);
    await click('Edit Title');
    fireEvent.change(field('Title'), { target: { value: 'a'.repeat(190) } });
    expect(dialog().textContent).toContain('190 of 200 characters');
    fireEvent.change(field('Title'), { target: { value: 'a'.repeat(201) } });
    expect(field('Title').value).toHaveLength(201);
    expect(dialog().textContent).toContain('This text is too long: 201 of 200 characters.');
    expect(button('Save').disabled).toBe(true);
    fireEvent.keyDown(field('Title'), { key: 'Enter', ctrlKey: true });
    expect(applies()).toEqual([]);
  });

  it('finds a blocker by id or title, but none that makes a circle', async () => {
    show();
    await open(9);
    await user.type(field('Blocked by'), '#4');
    expect(button(/Card 4.*This would make a circle/).disabled).toBe(true);
    await user.clear(field('Blocked by'));
    await user.type(field('Blocked by'), 'guest{Enter}');
    expect(button('Remove #2')).toBeTruthy();
    expect(inside().queryByRole('button', { name: 'Save' })).toBeNull();
    expect(operations()).toEqual([{ op: 'edit', id: 9, rev: 'r9', blockedBy: [2] }]);
  });

  it('changes the checklist with Save', async () => {
    show();
    await open(2);
    await click('Edit Checklist');
    expect(document.activeElement).toBe(field('Item 1'));
    await click('Remove item 1');
    await user.type(field('Item 1'), ' works');
    await click('Add Item');
    await user.type(field('Item 2'), 'Tests');
    expect(applies()).toEqual([]);
    await click('Save');
    expect(operations()).toEqual([
      {
        op: 'edit',
        id: 2,
        rev: 'r2',
        checklist: [
          { text: 'Mail works', done: false },
          { text: 'Tests', done: false },
        ],
      },
    ]);
  });

  it('shows the description as Markdown, also in the preview', async () => {
    show();
    await open(2);
    expect(inside().getByText('text').tagName).toBe('STRONG');
    await click('Edit Description');
    expect(document.activeElement).toBe(field('Description'));
    await user.type(field('Description'), ' _new_');
    await user.click(inside().getByRole('tab', { name: 'Preview' }));
    expect(inside().getByText('new').tagName).toBe('EM');
    await user.click(inside().getByRole('tab', { name: 'Write' }));
    expect(field('Description').value).toBe('Old **text** _new_');
  });
});

describe('a field that is saved at once', () => {
  /** The board after a change, with a new revision of the card. */
  const saved = (id: number, more: Partial<Card>, rev: string) =>
    message(withCard(id, more), { revisions: { [id]: rev } });

  it.each([
    [3, 'Type', 'bug', { op: 'edit', type: 'bug' }],
    [3, 'Status', 'done', { op: 'move', status: 'done' }],
    [3, 'Priority', 'high', { op: 'edit', priority: 'high' }],
    [3, 'Parent', '1', { op: 'move', parent: 1 }],
    [3, 'Parent', '', { op: 'move', parent: null }],
  ])('sends one operation for card %i and %s "%s"', async (id, name, value, expected) => {
    show();
    await open(id);
    await user.selectOptions(field(name), value);
    expect(applies()).toHaveLength(1);
    expect(operations()).toEqual([{ id, rev: `r${id}`, ...expected }]);
    // It shows the new value while the change runs. There is nothing to save or to throw away.
    expect(field(name).value).toBe(value);
    expect(inside().queryByRole('button', { name: 'Save' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['Type', 'Status', 'Priority', 'Parent'])(
    'does not save each step of an arrow key: %s',
    async (name) => {
      show();
      await open(3);
      expect(fireEvent.keyDown(field(name), { key: 'ArrowDown' })).toBe(false);
      expect(fireEvent.keyDown(field(name), { key: 'ArrowDown', altKey: true })).toBe(true);
      await user.keyboard('{Escape}');
      await user.click(screen.getByRole('button', { name: 'New Card' }));
      // A form: nothing is saved.
      expect(fireEvent.keyDown(field(name), { key: 'ArrowDown' })).toBe(true);
    },
  );

  it('takes the real value back after an error and shows why', async () => {
    show();
    await open(3);
    await user.selectOptions(field('Status'), 'done');
    await answer({ ok: false, error: 'The disk is full.' });
    expect(field('Status').value).toBe('todo');
    expect(inside().getByRole('alert').textContent).toContain('The disk is full.');
    await user.selectOptions(field('Status'), 'done');
    expect(inside().queryByRole('alert')).toBeNull();
  });

  it('shows the new values after "stale" and sends nothing again', async () => {
    show();
    await open(3);
    await user.selectOptions(field('Status'), 'done');
    await answer({ ok: false, stale: 3 });
    receive(saved(3, { status: 'in-review', priority: 'urgent' }, 'new'));
    expect(field('Status').value).toBe('in-review');
    expect(field('Priority').value).toBe('urgent');
    expect(inside().getByRole('alert').textContent).toContain('This card was changed meanwhile.');
    expect(applies()).toHaveLength(1);
    // The next change has the newest revision.
    await user.selectOptions(field('Status'), 'done');
    expect(operations().at(-1)).toEqual({ op: 'move', id: 3, rev: 'new', status: 'done' });
  });

  it('sends two quick changes one after the other, also when the dialog closes', async () => {
    show();
    await open(3);
    await user.selectOptions(field('Status'), 'done');
    await user.selectOptions(field('Priority'), 'high');
    expect(applies()).toHaveLength(1);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    receive(saved(3, { status: 'done' }, 'one'));
    await answer();
    await waitFor(() => {
      expect(operations().at(-1)).toEqual({ op: 'edit', id: 3, rev: 'one', priority: 'high' });
    });
    await answer({ ok: false, error: 'The disk is full.' });
    expect(screen.getByRole('alert').textContent).toContain('The disk is full.');
  });

  it('adds two blockers quickly and keeps a blocker of somebody else', async () => {
    show();
    await open(9);
    await user.type(field('Blocked by'), '#2{Enter}#3{Enter}');
    expect(button('Remove #2')).toBeTruthy();
    expect(button('Remove #3')).toBeTruthy();
    expect(operations()).toEqual([{ op: 'edit', id: 9, rev: 'r9', blockedBy: [2] }]);
    receive(saved(9, { blockedBy: [2, 1] }, 'one'));
    await answer();
    await waitFor(() => {
      expect(operations().at(-1)).toEqual({ op: 'edit', id: 9, rev: 'one', blockedBy: [2, 1, 3] });
    });
  });

  describe('story points', () => {
    it.each(['{Enter}', '{Tab}'])('are saved with %s', async (key) => {
      show();
      await open(2);
      await user.clear(field('Story points'));
      await user.type(field('Story points'), '8');
      expect(applies()).toEqual([]);
      await user.keyboard(key);
      expect(operations()).toEqual([{ op: 'edit', id: 2, rev: 'r2', storyPoints: 8 }]);
      expect(field('Story points').value).toBe('8');
      await answer({ ok: false, error: 'The disk is full.' });
      expect(field('Story points').value).toBe('5');
    });

    it('are removed with an empty field', async () => {
      show();
      await open(2);
      await user.clear(field('Story points'));
      await user.keyboard('{Enter}');
      expect(operations()).toEqual([{ op: 'edit', id: 2, rev: 'r2', storyPoints: null }]);
    });

    it('are not saved when they are the same', async () => {
      show();
      await open(2);
      await user.type(field('Story points'), ',0{Enter}');
      expect(applies()).toEqual([]);
      expect(field('Story points').value).toBe('5');
    });

    it('are not saved when they are wrong, and are not lost', async () => {
      show();
      await open(2);
      await user.type(field('Story points'), 'x{Enter}{Tab}');
      expect(applies()).toEqual([]);
      expect(field('Story points').value).toBe('5x');
      expect(dialog().textContent).toContain('Story points are a number from 0 to 1000.');
      await click('Close');
      expect(button('Keep Editing')).toBeTruthy();
    });

    it('go back with Escape, and the dialog stays', async () => {
      show();
      await open(2);
      await user.type(field('Story points'), '0');
      await user.keyboard('{Escape}');
      expect(field('Story points').value).toBe('5');
      expect(inside().queryByRole('alertdialog')).toBeNull();
      await user.tab();
      expect(applies()).toEqual([]);
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('do not stop the save of a text', async () => {
      show();
      await open(2);
      await typeDescription('Mine');
      await user.type(field('Story points'), 'x');
      expect(button('Save').disabled).toBe(false);
    });
  });

  it('makes no conflict with a text of the user that is open', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    await user.selectOptions(field('Status'), 'done');
    receive(saved(2, { status: 'done' }, 'one'));
    await answer();
    await user.selectOptions(field('Priority'), 'high');
    receive(saved(2, { status: 'done', priority: 'high' }, 'two'));
    await answer();
    await click('Save');
    expect(operations().at(-1)).toEqual({ op: 'edit', id: 2, rev: 'two', description: 'Mine' });
  });

  it('waits with a save for the change that still runs', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    await user.selectOptions(field('Status'), 'done');
    await click('Save');
    expect(applies()).toHaveLength(1);
    receive(saved(2, { status: 'done' }, 'one'));
    await answer();
    await waitFor(() => {
      expect(operations().at(-1)).toEqual({ op: 'edit', id: 2, rev: 'one', description: 'Mine' });
    });
  });

  it('does not hide a change of an agent that came right before it', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    receive(saved(2, { description: 'Theirs' }, 'agent'));
    await user.selectOptions(field('Status'), 'done');
    // Of the newest card, else this change would fail.
    expect(operations().at(-1)).toMatchObject({ op: 'move', rev: 'agent' });
    receive(saved(2, { description: 'Theirs', status: 'done' }, 'one'));
    await answer();
    await click('Save');
    expect(operations().at(-1)).toMatchObject({ rev: 'r2', description: 'Mine' });
  });

  it('does not hide a change of an agent that comes together with it', async () => {
    show();
    await open(2);
    await typeDescription('Mine');
    await user.selectOptions(field('Status'), 'done');
    receive(saved(2, { status: 'done' }, 'one'));
    receive(saved(2, { status: 'done', description: 'Theirs' }, 'agent'));
    await answer();
    await click('Save');
    expect(operations().at(-1)).toMatchObject({ rev: 'r2', description: 'Mine' });
  });

  it('is not possible on a board that is read-only', async () => {
    show();
    await open(2);
    await user.type(field('Story points'), '0');
    receive(message(CARDS, { readOnly: 'Because.' }));
    fireEvent.blur(field('Story points'));
    fireEvent.keyDown(field('Story points'), { key: 'Enter' });
    await Promise.resolve();
    expect(applies()).toEqual([]);
    expect(field('Story points').value).toBe('50');
    expect(field('Priority').disabled).toBe(true);
  });
});

const MAYBE = 'This text may be saved already. Look at the board before you send it again.';

describe('a tab that is hidden while a text is sent', () => {
  const hide = (unmount: () => void): void => {
    fireEvent(window, new Event('pagehide'));
    unmount();
    sent = [];
  };
  async function hideInCreate(): Promise<void> {
    const { unmount } = show();
    await user.click(screen.getByRole('button', { name: 'New Card' }));
    await user.type(field('Title'), 'One');
    await user.type(field('Description'), 'Text');
    await click('Create');
    expect(operations()).toHaveLength(1);
    hide(unmount);
  }
  async function hideInComment(): Promise<void> {
    const { unmount } = show();
    await open(2);
    await user.type(field('New comment'), 'Hello');
    await click('Comment');
    hide(unmount);
  }
  const made = card(5000, { title: 'One', description: 'Text' });
  const posted = withCard(2, { comments: [comment(3, { text: 'Hello' })] });

  it('drops a card that is on the board', async () => {
    await hideInCreate();
    show(message([...CARDS, made]));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(stored).toBeUndefined();
  });

  it('drops it also when it comes a moment later', async () => {
    await hideInCreate();
    show();
    expect(dialog().textContent).toContain(MAYBE);
    expect(field('Title').value).toBe('One');
    receive(message([...CARDS, made]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps what the new card does not have', async () => {
    await hideInCreate();
    show(message([...CARDS, { ...made, description: 'Te' }]));
    expect(dialog().getAttribute('aria-label')).toBe('Task #5000, One');
    expect(field('Description').value).toBe('Text');
  });

  it('drops a comment that is on the card, and keeps the other texts', async () => {
    await hideInComment();
    show(message(posted));
    expect(field('New comment').value).toBe('');
    expect(dialog().textContent).not.toContain(MAYBE);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says that a comment may be saved already', async () => {
    await hideInComment();
    show();
    expect(field('New comment').value).toBe('Hello');
    expect(dialog().textContent).toContain(MAYBE);
    receive(message(posted));
    expect(field('New comment').value).toBe('');
    expect(dialog().textContent).not.toContain(MAYBE);
  });

  it('says nothing while it is sent or after an error', async () => {
    show();
    await open(2);
    await user.type(field('New comment'), 'Hello');
    await click('Comment');
    expect(dialog().textContent).not.toContain(MAYBE);
    await answer({ ok: false, error: 'Not saved.' });
    expect(dialog().textContent).not.toContain(MAYBE);
    expect(field('New comment').value).toBe('Hello');
  });
});

describe('delete', () => {
  it('is disabled with the reason for a card with children', async () => {
    show();
    await open(2);
    await click('More Actions');
    const item = inside().getByRole('menuitem', { name: /Delete Card/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.textContent).toContain('This card has children.');
    await user.click(item);
    expect(inside().queryByRole('alertdialog')).toBeNull();
    // Escape closes only the menu.
    await user.keyboard('{Escape}');
    expect(inside().queryByRole('menu')).toBeNull();
    expect(dialog()).toBeTruthy();
  });

  it('asks first, says that Undo helps, and closes the dialog', async () => {
    show();
    await open(4);
    await click('More Actions');
    await user.click(inside().getByRole('menuitem', { name: 'Delete Card' }));
    expect(inside().getByRole('alertdialog').textContent).toContain('Undo brings it back.');
    expect(applies()).toEqual([]);
    await click('Delete Card');
    expect(operations()).toEqual([{ op: 'delete', id: 4, rev: 'r4' }]);
    receive(message(CARDS.filter((c) => c.id !== 4)));
    await answer();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });
});

describe('comments', () => {
  const chain = (level: number): BoardComment =>
    comment(level, {
      createdBy: level % 2 === 0 ? sam : claude,
      replies: level < 5 ? [chain(level + 1)] : [],
    });
  const items = () => [...dialog().querySelectorAll<HTMLElement>('.comment')];

  it('indents three levels and names the person of a deeper reply', async () => {
    show(message(withCard(2, { comments: [chain(1)] })));
    await open(2);
    expect(items().map((item) => item.className)).toEqual([
      'comment level-1',
      'comment level-2',
      'comment level-3',
      'comment level-3',
      'comment level-3',
    ]);
    expect(items()[2]?.textContent).not.toContain('Reply to');
    expect(items()[4]?.textContent).toContain('Reply to Sam');
  });

  it('shows a deleted comment without buttons', async () => {
    const deleted = comment(1, { deleted: true, text: '', replies: [comment(2)] });
    show(message(withCard(2, { comments: [deleted] })));
    await open(2);
    expect(items()[0]?.textContent).toBe('Deleted comment');
    expect(items()[0]?.querySelector('button')).toBeNull();
  });

  it('shows a robot for an agent, and the user can delete its comment', async () => {
    show();
    await open(2);
    const second = within(items()[1] as HTMLElement);
    expect(second.getByRole('img', { name: 'AI agent' }).className).toContain('codicon-robot');
    await user.click(second.getByRole('button', { name: 'Delete: comment of Claude Code' }));
    expect(applies()).toEqual([]);
    await click('Delete Comment');
    expect(operations()).toEqual([{ op: 'deleteComment', id: 2, comment: 2 }]);
  });

  it('sends a comment, a reply and an edit on their own', async () => {
    show();
    await open(2);
    await user.type(field('New comment'), 'Hello');
    fireEvent.keyDown(field('New comment'), { key: 'Enter', metaKey: true });
    expect(operations()).toEqual([{ op: 'comment', id: 2, text: 'Hello' }]);
    await answer();
    expect(field('New comment').value).toBe('');

    await click('Reply: comment of Claude Code');
    expect(document.activeElement).toBe(field('Reply to Claude Code'));
    await user.type(field('Reply to Claude Code'), 'Thanks');
    await click('Reply');
    expect(operations().at(-1)).toEqual({ op: 'comment', id: 2, text: 'Thanks', replyTo: 2 });
    await answer();

    await click('Edit: comment of Claude Code');
    await user.type(field('Edit comment'), '!');
    await click('Save Comment');
    expect(operations().at(-1)).toEqual({ op: 'editComment', id: 2, comment: 2, text: 'Text 2!' });
  });

  it('keeps the text after an error', async () => {
    show();
    await open(2);
    await user.type(field('New comment'), 'Hello');
    await click('Comment');
    await answer({ ok: false, error: 'Not saved.' });
    expect(field('New comment').value).toBe('Hello');
    expect(inside().getByRole('alert').textContent).toContain('Not saved.');
  });

  it.each([
    ['is deleted', []],
    ['has its id again, but is another one', [comment(1, { createdAt: '2026-12-27T10:00:00Z' })]],
  ])('keeps an edit when the comment %s', async (_name, comments) => {
    show();
    await open(2);
    await click('Edit: comment of Sam');
    await user.type(field('Edit comment'), ' more');
    receive(message(withCard(2, { comments })));
    expect(dialog().textContent).toContain('This comment was deleted. Your text is still here.');
    expect(field('Edit comment').value).toBe('Text 1 more');
    expect(applies()).toEqual([]);
    await click('Post as New Comment');
    expect(operations()).toEqual([{ op: 'comment', id: 2, text: 'Text 1 more' }]);
    await answer();
    expect(inside().queryByLabelText('Edit comment')).toBeNull();
  });
});

describe('an answer that does not say if the text is saved', () => {
  const type = (name: string, value: string): void => {
    fireEvent.change(field(name), { target: { value } });
  };
  /** No user-event here: it waits for timers. */
  const press = async (name: string): Promise<void> => {
    fireEvent.click(button(name));
    await act(() => vi.advanceTimersByTimeAsync(0));
  };
  const noAnswer = (): Promise<unknown> => act(() => vi.advanceTimersByTimeAsync(31_000));
  const made = card(5000, { title: 'One' });
  const posted = withCard(3, { comments: [comment(1, { text: 'Hi' })] });

  async function create(): Promise<() => void> {
    vi.useFakeTimers();
    const { unmount } = show();
    fireEvent.click(screen.getByRole('button', { name: 'New Card' }));
    type('Title', 'One');
    await press('Create');
    return unmount;
  }
  async function post(): Promise<void> {
    vi.useFakeTimers();
    show();
    fireEvent.click(cardButton(3));
    type('New comment', 'Hi');
    await press('Comment');
  }

  it('closes the form when the new card comes late', async () => {
    await create();
    await noAnswer();
    expect(dialog().textContent).toContain('No answer came.');
    expect(dialog().textContent).toContain(MAYBE);
    receive(message([...CARDS, made]));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(operations()).toHaveLength(1);
  });

  it('closes the form also when the card came, but no answer', async () => {
    await create();
    receive(message([...CARDS, made]));
    expect(dialog()).toBeTruthy();
    await noAnswer();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('empties the comment when it comes late', async () => {
    await post();
    await noAnswer();
    expect(dialog().textContent).toContain(MAYBE);
    expect(field('New comment').value).toBe('Hi');
    receive(message(posted));
    expect(dialog().textContent).not.toContain(MAYBE);
    expect(dialog().textContent).not.toContain('No answer came.');
    expect(field('New comment').value).toBe('');
  });

  it('empties the comment also when it came, but no answer', async () => {
    await post();
    receive(message(posted));
    await noAnswer();
    expect(field('New comment').value).toBe('');
  });

  it('is still known after the tab was hidden', async () => {
    const unmount = await create();
    await noAnswer();
    fireEvent(window, new Event('pagehide'));
    unmount();
    show();
    expect(field('Title').value).toBe('One');
    expect(dialog().textContent).toContain(MAYBE);
  });

  it('is the same when the extension does not know it', async () => {
    await create();
    await answer({ ok: false, error: 'It is not clear.', mayBeSaved: true });
    expect(dialog().textContent).toContain('It is not clear.');
    expect(dialog().textContent).toContain(MAYBE);
    // A refusal of the second click says nothing about the first one.
    await press('Create');
    expect(dialog().textContent).not.toContain(MAYBE);
    await answer({ ok: false, error: 'Refused.' });
    expect(dialog().textContent).toContain(MAYBE);
    receive(message([...CARDS, made]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is the same for a comment', async () => {
    await post();
    await answer({ ok: false, error: 'It is not clear.', mayBeSaved: true });
    expect(dialog().textContent).toContain(MAYBE);
    receive(message(posted));
    expect(field('New comment').value).toBe('');
  });

  describe('and the document has the change, but not the file', () => {
    const UNSAVED = { readOnly: 'The board has unsaved changes.' };
    const unclear = () => answer({ ok: false, error: 'It is not clear.', mayBeSaved: true });

    it('keeps the new card until the file has it', async () => {
      await create();
      await unclear();
      receive(message([...CARDS, made], UNSAVED));
      expect(field('Title').value).toBe('One');
      // The user takes the change of the document back.
      receive(message());
      expect(field('Title').value).toBe('One');
      expect(dialog().textContent).toContain(MAYBE);
      receive(message([...CARDS, made]));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('keeps the comment until the file has it', async () => {
      await post();
      receive(message(posted, UNSAVED));
      await unclear();
      expect(field('New comment').value).toBe('Hi');
      receive(message());
      expect(field('New comment').value).toBe('Hi');
      expect(dialog().textContent).toContain(MAYBE);
      receive(message(posted));
      expect(field('New comment').value).toBe('');
    });

    async function saveUnclear(): Promise<void> {
      vi.useFakeTimers();
      show();
      fireEvent.click(cardButton(2));
      await press('Edit Description');
      type('Description', 'Mine');
      await press('Save');
      await unclear();
      receive(message(withCard(2, { description: 'Mine' }), { ...UNSAVED, revisions: { 2: 'x' } }));
    }

    it('keeps the text of a save', async () => {
      await saveUnclear();
      expect(dialog().textContent).toContain('It is not clear.');
      receive(message());
      expect(field('Description').value).toBe('Mine');
      await press('Save');
      expect(operations().at(-1)).toMatchObject({ op: 'edit', description: 'Mine' });
    });

    it.each(['Close', 'Cancel'])('asks before %s loses it', async (name) => {
      await saveUnclear();
      await press(name);
      expect(inside().getByRole('alertdialog').textContent).toContain('Throw them away?');
      await press('Keep Editing');
      receive(message());
      expect(field('Description').value).toBe('Mine');
    });
  });

  it('is not said about an empty or another comment', async () => {
    await post();
    await answer({ ok: false, error: 'It is not clear.', mayBeSaved: true });
    expect(dialog().textContent).toContain(MAYBE);
    type('New comment', '');
    expect(dialog().textContent).not.toContain(MAYBE);
    type('New comment', 'Another one');
    expect(dialog().textContent).not.toContain(MAYBE);
    await press('Comment');
    type('New comment', '');
    await answer({ ok: false, error: 'It is not clear.', mayBeSaved: true });
    expect(dialog().textContent).not.toContain(MAYBE);
  });

  it('does not leave an old revision when the text of a save comes late', async () => {
    vi.useFakeTimers();
    show();
    fireEvent.click(cardButton(2));
    await press('Edit Description');
    type('Description', 'Mine');
    await press('Save');
    await noAnswer();
    receive(message(withCard(2, { description: 'Mine' }), { revisions: { 2: 'saved' } }));
    type('Description', 'Mine more');
    await press('Save');
    expect(operations().at(-1)).toMatchObject({ rev: 'saved', description: 'Mine more' });
  });
});

describe('a text that must survive', () => {
  const theirs = (text: string) =>
    message(withCard(2, { description: text }), { revisions: { 2: text } });
  /** The shown texts to copy have the same labels. */
  const editor = () =>
    inside().getByLabelText('Description', { selector: 'textarea:not([readonly])' });
  async function conflict(mine: string, other: string): Promise<void> {
    await click('Edit Description');
    fireEvent.change(editor(), { target: { value: mine } });
    receive(theirs(other));
    await click('Save');
    await answer({ ok: false, stale: 2 });
  }

  it('is kept for each Use Theirs, until its own message is closed', async () => {
    const { unmount } = show();
    await open(2);
    await conflict('Mine 1', 'Theirs 1');
    await click('Use Theirs');
    await conflict('Mine 2', 'Theirs 2');
    await click('Use Theirs');
    expect(inside().getByDisplayValue('Mine 1')).toBeTruthy();
    expect(inside().getByDisplayValue('Mine 2')).toBeTruthy();
    // Also after a hidden tab.
    fireEvent(window, new Event('pagehide'));
    unmount();
    show(theirs('Theirs 2'));
    expect(inside().getByDisplayValue('Mine 1')).toBeTruthy();
    const [first] = inside().getAllByRole('button', { name: 'Close Message' });
    await user.click(first as HTMLElement);
    expect(inside().queryByDisplayValue('Mine 1')).toBeNull();
    expect(inside().getByDisplayValue('Mine 2')).toBeTruthy();
    await click('Close Message');
    expect(inside().queryByDisplayValue('Mine 2')).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is said at once when the kept texts are too large for a hidden tab', async () => {
    show();
    await open(2);
    await conflict('a'.repeat(19_000), 'Theirs 1');
    await click('Use Theirs');
    expect(dialog().textContent).not.toContain('Your texts are very long.');
    fireEvent.change(field('New comment'), { target: { value: 'b'.repeat(985_000) } });
    await conflict('c'.repeat(19_000), 'Theirs 2');
    await click('Use Theirs');
    expect(dialog().textContent).toContain('Your texts are very long.');
    expect(inside().getByDisplayValue('a'.repeat(19_000))).toBeTruthy();
    expect(inside().getByDisplayValue('c'.repeat(19_000))).toBeTruthy();
  });

  it('can be saved after the card was deleted before a waiting save, and came back', async () => {
    show();
    await open(3);
    await typeDescription('Mine');
    await user.selectOptions(field('Status'), 'done');
    await click('Save');
    receive(message(CARDS.filter((c) => c.id !== 3)));
    await answer({ ok: false, error: 'Gone.' });
    receive(message());
    expect(field('Description').value).toBe('Mine');
    expect(field('Status').disabled).toBe(false);
    await click('Save');
    expect(operations().at(-1)).toMatchObject({ op: 'edit', description: 'Mine' });
  });

  it('stays when it was typed after Create and the view does not have the card yet', async () => {
    show();
    await user.click(screen.getByRole('button', { name: 'New Card' }));
    await user.type(field('Title'), 'One');
    await click('Create');
    await user.type(field('Title'), ' two');
    receive({ type: 'error', reason: 'broken', detail: 'Broken.' });
    await answer({ ok: true, added: [5000] });
    receive(message());
    expect(field('Title').value).toBe('One two');
    expect(dialog().textContent).toContain(MAYBE);
    receive(message([...CARDS, card(5000, { title: 'One' })]));
    expect(dialog().getAttribute('aria-label')).toBe('Task #5000, One');
    expect(field('Title').value).toBe('One two');
  });

  it('stays when it was typed while Delete Card runs', async () => {
    show();
    await open(3);
    await user.type(field('New comment'), 'Old');
    await click('More Actions');
    await user.click(inside().getByRole('menuitem', { name: 'Delete Card' }));
    await click('Delete Card');
    await user.type(field('New comment'), ' and new');
    receive(message(CARDS.filter((c) => c.id !== 3)));
    await answer();
    expect(dialog().textContent).toContain('This card was deleted.');
    expect(inside().getByDisplayValue('Old and new')).toBeTruthy();
  });

  it('that the user knew at Delete Card goes away', async () => {
    show();
    await open(3);
    await user.type(field('New comment'), 'Old');
    await click('More Actions');
    await user.click(inside().getByRole('menuitem', { name: 'Delete Card' }));
    expect(inside().getByRole('alertdialog').textContent).toContain('is lost');
    await click('Delete Card');
    receive(message(CARDS.filter((c) => c.id !== 3)));
    await answer();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is no conflict any more after the user took it back', async () => {
    show();
    await open(2);
    await conflict('Mine', 'Theirs');
    expect(button('Keep Mine')).toBeTruthy();
    fireEvent.change(editor(), { target: { value: 'Theirs' } });
    await click('Cancel');
    await click('Edit Description');
    fireEvent.change(editor(), { target: { value: 'New' } });
    expect(inside().queryByRole('button', { name: 'Keep Mine' })).toBeNull();
    await click('Save');
    expect(operations().at(-1)).toMatchObject({ rev: 'Theirs', description: 'New' });
  });
});

describe('files', () => {
  async function attached(markdown?: string): Promise<void> {
    const asked = sent.findLast(
      (value) => value.type === 'attachFile' || value.type === 'pasteImage',
    );
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'attached', request: asked?.request, markdown },
        }),
      );
      await Promise.resolve();
    });
  }
  const openAt = async (position: number): Promise<HTMLInputElement> => {
    show();
    await open(2);
    await typeDescription('abcd');
    const area = field('Description');
    area.setSelectionRange(position, position);
    fireEvent.select(area);
    return area;
  };
  const attachButton = (): HTMLElement =>
    inside().getAllByRole('button', { name: 'Attach File' })[0] as HTMLElement;
  /** False: the view did it and stopped the browser. */
  const paste = (files: File[], types: string[]): boolean =>
    fireEvent.paste(field('Description'), { clipboardData: { files, types } });

  it('puts the link where the cursor was, also when the user types on', async () => {
    const area = await openAt(2);
    await user.click(attachButton());
    // The cursor is still at the place of the link, then the user types in front of it.
    fireEvent.change(area, { target: { value: 'abYcd' } });
    fireEvent.change(area, { target: { value: 'XabYcd' } });
    await attached('[a](a.txt)');
    expect(area.value).toBe('Xab[a](a.txt)Ycd');
  });

  it('changes nothing when the user picks no file', async () => {
    const area = await openAt(2);
    await user.click(attachButton());
    await attached();
    expect(area.value).toBe('abcd');
    expect(attachButton()).toBeTruthy();
  });

  it('says where the file is when the field is gone', async () => {
    await openAt(2);
    await user.click(attachButton());
    await user.keyboard('{Escape}');
    await click('Throw Away');
    await attached('[a](a.txt)');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('its text field is closed');
    expect(alert.textContent).toContain('[a](a.txt)');
  });

  it('sends a pasted image and puts its link in at the cursor', async () => {
    const area = await openAt(1);
    const file = new File([new Uint8Array([1, 2, 3])], 'image.png', { type: 'image/png' });
    expect(paste([file], ['Files'])).toBe(false);
    await waitFor(() => {
      expect(sent.at(-1)).toMatchObject({ type: 'pasteImage', data: 'AQID' });
    });
    await attached('![image](shop.files/image.png)');
    expect(area.value).toBe('a![image](shop.files/image.png)bcd');
  });

  it.each([
    [0, 1],
    [1, 0],
  ])('puts two pasted images in their order, answers %i and %i', async (...order) => {
    const area = await openAt(2);
    const file = (name: string) => new File(['x'], name, { type: 'image/png' });
    paste([file('1.png'), file('2.png')], ['Files']);
    const asked = () => sent.filter((value) => value.type === 'pasteImage');
    await waitFor(() => {
      expect(asked()).toHaveLength(2);
    });
    const links = ['![image](x/image.png)', '![image](x/image-1.png)'];
    for (const index of order) {
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'attached', request: asked()[index]?.request, markdown: links[index] },
          }),
        );
        await Promise.resolve();
      });
    }
    expect(area.value).toBe(`ab${links.join('')}cd`);
  });

  it('does not touch pasted text, also with a picture of it', async () => {
    await openAt(1);
    const file = new File(['x'], 'image.png', { type: 'image/png' });
    expect(paste([], ['text/plain'])).toBe(true);
    expect(paste([file], ['text/plain', 'text/html', 'Files'])).toBe(true);
    expect(sent.some((value) => value.type === 'pasteImage')).toBe(false);
  });

  it('refuses an image above 5 MB before it is sent', async () => {
    await openAt(1);
    const file = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'a.png', { type: 'image/png' });
    paste([file], ['Files']);
    expect(dialog().textContent).toContain('Only images up to 5 MB can be pasted.');
    expect(sent.some((value) => value.type === 'pasteImage')).toBe(false);
  });
});

describe('Send to Agent', () => {
  const sends = () => sent.filter((value) => value.type === 'sendToAgent');

  it('sends one message per click', async () => {
    show();
    await open(2);
    await click('Send to Agent');
    expect(sends()).toEqual([{ type: 'sendToAgent', id: 2 }]);
    await click('Send to Agent');
    expect(sends()).toHaveLength(2);
  });

  it('says first that the text is not saved', async () => {
    show();
    await open(2);
    await user.type(field('New comment'), 'Hello');
    await click('Send to Agent');
    expect(sends()).toEqual([]);
    const question = within(inside().getByRole('alertdialog'));
    await user.click(question.getByRole('button', { name: 'Send to Agent' }));
    expect(sends()).toHaveLength(1);
    expect(field('New comment').value).toBe('Hello');
  });

  it('is only there for a board that agents can use, and not for a new card', async () => {
    show(message(CARDS, { canSend: false }));
    await open(2);
    expect(inside().queryByRole('button', { name: 'Send to Agent' })).toBeNull();
    await user.keyboard('{Escape}');
    receive(message());
    await user.click(screen.getByRole('button', { name: 'New Card' }));
    expect(inside().queryByRole('button', { name: 'Send to Agent' })).toBeNull();
  });
});

describe('title and description of the board', () => {
  const edit = (): Promise<void> =>
    user.click(screen.getByRole('button', { name: 'Edit Title and Description' }));

  it('are saved with the revision of the board', async () => {
    show(message(CARDS, {}, { description: 'Old' }));
    await edit();
    expect(document.activeElement).toBe(field('Title'));
    await user.type(field('Title'), ' 2');
    await click('Save');
    expect(operations()).toEqual([{ op: 'board', rev: 'abc123', title: 'Web shop 2' }]);
    receive(message(CARDS, { boardRevision: 'new' }, { title: 'Web shop 2', description: 'Old' }));
    await answer();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('have the same conflict rule', async () => {
    show();
    await edit();
    await user.type(field('Title'), ' 2');
    receive(message(CARDS, { boardRevision: 'new' }, { title: 'Theirs' }));
    await click('Save');
    await answer({ ok: false, stale: 'board' });
    expect(inside().getByRole('alert').textContent).toContain('of the board was changed');
    await click('Keep Mine');
    expect(operations().at(-1)).toEqual({ op: 'board', rev: 'new', title: 'Web shop 2' });
  });
});
