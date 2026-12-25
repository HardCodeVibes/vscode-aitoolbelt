// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { KeyboardEvent, ReactNode, Ref } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  // Like the real one: not a native button, and it sends its click already on keydown.
  VscodeButton: (props: {
    ref?: { current: HTMLElement | null };
    className?: string;
    children?: ReactNode;
    disabled?: boolean;
    onClick?: () => void;
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  }) => (
    <span
      ref={(element) => {
        const onKeyDown = (event: Event): void => {
          if (['Enter', ' '].includes((event as globalThis.KeyboardEvent).key)) {
            element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          }
        };
        element?.addEventListener('keydown', onKeyDown);
        if (props.ref) {
          props.ref.current = element;
        }
        return () => {
          element?.removeEventListener('keydown', onKeyDown);
        };
      }}
      role="button"
      tabIndex={props.disabled === true ? -1 : 0}
      className={props.className}
      aria-disabled={props.disabled === true}
      onClick={props.disabled === true ? undefined : props.onClick}
      onKeyDown={props.onKeyDown}
    >
      {props.children}
    </span>
  ),
  VscodeIcon: () => null,
  VscodeProgressRing: () => <span role="progressbar" />,
  VscodeTextfield: (props: {
    ref?: Ref<HTMLInputElement>;
    label?: string;
    type?: string;
    value?: string;
    onInput?: (event: { target: { value: string } }) => void;
    onKeyDown?: (event: { key: string }) => void;
  }) => (
    <input
      ref={props.ref}
      aria-label={props.label}
      type={props.type}
      value={props.value}
      onChange={(event) => props.onInput?.({ target: { value: event.target.value } })}
      onKeyDown={props.onKeyDown}
    />
  ),
}));

import type { TableEdit } from '../../src/tables/csv/edit';
import {
  isTableMessage,
  type ReadyTableView,
  type ShownCell,
  type ShownRow,
  type TableFromWebview,
  type TableToWebview,
} from '../../src/tables/protocol';
import { App } from '../../src/webview/table/App';
import type { VsCodeApi } from '../../src/webview/vscodeApi';

type FakeApi = VsCodeApi<TableFromWebview, unknown> & { sent: TableFromWebview[] };

function fakeApi(): FakeApi {
  const sent: TableFromWebview[] = [];
  return {
    sent,
    postMessage: (message) => {
      expect(isTableMessage(message)).toBe(true);
      sent.push(message);
    },
    getState: () => undefined,
    setState: () => {
      throw new Error('The view must not store anything.');
    },
  };
}

function receive(message: TableToWebview): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
}

function cell(text: string, extra: Partial<ShownCell> = {}): ShownCell {
  return { text, kind: text === '' ? 'empty' : 'text', ...extra };
}

const HEADER = ['id', 'name', 'city'].map((name) => cell(name));

function ready(extra: Partial<ReadyTableView> = {}): ReadyTableView {
  return {
    kind: 'ready',
    version: 1,
    typeLabel: 'CSV',
    details: ['Comma', 'UTF-8'],
    canPickDelimiter: true,
    sheets: [''],
    sheet: 0,
    hiddenSheets: 0,
    header: HEADER,
    canToggleHeader: true,
    columns: 3,
    shownRows: 40,
    totalRows: 40,
    search: '',
    widthHints: [4, 12, 8],
    write: false,
    changes: undefined,
    ...extra,
  };
}

function show(extra: Partial<ReadyTableView> = {}): void {
  receive({ type: 'view', view: ready(extra) });
}

/** The row at a place: 'id5', 'name5', 'city5'. Row numbers count the header. */
function rowAt(place: number, row = place + 1): ShownRow {
  return { row, cells: ['id', 'name', 'city'].map((name) => cell(`${name}${place}`)) };
}

function sendRows(rows: ShownRow[], version = 1, from = 0): void {
  receive({ type: 'rows', version, from, rows });
}

const ROWS = Array.from({ length: 40 }, (_, place) => rowAt(place));

/** Opens a table with loaded rows. The messages until then are gone. */
function open(extra: Partial<ReadyTableView> = {}, rows = ROWS): FakeApi {
  const api = fakeApi();
  render(<App api={api} />);
  show(extra);
  sendRows(rows, extra.version);
  api.sent.length = 0;
  return api;
}

function sentOf<T extends TableFromWebview['type']>(
  api: FakeApi,
  type: T,
): Extract<TableFromWebview, { type: T }>[] {
  return api.sent.filter(
    (message): message is Extract<TableFromWebview, { type: T }> => message.type === type,
  );
}

function edits(api: FakeApi): TableEdit[] {
  return sentOf(api, 'edit').map(({ edit }) => edit);
}

type Answer = NonNullable<ReadyTableView['editAnswer']>;

function done(id: number | undefined): Answer {
  return { id: id ?? -1, done: true };
}

function refused(id: number | undefined): Answer {
  return { id: id ?? -1, done: false };
}

function find(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) {
    throw new Error(`Not there: ${selector}`);
  }
  return element;
}

const cellAt = (place: number, column: number): HTMLElement => find(`#cell-${place}-${column}`);
const nameAt = (column: number): HTMLElement => find(`.column-name[data-column="${column}"]`);
const numberAt = (place: number): HTMLElement => find(`.row-number[data-place="${place}"]`);
const grid = (): HTMLElement => screen.getByRole('grid');
const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole('button', { name });
const item = (name: string): HTMLButtonElement => screen.getByRole('menuitem', { name });
const editor = (): HTMLTextAreaElement => screen.getByLabelText('Cell value');
/** In Write mode the field over the active cell, else the table. */
const keyOwner = (): HTMLElement => document.querySelector<HTMLElement>('.rows textarea') ?? grid();
const noEditor = (): void => {
  expect(screen.queryByLabelText('Cell value')).toBeNull();
};
const search = (): HTMLInputElement => screen.getByLabelText('Search');

function active(): string | null {
  return grid().getAttribute('aria-activedescendant');
}

function selected(): string[] {
  return [...document.querySelectorAll('[role="gridcell"][aria-selected="true"]')].map(
    ({ id }) => id,
  );
}

function menuTexts(): string[] {
  return screen.getAllByRole('menuitem').map(({ textContent }) => textContent);
}

afterEach(() => {
  cleanup();
});

describe('Table view: states', () => {
  it('asks for the view and shows loading, error and wrong data', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    expect(api.sent).toEqual([{ type: 'ready' }]);
    expect(screen.getByText('Loading table...')).toBeTruthy();
    await userEvent.click(button('Cancel'));
    expect(api.sent.at(-1)).toEqual({ type: 'cancel' });
    act(() => {
      for (const data of [null, undefined, 'x', { type: 'other' }]) {
        window.dispatchEvent(new MessageEvent('message', { data }));
      }
    });
    receive({ type: 'view', view: { kind: 'error', message: 'Too large.', canRetry: false } });
    expect(screen.getByRole('alert').textContent).toBe('Too large.');
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull();
    receive({ type: 'view', view: { kind: 'error', message: 'Damaged.', canRetry: true } });
    await userEvent.click(button('Try Again'));
    expect(api.sent.at(-1)).toEqual({ type: 'retry' });
  });

  it('shows an empty table and an empty search', () => {
    open({ shownRows: 0, totalRows: 0 }, []);
    expect(screen.getByText('This table is empty.')).toBeTruthy();
    expect(nameAt(0).textContent).toBe('id');
    show({ version: 2, search: 'x', shownRows: 0 });
    expect(screen.getByText('No rows match your search.')).toBeTruthy();
  });

  it('shows the footer texts', async () => {
    const api = open();
    const footer = within(screen.getByRole('contentinfo'));
    expect(find('.totals').textContent).toContain('40 rows, 3 columns');
    expect(find('.totals').textContent).not.toContain('unsaved');
    await userEvent.click(footer.getByRole('button', { name: 'Comma' }));
    expect(api.sent.at(-1)).toEqual({ type: 'pickDelimiter' });
    const header = footer.getByRole('button', { name: 'First Row Is Header' });
    expect(header.getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(header);
    expect(api.sent.at(-1)).toMatchObject({ type: 'header', on: false });

    show({ version: 2, search: 'a', shownRows: 3, changes: { count: 1 } });
    expect(find('.totals').textContent).toContain('3 of 40 rows');
    expect(screen.getByText('1 unsaved change')).toBeTruthy();
    show({ version: 3, changes: { count: 3 }, canPickDelimiter: false, canToggleHeader: false });
    expect(screen.getByText('3 unsaved changes')).toBeTruthy();
    expect(footer.queryByRole('button')).toBeNull();
    show({ version: 4, changes: { count: undefined }, totalRows: 1, shownRows: 1, columns: 1 });
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(find('.totals').textContent).toContain('1 row, 1 column');
    show({ version: 5, search: 'a', totalRows: 1, shownRows: 0 });
    expect(find('.totals').textContent).toContain('0 of 1 row');
  });

  it('shows sheets only when there are several', async () => {
    const api = open();
    expect(screen.queryByRole('tablist')).toBeNull();
    show({ version: 2, sheets: ['Revenue', 'Regions', 'End'], hiddenSheets: 2 });
    expect(screen.getByText('2 hidden sheets')).toBeTruthy();
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Revenue');
    await userEvent.click(screen.getByRole('tab', { name: 'Regions' }));
    expect(api.sent.at(-1)).toMatchObject({ type: 'sheet', sheet: 1 });
    expect(document.activeElement).toBe(keyOwner());
    act(() => {
      screen.getByRole('tab', { name: 'Revenue' }).focus();
    });
    await userEvent.keyboard('{ArrowLeft}');
    expect(api.sent.at(-1)).toMatchObject({ type: 'sheet', sheet: 2 });
    expect(document.activeElement?.textContent).toBe('End');
  });
});

describe('Table view: rows and columns', () => {
  it('draws only the visible part of a large table', () => {
    const count = 100_000;
    open({ shownRows: count, totalRows: count, columns: 200, widthHints: [] }, []);
    expect(document.querySelectorAll('.row').length).toBeLessThan(100);
    expect(document.querySelectorAll('.column-name').length).toBeLessThan(60);
    expect(grid().getAttribute('aria-rowcount')).toBe('100001');
    expect(grid().getAttribute('aria-colcount')).toBe('201');
    // Rows on their way have their number already.
    expect(numberAt(0).textContent).toBe('1');
    expect(cellAt(0, 0).textContent).toBe('');

    grid().scrollLeft = 150 * 60;
    fireEvent.scroll(grid());
    expect(nameAt(150).getAttribute('aria-colindex')).toBe('152');
    expect(document.querySelectorAll('.column-name').length).toBeLessThan(60);
  });

  it('asks for missing rows once, and ignores old answers', () => {
    const api = fakeApi();
    render(<App api={api} />);
    show({ shownRows: 5000, totalRows: 5000 });
    const [first] = sentOf(api, 'rows');
    expect(sentOf(api, 'rows')).toHaveLength(1);
    expect(first).toMatchObject({ version: 1, from: 0 });
    sendRows([rowAt(0)], 0);
    expect(cellAt(0, 0).textContent).toBe('');
    // Fewer rows than asked for: the view asks for the rest.
    sendRows([rowAt(0), rowAt(1)]);
    expect(cellAt(1, 1).textContent).toBe('name1');
    expect(sentOf(api, 'rows').at(-1)).toMatchObject({ from: 2 });

    api.sent.length = 0;
    grid().scrollTop = 1000 * 24;
    fireEvent.scroll(grid());
    grid().scrollTop = 1001 * 24;
    fireEvent.scroll(grid());
    expect(sentOf(api, 'rows')).toHaveLength(1);
    const [next] = sentOf(api, 'rows');
    expect(next?.from).toBeLessThan(1000);
    sendRows([], 1, next?.from);
    // An empty answer is no reason to ask for ever.
    expect(sentOf(api, 'rows')).toHaveLength(1);
    sendRows(
      Array.from({ length: 200 }, (_, index) => rowAt((next?.from ?? 0) + index)),
      1,
      next?.from,
    );
    expect(cellAt(1001, 0).textContent).toBe('id1001');
    expect(sentOf(api, 'rows')).toHaveLength(1);
  });

  it('does not fill the queue while the user scrolls fast', () => {
    const api = open({ shownRows: 100_000, totalRows: 100_000 });
    for (let place = 1000; place < 50_000; place += 1000) {
      grid().scrollTop = place * 24;
      fireEvent.scroll(grid());
    }
    expect(sentOf(api, 'rows').length).toBeLessThanOrEqual(2);
    const { from } = sentOf(api, 'rows')[0] ?? { from: 0 };
    sendRows([rowAt(from)], 1, from);
    expect(sentOf(api, 'rows').at(-1)?.from).toBeGreaterThan(48_000);
  });

  it('shows cells: numbers, formulas, changes, line breaks and strange characters', () => {
    const row: ShownRow = {
      row: 1,
      cells: [
        cell('1.50', { kind: 'number', formula: 'A1*2', isChanged: true }),
        cell('a\r\nb'),
        cell('<img src=x>\u{202E}'),
      ],
    };
    open({}, [row]);
    expect(cellAt(0, 0).className).toContain('number');
    expect(cellAt(0, 0).className).toContain('changed');
    expect(cellAt(0, 0).title).toBe('1.50\nFormula: =A1*2\nChanged');
    // A codicon: many fonts have no sign for a line break.
    expect(cellAt(0, 1).textContent).toBe('a b');
    expect(cellAt(0, 1).querySelectorAll('.codicon-newline')).toHaveLength(1);
    expect(cellAt(0, 1).title).toBe('a\nb');
    expect(cellAt(0, 2).textContent).toBe('<img src=x>[U+202E]');
    expect(document.querySelector('.grid img')).toBeNull();
  });

  it('names columns A, B, C and counts all rows without a header', () => {
    open({ header: undefined }, [rowAt(0, 0), rowAt(1, 1)]);
    expect([0, 1, 2].map((column) => nameAt(column).textContent)).toEqual(['A', 'B', 'C']);
    expect(numberAt(0).textContent).toBe('1');
    expect(numberAt(1).getAttribute('aria-label')).toBe('Row 2');
  });

  it('fits the first width of a column to its name', () => {
    // Without a canvas, 9 pixels for each character.
    const names = ['a name of 22 characters', 'x'.repeat(500), 'a\nb'].map((name) => cell(name));
    open({ header: names, widthHints: [0, 0, 0] });
    expect(parseFloat(nameAt(0).style.width)).toBeGreaterThanOrEqual(23 * 9 + 17);
    expect(nameAt(1).style.width).toBe('340px');
    expect(nameAt(2).querySelector('.codicon-newline')).toBeTruthy();
  });

  it('changes the width of a column with the mouse', () => {
    open();
    expect(nameAt(1).style.width).toBe('120px');
    const drag = (x: number): void => {
      fireEvent.mouseDown(find('.column-name[data-column="1"] .width-handle'), { clientX: 100 });
      fireEvent.mouseMove(window, { clientX: x });
      fireEvent.mouseUp(window);
      fireEvent.mouseMove(window, { clientX: 7 });
    };
    drag(150);
    expect(nameAt(1).style.width).toBe('170px');
    expect(cellAt(3, 1).style.width).toBe('170px');
    drag(-900);
    expect(nameAt(1).style.width).toBe('40px');
    drag(9000);
    expect(nameAt(1).style.width).toBe('1000px');
    expect(active()).toBe('cell-0-0');
  });

  it('keeps old rows on the screen until the new ones come', async () => {
    const api = open({ write: true });
    show({ version: 2, write: true });
    expect(cellAt(0, 0).textContent).toBe('id0');
    // But an old row cannot be changed.
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.keyboard('{Delete}x');
    expect(edits(api)).toEqual([]);
    noEditor();
    expect(screen.getByRole('alert').textContent).toBe('Your last input was not applied.');
    sendRows([rowAt(7, 1)], 2);
    expect(cellAt(0, 0).textContent).toBe('id7');
    await userEvent.keyboard('y{Enter}{Delete}');
    noEditor();
    expect(edits(api)).toEqual([]);
    await userEvent.keyboard('{Escape}z');
    expect(editor().value).toBe('z');
    await userEvent.keyboard('{Escape}');
    // Another sheet: nothing old.
    show({ version: 3, sheet: 1, sheets: ['a', 'b'] });
    expect(cellAt(0, 0).textContent).toBe('');
  });

  it('keeps sheet and scroll place when the table loads again', () => {
    open({ shownRows: 5000, totalRows: 5000 });
    grid().scrollTop = 1000 * 24;
    fireEvent.scroll(grid());
    receive({ type: 'view', view: { kind: 'loading' } });
    show({ version: 2, shownRows: 5000, totalRows: 5000 });
    expect(grid().scrollTop).toBe(1000 * 24);
    expect(numberAt(1000)).toBeTruthy();
  });
});

describe('Table view: Read-only', () => {
  it('changes nothing', async () => {
    const api = open();
    await userEvent.dblClick(cellAt(1, 1));
    await userEvent.dblClick(nameAt(1));
    await userEvent.keyboard('{Enter}x{Delete}{Backspace}{F2}{Control>}v{/Control}');
    expect(api.sent).toEqual([]);
    expect(screen.queryByRole('textbox', { name: 'Cell value' })).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('button', { name: /Add|Delete/ })).toBeNull();
    expect(cellAt(0, 0).getAttribute('aria-readonly')).toBe('true');
  });

  it.each([
    ['a cell', () => cellAt(1, 1), { from: 1, to: 2, column: 1, columns: 1 }],
    ['a row number', () => numberAt(1), { from: 1, to: 2, column: 0, columns: 3 }],
    ['a column name', () => nameAt(1), { from: 0, to: 40, column: 1, columns: 1 }],
  ])('has a menu with only Copy for %s', async (_name, target, block) => {
    const api = open();
    fireEvent.contextMenu(target());
    expect(menuTexts()).toEqual(['Copy']);
    await userEvent.click(item('Copy'));
    expect(api.sent).toEqual([{ type: 'copy', version: 1, ...block }]);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(keyOwner());
  });

  it('opens this menu with Shift+F10, and keeps the selected block', async () => {
    const api = open();
    fireEvent.mouseDown(cellAt(1, 0));
    fireEvent.mouseDown(cellAt(2, 1), { shiftKey: true });
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    expect(menuTexts()).toEqual(['Copy']);
    await userEvent.keyboard('{Escape}');
    fireEvent.contextMenu(cellAt(1, 1));
    await userEvent.keyboard('{Enter}');
    expect(api.sent).toMatchObject([{ type: 'copy', from: 1, to: 3, column: 0, columns: 2 }]);
  });

  it('switches the mode only when the extension agrees', async () => {
    const api = open();
    await userEvent.click(button('Write'));
    expect(document.activeElement).toBe(keyOwner());
    expect(api.sent).toMatchObject([{ type: 'setWrite', write: true }]);
    expect(button('Write').getAttribute('aria-pressed')).toBe('false');
    show({ write: true });
    expect(button('Write').getAttribute('aria-pressed')).toBe('true');
    expect(cellAt(0, 0).getAttribute('aria-readonly')).toBe('false');
    await userEvent.click(button('Read-only'));
    expect(api.sent.at(-1)).toMatchObject({ type: 'setWrite', write: false });
  });

  it('says why Write is disabled', () => {
    const reason = 'This file mixes different line ends.';
    open({ readOnlyText: reason, note: 'Only the first rows are shown.' });
    expect(button('Write').disabled).toBe(true);
    expect(button('Write').title).toBe(reason);
    expect(screen.getByText(reason).closest('.note')).toBeTruthy();
    expect(screen.getByText('Only the first rows are shown.')).toBeTruthy();
  });
});

describe('Table view: selection', () => {
  it('moves with the keys', async () => {
    open();
    expect(document.activeElement).toBe(keyOwner());
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowRight}{ArrowUp}');
    expect(active()).toBe('cell-1-1');
    await userEvent.keyboard('{End}');
    expect(active()).toBe('cell-1-2');
    await userEvent.keyboard('{Home}{PageDown}');
    expect(active()).toBe('cell-23-0');
    await userEvent.keyboard('{PageUp}{Control>}{End}{/Control}');
    expect(active()).toBe('cell-39-2');
    expect(grid().scrollTop).toBeGreaterThan(0);
    await userEvent.keyboard('{Control>}{Home}{/Control}');
    expect(active()).toBe('cell-0-0');
    expect(grid().scrollTop).toBe(0);
  });

  it('selects a block with Shift and by dragging, and copies it', async () => {
    const api = open();
    await userEvent.click(cellAt(1, 0));
    await userEvent.keyboard('{Shift>}{ArrowDown}{ArrowRight}{/Shift}');
    const block = ['cell-1-0', 'cell-1-1', 'cell-2-0', 'cell-2-1'];
    expect(selected()).toEqual(block);
    fireEvent.mouseDown(cellAt(3, 2), { shiftKey: true });
    expect(selected()).toHaveLength(9);

    fireEvent.mouseDown(cellAt(2, 1));
    fireEvent.mouseOver(cellAt(1, 0), { buttons: 1 });
    expect(selected()).toEqual(block);
    fireEvent.mouseUp(window);
    fireEvent.mouseOver(cellAt(5, 0), { buttons: 0 });
    expect(selected()).toEqual(block);

    fireEvent.keyDown(grid(), { key: 'c', metaKey: true });
    expect(api.sent).toEqual([{ type: 'copy', version: 1, from: 1, to: 3, column: 0, columns: 2 }]);
  });

  it('ends dragging when the button went up outside of the window', () => {
    open();
    vi.spyOn(grid(), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 400));
    fireEvent.mouseDown(cellAt(2, 1));
    fireEvent.mouseMove(window, { clientX: 50, clientY: 900, buttons: 1 });
    expect(active()).toBe('cell-3-1');
    fireEvent.mouseMove(window, { clientX: 50, clientY: 900, buttons: 0 });
    fireEvent.mouseMove(window, { clientX: 50, clientY: 900, buttons: 1 });
    expect(active()).toBe('cell-3-1');
  });

  it('selects whole rows and columns', () => {
    const api = open();
    fireEvent.mouseDown(numberAt(2));
    fireEvent.mouseOver(numberAt(3), { buttons: 1 });
    fireEvent.mouseUp(window);
    expect(selected()).toHaveLength(6);
    fireEvent.mouseDown(nameAt(1));
    fireEvent.keyDown(grid(), { key: 'c', ctrlKey: true });
    expect(api.sent).toEqual([
      { type: 'copy', version: 1, from: 0, to: 40, column: 1, columns: 1 },
    ]);
  });

  it('gives the focus back to the table, but not away from another field', async () => {
    open({ write: true });
    act(() => {
      search().focus();
    });
    show({ version: 2, write: true });
    expect(document.activeElement).toBe(search());
    act(() => {
      search().blur();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(keyOwner());
    });
    receive({ type: 'view', view: { kind: 'loading' } });
    show({ version: 3 });
    expect(document.activeElement).toBe(keyOwner());
  });
});

describe('Table view: editing', () => {
  it('edits with a double click, Enter, Tab and Escape', async () => {
    const api = open({ write: true });
    await userEvent.dblClick(cellAt(1, 1));
    expect(editor().value).toBe('name1');
    expect(document.activeElement).toBe(editor());
    await userEvent.keyboard('new{Enter}');
    expect(sentOf(api, 'edit')).toMatchObject([
      { version: 1, edit: { kind: 'setCells', row: 2, column: 1, values: [['new']] } },
    ]);
    expect(active()).toBe('cell-2-1');
    expect(document.activeElement).toBe(keyOwner());
    // Shown at once, before the extension answers.
    expect(cellAt(1, 1).textContent).toBe('new');

    const id = sentOf(api, 'edit')[0]?.id ?? -1;
    show({ version: 2, write: true, editAnswer: done(id) });
    expect(cellAt(1, 1).textContent).toBe('new');
    await userEvent.keyboard('{F2}{End}!{Tab}');
    expect(edits(api).at(-1)).toMatchObject({ row: 3, column: 1, values: [['name2!']] });
    expect(active()).toBe('cell-2-2');
    await userEvent.keyboard('{Enter}zzz{Escape}');
    expect(document.activeElement).toBe(keyOwner());
    expect(edits(api)).toHaveLength(2);
    expect(cellAt(2, 2).textContent).toBe('city2');
  });

  it('starts with the typed character', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('4');
    expect(editor().value).toBe('4');
    await userEvent.keyboard('2{Enter}');
    expect(edits(api)).toEqual([{ kind: 'setCells', row: 1, column: 0, values: [['42']] }]);
  });

  it('leaves each typed key to the browser: AltGr, Option, dead keys', () => {
    open({ write: true });
    for (const init of [
      { key: 'f' },
      { key: '@', altKey: true },
      { key: '€', ctrlKey: true, altKey: true, modifierAltGraph: true },
      { key: 'Dead' },
      { key: 'Process', keyCode: 229 },
    ]) {
      expect(fireEvent.keyDown(keyOwner(), init)).toBe(true); // not prevented
      noEditor();
    }
    fireEvent.input(keyOwner(), { target: { value: '€' } });
    expect(editor().value).toBe('€');
  });

  it('starts with the input of an IME, and ends only after it', () => {
    const api = open({ write: true });
    const field = keyOwner() as HTMLTextAreaElement;
    fireEvent.compositionStart(field);
    // The same field, so the input goes on.
    expect(editor()).toBe(field);
    expect(field.value).toBe('');
    fireEvent.input(field, { target: { value: 'に' } });
    fireEvent.input(field, { target: { value: '日本' } });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    expect(editor().value).toBe('日本');
    expect(active()).toBe('cell-0-0');
    fireEvent.compositionEnd(field);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(edits(api)).toEqual([{ kind: 'setCells', row: 1, column: 0, values: [['日本']] }]);
    expect(active()).toBe('cell-1-0');
  });

  it('refuses the rest of an IME input after the file changed', () => {
    const api = open({ write: true });
    const field = keyOwner() as HTMLTextAreaElement;
    fireEvent.compositionStart(field);
    fireEvent.input(field, { target: { value: '日' } });
    show({ version: 2, write: true });
    sendRows(ROWS, 2);
    fireEvent.input(field, { target: { value: '日本' } });
    noEditor();
    expect(field.value).toBe('');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(edits(api)).toEqual([]);
  });

  it('says the place and the text of the active cell', async () => {
    open({ write: true });
    await userEvent.keyboard('{ArrowDown}{ArrowRight}');
    expect(keyOwner().getAttribute('aria-label')).toBe('name, row 2: name1');
    expect(keyOwner().getAttribute('aria-activedescendant')).toBe('cell-1-1');
    expect(keyOwner().getAttribute('aria-controls')).toBe(grid().id);
  });

  it('edits the cell below a double click', () => {
    open({ write: true });
    // Without a mousedown on it, as when the rows changed between the clicks.
    fireEvent.doubleClick(cellAt(3, 1));
    expect(editor().value).toBe('name3');
    expect(active()).toBe('cell-3-1');
  });

  it('uses the clipboard of the table from the menu of the system too', () => {
    const api = open({ write: true });
    expect(fireEvent.paste(keyOwner())).toBe(false);
    expect(fireEvent.copy(keyOwner())).toBe(false);
    expect(sentOf(api, 'paste')).toHaveLength(1);
  });

  it('saves when the user clicks away', async () => {
    const api = open({ write: true });
    await userEvent.dblClick(cellAt(1, 1));
    await userEvent.keyboard('a');
    await userEvent.click(cellAt(5, 0));
    expect(edits(api)).toEqual([{ kind: 'setCells', row: 2, column: 1, values: [['a']] }]);
    expect(active()).toBe('cell-5-0');
    expect(document.activeElement).toBe(keyOwner());

    await userEvent.keyboard('b');
    await userEvent.click(search());
    expect(screen.queryByLabelText('Cell value')).toBeNull();
    expect(document.activeElement).toBe(search());
  });

  it('empties the whole block with one edit', () => {
    const api = open({ write: true });
    fireEvent.mouseDown(cellAt(1, 1));
    fireEvent.mouseDown(cellAt(2, 2), { shiftKey: true });
    fireEvent.keyDown(grid(), { key: 'Delete' });
    const empty = ['', ''];
    expect(edits(api)).toEqual([{ kind: 'setCells', row: 2, column: 1, values: [empty, empty] }]);
    expect(cellAt(2, 2).textContent).toBe('');
  });

  it('refuses a block that is too large', () => {
    const api = open({ write: true, shownRows: 1_000_000, totalRows: 1_000_000 });
    fireEvent.mouseDown(nameAt(0));
    fireEvent.mouseDown(nameAt(2), { shiftKey: true });
    fireEvent.keyDown(grid(), { key: 'Delete' });
    expect(edits(api)).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('too many cells');
  });

  it('sends the next edit after the answer to the first one', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('a{Enter}b{Enter}');
    fireEvent.keyDown(grid(), { key: 'v', ctrlKey: true });
    expect(api.sent.map(({ type }) => type)).toEqual(['edit']);
    const [first] = sentOf(api, 'edit');
    show({ version: 5, write: true, editAnswer: done(first?.id) });
    const second = sentOf(api, 'edit')[1];
    expect(second).toMatchObject({ version: 5, edit: { row: 2, values: [['b']] } });
    expect(sentOf(api, 'paste')).toEqual([]);
    show({ version: 6, write: true, editAnswer: done(second?.id) });
    expect(sentOf(api, 'paste')).toMatchObject([{ version: 6, row: 3, column: 0 }]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps an open editor while an own edit is done', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('a{Enter}b');
    show({ version: 2, write: true, editAnswer: done(sentOf(api, 'edit')[0]?.id) });
    expect(editor().value).toBe('b');
    expect(document.activeElement).toBe(editor());
  });

  it('goes on waiting when a view comes that is no answer', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('a{Enter}b{Enter}c');
    const id = sentOf(api, 'edit')[0]?.id;
    // For example after a save, or a late answer to an older edit.
    show({ write: true, changes: { count: 1 } });
    show({ write: true, editAnswer: done(id === undefined ? id : id - 1) });
    expect(edits(api)).toHaveLength(1);
    expect(editor().value).toBe('c');
    expect(cellAt(0, 0).textContent).toBe('a');
    expect(cellAt(1, 0).textContent).toBe('b');
    expect(screen.queryByRole('alert')).toBeNull();
    show({ version: 2, write: true, editAnswer: done(id) });
    expect(sentOf(api, 'edit').at(-1)).toMatchObject({ version: 2, edit: { values: [['b']] } });
    expect(editor().value).toBe('c');
  });

  it('sends nothing to other rows when the file changed', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('a{Enter}b{Enter}c');
    const id = sentOf(api, 'edit')[0]?.id;
    show({ version: 2, write: true });
    // The numbers of the rows can be other ones now: only the edit that was sent waits.
    expect(screen.queryByLabelText('Cell value')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(
      'The file changed. Your last input was not applied.',
    );
    expect(document.activeElement).toBe(keyOwner());
    expect(cellAt(0, 0).textContent).toBe('id0');
    sendRows(ROWS, 2);
    // An edit of the new table waits for the answer too, and is sent after a refusal.
    await userEvent.keyboard('{Escape}d{Enter}');
    expect(edits(api)).toHaveLength(1);
    show({ version: 2, write: true, editAnswer: refused(id) });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(edits(api)).toHaveLength(2);
    const last = sentOf(api, 'edit')[1];
    expect(last).toMatchObject({ version: 2, edit: { values: [['d']] } });
    show({ version: 3, write: true, editAnswer: done(last?.id) });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not use a late answer for other rows', async () => {
    const api = open({ write: true });
    fireEvent.contextMenu(numberAt(4));
    await userEvent.click(item('Insert Row Below'));
    show({ version: 3, write: true });
    show({ version: 3, write: true, editAnswer: done(sentOf(api, 'edit')[0]?.id) });
    // Where the new row was meant to be. The answer moves nothing.
    expect(active()).toBe('cell-5-0');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.contextMenu(numberAt(4));
    sendRows(ROWS, 3);
    await userEvent.click(item('Move Row Up'));
    expect(edits(api)).toHaveLength(2);
  });

  it('drops the waiting edits when the extension refused one', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('a{Enter}b{Enter}');
    const id = sentOf(api, 'edit')[0]?.id;
    show({ write: true, editAnswer: refused(id) });
    expect(screen.getByRole('alert').textContent).toBe('Your last input was not applied.');
    expect(cellAt(0, 0).textContent).toBe('id0');
    expect(cellAt(1, 0).textContent).toBe('id1');
    expect(edits(api)).toHaveLength(1);
    await userEvent.keyboard('c{Enter}');
    show({ version: 2, write: true, editAnswer: refused(sentOf(api, 'edit')[1]?.id) });
    expect(screen.getByRole('alert').textContent).toMatch(/^The file changed/);
  });

  it('drops open edits when another view comes', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('a{Enter}');
    receive({ type: 'view', view: { kind: 'loading' } });
    show({ version: 2, write: true });
    expect(screen.getByRole('alert')).toBeTruthy();
    sendRows(ROWS, 2);
    await userEvent.keyboard('{Escape}b{Enter}');
    expect(edits(api)).toHaveLength(2);
  });

  it('asks for the whole text of a cut cell first', async () => {
    const long = 'x'.repeat(1000);
    const row = { row: 1, cells: [cell(long, { isCut: true })] };
    const api = open({ write: true }, [row]);
    await userEvent.dblClick(cellAt(0, 0));
    expect(sentOf(api, 'cell')).toEqual([{ type: 'cell', version: 1, row: 1, column: 0 }]);
    expect(editor().readOnly).toBe(true);
    receive({ type: 'cell', version: 0, row: 1, column: 0, text: 'old' });
    expect(editor().value).toBe(long);
    receive({ type: 'cell', version: 1, row: 1, column: 0, text: `${long}yz` });
    expect(editor().readOnly).toBe(false);
    expect(editor().value).toBe(`${long}yz`);
    await userEvent.keyboard('{Enter}');
    expect(edits(api)).toEqual([]);

    // The user went on: a late text opens nothing.
    fireEvent.mouseDown(cellAt(0, 0));
    await userEvent.keyboard('{Enter}{Enter}');
    receive({ type: 'cell', version: 1, row: 1, column: 0, text: 'late' });
    expect(screen.queryByLabelText('Cell value')).toBeNull();
  });

  it('keeps line breaks, and adds one with Alt+Enter', async () => {
    const api = open({ write: true }, [{ row: 1, cells: [cell('a\r\nb')] }]);
    await userEvent.keyboard('{F2}{Enter}');
    expect(edits(api)).toEqual([]);
    await userEvent.keyboard('{ArrowUp}{F2}');
    editor().setSelectionRange(1, 1);
    fireEvent.keyDown(editor(), { key: 'Enter', altKey: true });
    expect(editor().value).toBe('a\n\nb');
    fireEvent.keyDown(editor(), { key: 'Enter' });
    expect(edits(api)).toEqual([{ kind: 'setCells', row: 1, column: 0, values: [['a\n\nb']] }]);
  });

  it('keeps the editor open during IME input, and keeps undo in it', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('{Enter}');
    fireEvent.keyDown(editor(), { key: 'Enter', isComposing: true });
    expect(editor()).toBeTruthy();
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    fireEvent.keyDown(editor(), { key: 'z', ctrlKey: true });
    fireEvent.keyDown(editor(), { key: 'Y', metaKey: true });
    expect(outside).not.toHaveBeenCalled();
    // Undo in the table belongs to VS Code.
    fireEvent.keyDown(editor(), { key: 'Escape' });
    outside.mockClear();
    fireEvent.keyDown(grid(), { key: 'z', ctrlKey: true });
    expect(outside).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', outside);
    expect(edits(api)).toEqual([]);
  });

  it('gives the text to VS Code before a save', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('a');
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true });
    expect(edits(api)).toHaveLength(1);
    expect(active()).toBe('cell-0-0');
  });

  it('renames a column with a double click and with the menu', async () => {
    const api = open({ write: true });
    await userEvent.dblClick(nameAt(1));
    const field = screen.getByLabelText('Column name');
    expect((field as HTMLTextAreaElement).value).toBe('name');
    await userEvent.keyboard('title{Enter}');
    expect(edits(api)).toEqual([{ kind: 'setCells', row: 0, column: 1, values: [['title']] }]);
    expect(nameAt(1).textContent).toBe('title');
    const header = HEADER.with(1, cell('title'));
    show({ version: 2, write: true, header, editAnswer: done(sentOf(api, 'edit')[0]?.id) });

    fireEvent.contextMenu(nameAt(2));
    await userEvent.click(item('Rename'));
    await userEvent.keyboard('town{Enter}');
    expect(edits(api).at(-1)).toMatchObject({ row: 0, column: 2, values: [['town']] });
  });

  it('has no Rename without a header', async () => {
    const api = open({ write: true, header: undefined });
    await userEvent.dblClick(nameAt(1));
    expect(screen.queryByLabelText('Column name')).toBeNull();
    fireEvent.contextMenu(nameAt(1));
    expect(menuTexts()).toEqual([
      'Copy',
      'Insert Column Left',
      'Insert Column Right',
      'Delete Column',
    ]);
    await userEvent.click(item('Insert Column Left'));
    expect(edits(api)).toEqual([{ kind: 'insertColumn', at: 1, name: '' }]);
  });
});

describe('Table view: rows and columns come and go', () => {
  it('changes rows with the row menu', async () => {
    const api = open({ write: true });
    let version = 1;
    const run = async (place: number, name: string): Promise<void> => {
      fireEvent.contextMenu(numberAt(place));
      await userEvent.click(item(name));
      expect(document.activeElement).toBe(keyOwner());
      const editAnswer = done(sentOf(api, 'edit').at(-1)?.id);
      show({ version: ++version, write: true, editAnswer });
      sendRows(ROWS, version);
    };
    fireEvent.contextMenu(numberAt(4));
    expect(menuTexts()).toEqual([
      'Copy',
      'Insert Row Above',
      'Insert Row Below',
      'Move Row Up',
      'Move Row Down',
      'Delete Row',
    ]);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(keyOwner());

    await run(4, 'Insert Row Above');
    expect(active()).toBe('cell-4-0');
    await run(4, 'Insert Row Below');
    expect(active()).toBe('cell-5-0');
    await run(4, 'Move Row Up');
    expect(active()).toBe('cell-3-0');
    await run(4, 'Move Row Down');
    expect(active()).toBe('cell-5-0');
    await run(4, 'Delete Row');
    expect(edits(api)).toEqual([
      { kind: 'insertRow', at: 5 },
      { kind: 'insertRow', at: 6 },
      { kind: 'moveRow', from: 5, to: 4 },
      { kind: 'moveRow', from: 5, to: 6 },
      { kind: 'deleteRows', from: 5, count: 1 },
    ]);
  });

  it('has Copy and Paste in the menu of a cell, and Copy at the top of a column menu', async () => {
    const api = open({ write: true });
    fireEvent.contextMenu(cellAt(1, 1));
    expect(menuTexts().slice(0, 3)).toEqual(['Copy', 'Paste', 'Insert Row Above']);
    await userEvent.click(item('Paste'));
    expect(api.sent).toMatchObject([{ type: 'paste', version: 1, row: 2, column: 1 }]);
    fireEvent.contextMenu(nameAt(1));
    expect(menuTexts().slice(0, 2)).toEqual(['Copy', 'Rename']);
  });

  it('opens the cell menu with Shift+F10 and moves in it', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('{ArrowDown}{Shift>}{F10}{/Shift}');
    expect(screen.getByRole('menu').getAttribute('aria-label')).toBe('Cell Actions');
    expect(document.activeElement).toBe(item('Copy'));
    await userEvent.keyboard('{ArrowUp}{Enter}');
    expect(edits(api)).toEqual([{ kind: 'deleteRows', from: 2, count: 1 }]);
  });

  it('keeps the order of the changes while rows move', async () => {
    const api = open({ write: true });
    fireEvent.contextMenu(numberAt(4));
    await userEvent.click(item('Move Row Up'));
    // The moved row, at once.
    expect(cellAt(3, 0).textContent).toBe('id4');
    expect(cellAt(4, 0).textContent).toBe('id3');
    await userEvent.keyboard('{Delete}{Control>}c{/Control}');
    expect(api.sent.map(({ type }) => type)).toEqual(['edit']);
    show({ version: 2, write: true, editAnswer: done(sentOf(api, 'edit')[0]?.id) });
    expect(edits(api)[1]).toEqual({ kind: 'setCells', row: 4, column: 0, values: [['']] });
    show({ version: 3, write: true, editAnswer: done(sentOf(api, 'edit')[1]?.id) });
    expect(sentOf(api, 'copy')).toMatchObject([{ version: 3, from: 3, to: 4 }]);
  });

  it('uses the selected block in the toolbar menus', async () => {
    const api = open({ write: true });
    fireEvent.mouseDown(cellAt(1, 0));
    fireEvent.mouseDown(cellAt(2, 1), { shiftKey: true });
    await userEvent.click(button(/Delete/));
    expect(menuTexts()).toEqual(['Delete Rows', 'Delete Columns']);
    await userEvent.click(item('Delete Rows'));
    expect(edits(api)).toEqual([{ kind: 'deleteRows', from: 2, count: 2 }]);
    show({ version: 2, write: true, editAnswer: done(sentOf(api, 'edit')[0]?.id) });
    sendRows(ROWS, 2);

    await userEvent.click(button(/Add/));
    await userEvent.click(item('Insert Column Right'));
    expect(edits(api).at(-1)).toEqual({ kind: 'insertColumn', at: 2, name: 'column' });
    show({
      version: 3,
      write: true,
      columns: 4,
      editAnswer: done(sentOf(api, 'edit').at(-1)?.id),
    });
    expect(active()).toBe('cell-1-2');
  });

  it('keeps one row and one column in the file', () => {
    open({ write: true, header: undefined, shownRows: 1, totalRows: 1, columns: 1 }, [rowAt(0, 0)]);
    fireEvent.contextMenu(numberAt(0));
    expect(item('Delete Row').disabled).toBe(true);
    expect(item('Move Row Up').disabled).toBe(true);
    expect(item('Move Row Down').disabled).toBe(true);
    fireEvent.contextMenu(nameAt(0));
    expect(item('Delete Column').disabled).toBe(true);
  });

  it('adds the first row of a table that has only a header', async () => {
    const api = open({ write: true, shownRows: 0, totalRows: 0 }, []);
    await userEvent.click(button(/Add/));
    await userEvent.click(item('Insert Row Below'));
    expect(edits(api)).toEqual([{ kind: 'insertRow', at: 1 }]);
  });

  it('closes the menu when Write ends or the user clicks away', async () => {
    open({ write: true });
    fireEvent.contextMenu(numberAt(1));
    show();
    expect(screen.queryByRole('menu')).toBeNull();
    show({ write: true });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.contextMenu(numberAt(1));
    await userEvent.click(search());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(search());
  });
});

describe('Table view: search', () => {
  const found = { version: 2, write: true, search: 'me', shownRows: 3 };
  const foundRows = [rowAt(4), rowAt(9), rowAt(20)];

  function openSearch(): FakeApi {
    const api = open({ write: true });
    show(found);
    sendRows(foundRows, 2);
    api.sent.length = 0;
    return api;
  }

  it('waits for the last key, and ignores older answers', async () => {
    const api = open();
    await userEvent.type(search(), 'an');
    expect(sentOf(api, 'search')).toEqual([]);
    await waitFor(() => {
      expect(sentOf(api, 'search')).toMatchObject([{ type: 'search', text: 'an' }]);
    });
    show({ version: 2, search: 'a', shownRows: 2 });
    expect(search().value).toBe('an');
    show({ version: 3, search: 'an', shownRows: 1 });
    show({ version: 4 });
    expect(search().value).toBe('');
  });

  it('marks the match and shows the real row numbers', () => {
    openSearch();
    expect(numberAt(1).textContent).toBe('10');
    expect(cellAt(1, 1).querySelector('mark')?.textContent).toBe('me');
    expect(cellAt(1, 1).textContent).toBe('name9');
    expect(cellAt(1, 0).querySelector('mark')).toBeNull();
  });

  it('changes only one row, and says why', () => {
    const api = openSearch();
    fireEvent.mouseDown(cellAt(1, 0));
    fireEvent.mouseDown(cellAt(2, 1), { shiftKey: true });
    fireEvent.keyDown(grid(), { key: 'Delete' });
    fireEvent.keyDown(grid(), { key: 'v', ctrlKey: true });
    expect(api.sent).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe(
      'End the search to change more than one row.',
    );
    fireEvent.mouseDown(cellAt(1, 1));
    fireEvent.keyDown(grid(), { key: 'v', ctrlKey: true });
    expect(api.sent).toMatchObject([{ type: 'paste', version: 2, row: 10, column: 1 }]);
    show({ ...found, editAnswer: refused(sentOf(api, 'paste')[0]?.id) });
    fireEvent.keyDown(grid(), { key: 'Delete' });
    expect(edits(api)).toEqual([{ kind: 'setCells', row: 10, column: 1, values: [['']] }]);
  });

  it('stays on the next row when the changed row is not found any more', async () => {
    const api = openSearch();
    fireEvent.mouseDown(cellAt(0, 1));
    await userEvent.keyboard('x{Enter}y');
    const editAnswer = done(sentOf(api, 'edit')[0]?.id);
    show({ ...found, version: 3, shownRows: 2, editAnswer });
    sendRows([rowAt(9), rowAt(20)], 3);
    expect(active()).toBe('cell-0-1');
    expect(editor().value).toBe('y');
    expect(editor().style.top).toBe('0px');
    await userEvent.keyboard('{Enter}');
    expect(edits(api).at(-1)).toMatchObject({ row: 10, values: [['y']] });
    expect(active()).toBe('cell-1-1');
  });

  it('disables insert and move of rows', () => {
    openSearch();
    fireEvent.contextMenu(numberAt(1));
    expect(item('Delete Row').disabled).toBe(false);
    fireEvent.keyDown(item('Delete Row'), { key: 'Escape' });
    fireEvent.mouseDown(numberAt(1));
    fireEvent.mouseDown(numberAt(2), { shiftKey: true });
    fireEvent.contextMenu(numberAt(1));
    expect(item('Copy').disabled).toBe(false);
    expect(item('Delete Rows').disabled).toBe(true);
    expect(item('Delete Rows').title).toBe('End the search to change more than one row.');
    fireEvent.keyDown(item('Delete Rows'), { key: 'Escape' });
    fireEvent.mouseDown(cellAt(1, 0));
    fireEvent.mouseDown(cellAt(2, 0), { shiftKey: true });
    fireEvent.contextMenu(cellAt(1, 0));
    expect(item('Paste').title).toBe('End the search to change more than one row.');
    fireEvent.keyDown(item('Paste'), { key: 'Escape' });
    fireEvent.mouseDown(cellAt(1, 0));
    fireEvent.contextMenu(numberAt(1));
    for (const name of ['Insert Row Above', 'Insert Row Below', 'Move Row Up', 'Move Row Down']) {
      expect(item(name).disabled).toBe(true);
      expect(item(name).title).toBe('End the search to insert or move rows.');
    }
    expect(item('Delete Row').disabled).toBe(false);
    expect(document.activeElement).toBe(item('Copy'));
  });

  it.each(['x', '{Delete}', '{Control>}v{/Control}', '{Enter}'])(
    'changes no old row while the new rows are on their way: %s',
    async (keys) => {
      const api = openSearch();
      show({ ...found, version: 3 });
      // The user chose this row, but it is still the one from before the change.
      await userEvent.keyboard(`{ArrowDown}${keys}`);
      noEditor();
      expect(edits(api)).toEqual([]);
      expect(sentOf(api, 'paste')).toEqual([]);
      expect(screen.getByRole('alert').textContent).toBe('Your last input was not applied.');
    },
  );

  it.each(['x', '{Delete}', '{Control>}v{/Control}'])(
    'changes no row out of view after the file changed: %s',
    async (keys) => {
      const large = { write: true, shownRows: 5000, totalRows: 5000 };
      const api = open(large);
      await userEvent.click(cellAt(5, 1));
      grid().scrollTop = 1000 * 24;
      fireEvent.scroll(grid());
      show({ ...large, version: 2 });
      await userEvent.keyboard(keys);
      noEditor();
      expect(edits(api)).toEqual([]);
      expect(sentOf(api, 'paste')).toEqual([]);
      expect(screen.getByRole('alert').textContent).toBe('Your last input was not applied.');
    },
  );

  it('stays on the found row when the search ends', () => {
    openSearch();
    fireEvent.mouseDown(cellAt(2, 1));
    show({ version: 3, write: true });
    expect(active()).toBe('cell-20-1');
  });
});

describe('Table view: typing while the table changes', () => {
  const NOTE = 'The file changed. Your last input was not applied.';
  const note = (): string | undefined => screen.queryByRole('alert')?.textContent;
  const answer = (api: FakeApi, extra: Partial<ReadyTableView>, index = -1): void => {
    show({ write: true, editAnswer: done(sentOf(api, 'edit').at(index)?.id), ...extra });
  };
  /** A program added a row at the top. */
  const moved = [rowAt(900, 1), ...ROWS.map((_, place) => rowAt(place, place + 2))];

  it.each(['{Enter}', '{Tab}', '{Delete}', '{Control>}v{/Control}', '{Backspace}x'])(
    'gives the rest of the typing to no other row: %s',
    async (keys) => {
      const api = open({ write: true });
      await userEvent.click(cellAt(5, 1));
      await userEvent.keyboard('he');
      show({ version: 2, write: true, shownRows: 41, totalRows: 41 });
      await userEvent.keyboard('l');
      sendRows(moved, 2);
      await userEvent.keyboard(`lo${keys}`);
      noEditor();
      expect(edits(api)).toEqual([]);
      expect(sentOf(api, 'paste')).toEqual([]);
      expect(note()).toBe(NOTE);
      expect(document.activeElement).toBe(keyOwner());
      expect((keyOwner() as HTMLTextAreaElement).value).toBe('');
    },
  );

  it.each(['{ArrowDown}', '{Escape}', '{F2}', 'click'])('goes on after %s', async (action) => {
    open({ write: true });
    await userEvent.keyboard('he');
    show({ version: 2, write: true });
    sendRows(ROWS, 2);
    if (action === 'click') {
      await userEvent.click(cellAt(3, 1));
    } else {
      await userEvent.keyboard(action);
    }
    await userEvent.keyboard('x');
    expect(editor().value).toBe('x');
  });

  it('keeps the editor when a search answer comes, and shows the list after it', async () => {
    const api = open({ write: true });
    await userEvent.type(search(), 'me');
    await waitFor(() => {
      expect(sentOf(api, 'search')).toHaveLength(1);
    });
    await userEvent.click(cellAt(5, 2));
    await userEvent.keyboard('he');
    const found = { version: 2, write: true, search: 'me', shownRows: 3 };
    show({ ...found, sameContent: true });
    await userEvent.keyboard('llo');
    expect(editor().value).toBe('hello');
    await userEvent.keyboard('{Enter}');
    expect(edits(api)).toEqual([{ kind: 'setCells', row: 6, column: 2, values: [['hello']] }]);
    expect(sentOf(api, 'edit')[0]?.version).toBe(2);
    expect(find('.totals').textContent).toContain('3 of 40 rows');
    // The next cell is another one than the user saw.
    sendRows([rowAt(4), rowAt(9), rowAt(20)], 2);
    await userEvent.keyboard('x{Enter}');
    expect(edits(api)).toHaveLength(1);
    expect(note()).toBeTruthy();
  });

  it('sends a waiting search only after the typing', async () => {
    const api = open({ write: true });
    await userEvent.type(search(), 'me');
    await userEvent.click(cellAt(5, 2));
    await userEvent.keyboard('hello');
    await act(() => new Promise((resolve) => setTimeout(resolve, 260)));
    expect(sentOf(api, 'search')).toEqual([]);
    await userEvent.keyboard('{Enter}');
    expect(sentOf(api, 'search')).toEqual([]);
    answer(api, { version: 2 });
    expect(sentOf(api, 'search')).toMatchObject([{ type: 'search', text: 'me' }]);
    expect(search().value).toBe('me');
  });

  it('goes on when the extension could not do the search', async () => {
    const api = open({ write: true });
    await userEvent.type(search(), 'me');
    await waitFor(() => {
      expect(sentOf(api, 'search')).toHaveLength(1);
    });
    await userEvent.click(cellAt(5, 2));
    await userEvent.keyboard('a{Enter}');
    // The search is on its way: the version of the edit would be wrong.
    expect(edits(api)).toEqual([]);
    // Only a new view, for example after a save.
    show({ write: true });
    expect(edits(api)).toEqual([]);
    expect(search().value).toBe('me');
    show({ write: true, requestAnswer: sentOf(api, 'search')[0]?.id ?? -1 });
    expect(edits(api)).toHaveLength(1);
    expect(search().value).toBe('');
  });

  it('stays on the cell that the user clicked after Delete Row', async () => {
    const api = open({ write: true });
    fireEvent.contextMenu(numberAt(3));
    await userEvent.click(item('Delete Row'));
    expect(active()).toBe('cell-3-0');
    await userEvent.click(cellAt(10, 2));
    expect(cellAt(10, 2).textContent).toBe('city11');
    answer(api, { version: 2, shownRows: 39, totalRows: 39 });
    expect(active()).toBe('cell-10-2');
    await userEvent.keyboard('X{Enter}');
    expect(edits(api).at(-1)).toMatchObject({ row: 11, column: 2, values: [['X']] });
  });

  it.each([
    ['{Enter}', { row: 5, column: 0, values: [['abc']] }],
    ['{Tab}', { row: 5, column: 0, values: [['abc']] }],
    ['{Backspace}{Enter}', { row: 5, column: 0, values: [['ab']] }],
  ])('types into a new row before it is there: %s', async (keys, wanted) => {
    const api = open({ write: true });
    fireEvent.contextMenu(numberAt(3));
    await userEvent.click(item('Insert Row Below'));
    await userEvent.keyboard('a');
    answer(api, { version: 2, shownRows: 41, totalRows: 41 });
    await userEvent.keyboard(`bc${keys}`);
    expect(edits(api)[1]).toMatchObject(wanted);
    expect(cellAt(5, 0).textContent).toBe('id4');
  });

  it('keeps all cells of fast typing while the insert is slow', async () => {
    const api = open({ write: true });
    fireEvent.contextMenu(numberAt(3));
    await userEvent.click(item('Insert Row Below'));
    await userEvent.keyboard('a{Tab}b{Tab}c');
    expect(edits(api)).toHaveLength(1);
    for (const version of [2, 3]) {
      answer(api, { version, shownRows: 41, totalRows: 41 });
    }
    expect(editor().value).toBe('c');
    await userEvent.keyboard('{Enter}');
    answer(api, { version: 4, shownRows: 41, totalRows: 41 });
    expect(edits(api).slice(1)).toMatchObject([
      { row: 5, column: 0, values: [['a']] },
      { row: 5, column: 1, values: [['b']] },
      { row: 5, column: 2, values: [['c']] },
    ]);
    expect(note()).toBeUndefined();
  });

  it('changes nothing in another row when the insert was refused', async () => {
    const api = open({ write: true });
    fireEvent.contextMenu(numberAt(3));
    await userEvent.click(item('Insert Row Below'));
    await userEvent.keyboard('ab');
    show({ write: true, editAnswer: refused(sentOf(api, 'edit')[0]?.id) });
    await userEvent.keyboard('c{Enter}');
    expect(edits(api)).toHaveLength(1);
    expect(note()).toBe('Your last input was not applied.');
    expect(cellAt(4, 0).textContent).toBe('id4');
  });

  it('keeps the editor when the own paste is done', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('{Control>}v{/Control}{ArrowDown}he');
    const [paste] = sentOf(api, 'paste');
    expect(paste).toMatchObject({ version: 1, row: 1, column: 0 });
    show({ version: 2, write: true, editAnswer: done(paste?.id) });
    sendRows(ROWS, 2);
    await userEvent.keyboard('llo{Enter}');
    expect(edits(api)).toEqual([{ kind: 'setCells', row: 2, column: 0, values: [['hello']] }]);
    expect(note()).toBeUndefined();
  });

  it('keeps the editor and says it when nothing was pasted', async () => {
    const api = open({ write: true });
    await userEvent.keyboard('{Control>}v{/Control}{ArrowDown}');
    show({ write: true, editAnswer: refused(sentOf(api, 'paste')[0]?.id) });
    expect(note()).toBe('Your last input was not applied.');
  });

  it('keeps the order of edits in a search', async () => {
    const api = open({ write: true });
    const found = { write: true, search: 'me' };
    show({ ...found, version: 2, shownRows: 3 });
    sendRows([rowAt(4), rowAt(9), rowAt(20)], 2);
    fireEvent.mouseDown(cellAt(0, 1));
    await userEvent.keyboard('x{Enter}');
    answer(api, { ...found, version: 3, shownRows: 2 });
    await userEvent.keyboard('y{Enter}');
    expect(edits(api)[1]).toMatchObject({ row: 10, values: [['y']] });
    expect(note()).toBeUndefined();
  });

  describe('with a cut cell', () => {
    const long = 'x'.repeat(1000);
    const cutRow = [{ row: 1, cells: [cell(long, { isCut: true }), cell('n'), cell('c')] }];
    const text = { type: 'cell', version: 1, row: 1, column: 0, text: `${long}end` } as const;

    it('types into no other cell, and says it', async () => {
      const api = open({ write: true }, cutRow);
      await userEvent.keyboard('{F2}{End}!{Enter}');
      receive(text);
      noEditor();
      expect(edits(api)).toEqual([]);
      expect(note()).toBe('Your last input was not applied.');
    });

    it.each([
      ['Escape', () => userEvent.keyboard('{Escape}')],
      ['another field', () => userEvent.click(search())],
      ['another cell', () => userEvent.click(cellAt(0, 1))],
      [
        'Write off',
        () => {
          show();
          show({ write: true });
          return Promise.resolve();
        },
      ],
    ])('opens nothing after %s', async (_, leave) => {
      const api = open({ write: true }, cutRow);
      await userEvent.keyboard('{F2}');
      expect(editor().readOnly).toBe(true);
      await leave();
      const focused = document.activeElement;
      receive(text);
      noEditor();
      expect(document.activeElement).toBe(focused);
      expect(edits(api)).toEqual([]);
    });
  });

  it('waits for the answer to the newest search', async () => {
    const api = open({ write: true });
    for (const text of ['m', 'e']) {
      await userEvent.type(search(), text);
      const count = sentOf(api, 'search').length;
      await waitFor(() => {
        expect(sentOf(api, 'search')).toHaveLength(count + 1);
      });
    }
    const [first = -1, second = -1] = sentOf(api, 'search').map(({ id }) => id);
    const found = { write: true, sameContent: true, shownRows: 3 } as const;
    show({ ...found, version: 2, search: 'm', requestAnswer: first });
    expect(search().value).toBe('me');
    await userEvent.click(cellAt(0, 0));
    await userEvent.keyboard('{Delete}');
    expect(edits(api)).toEqual([]);
    show({ ...found, version: 3, search: 'me', requestAnswer: second });
    sendRows([rowAt(4), rowAt(9), rowAt(20)], 3);
    expect(search().value).toBe('me');
    // Nothing waits any more.
    await userEvent.keyboard('{Escape}{Delete}');
    show({ ...found, version: 3, search: 'me' });
    expect(edits(api).at(-1)).toMatchObject({ kind: 'setCells', row: 5 });
  });

  describe('when an editor closes', () => {
    const long = 'x'.repeat(1000);
    const cutRow = { row: 1, cells: [cell(long, { isCut: true }), cell('n'), cell('c')] };

    interface Shown {
      version: number;
      search: string;
    }

    /** Answers everything like the extension, until the view asks for nothing more. */
    function answerAll(api: FakeApi, last: Shown): void {
      // Each answer can make the view send more.
      for (let message = api.sent.shift(); message; message = api.sent.shift()) {
        if (message.type === 'search') {
          last.search = message.text;
          last.version++;
          const extra = { requestAnswer: message.id, sameContent: true } as const;
          show({ write: true, ...last, ...extra });
        } else if (message.type === 'edit') {
          last.version++;
          show({ write: true, ...last, editAnswer: done(message.id) });
        } else if (message.type === 'setWrite') {
          show({ ...last, write: message.write, requestAnswer: message.id });
        } else if (message.type === 'rows') {
          sendRows(ROWS, last.version);
        }
      }
    }

    const ways: [string, (api: FakeApi, last: Shown) => unknown][] = [
      ['Enter', () => userEvent.keyboard('{Enter}')],
      ['Tab', () => userEvent.keyboard('{Tab}')],
      ['Escape', () => userEvent.keyboard('{Escape}')],
      ['a save', () => userEvent.keyboard('{Control>}s{/Control}')],
      ['a click on a cell', () => userEvent.click(cellAt(2, 1))],
      ['a mousedown without a new focus', () => fireEvent.mouseDown(cellAt(2, 1))],
      ['a click on a row number', () => userEvent.click(numberAt(2))],
      ['a click on a column name', () => userEvent.click(nameAt(1))],
      ['another field', () => userEvent.click(search())],
      ['a typed key', () => userEvent.keyboard('q')],
      ['Read-only', () => userEvent.click(button('Read-only'))],
      [
        'a change from outside',
        (_, last) => {
          last.version++;
          show({ write: true, ...last });
        },
      ],
      [
        'loading',
        (_, last) => {
          receive({ type: 'view', view: { kind: 'loading' } });
          last.version++;
          show({ write: true, ...last });
        },
      ],
    ];
    const kinds = ['a waiting editor', 'typed text'] as const;
    const times = ['before it is sent', 'when it is sent', 'when the answer is there'] as const;
    const cases = ways.flatMap(([name, close]) =>
      kinds.flatMap((kind) => times.map((time) => [name, kind, time, close] as const)),
    );

    it.each(cases)('sends the next edit: %s, %s, search %s', async (name, kind, time, close) => {
      const api = open({ write: true }, [cutRow, ...ROWS.slice(1)]);
      const last = { version: 1, search: '' };
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const wait = (): void => {
        act(() => {
          vi.advanceTimersByTime(300);
        });
      };
      try {
        fireEvent.input(search(), { target: { value: 'me' } });
        if (time !== 'before it is sent') {
          wait();
          expect(sentOf(api, 'search')).toHaveLength(1);
        }
        act(() => {
          keyOwner().focus();
        });
        if (kind === 'typed text') {
          fireEvent.input(keyOwner(), { target: { value: 'typed' } });
        } else {
          fireEvent.keyDown(keyOwner(), { key: 'F2' });
          expect(editor().readOnly).toBe(true);
        }
        wait();
        if (time === 'when the answer is there') {
          last.version = 2;
          last.search = 'me';
          const requestAnswer = sentOf(api, 'search')[0]?.id ?? -1;
          show({ write: true, ...last, sameContent: true, requestAnswer });
          // Typed text is safe. An editor without its text has nothing to protect.
          expect(screen.queryByLabelText('Cell value') === null).toBe(kind !== 'typed text');
        }
      } finally {
        vi.useRealTimers();
      }
      await close(api, last);
      answerAll(api, last);
      if (button('Write').getAttribute('aria-pressed') === 'false') {
        show({ write: true, ...last });
      }
      act(() => {
        keyOwner().focus();
      });
      await userEvent.keyboard('{Escape}');
      answerAll(api, last);
      expect(last.search).toBe(name === 'loading' && time === 'before it is sent' ? '' : 'me');
      fireEvent.mouseDown(cellAt(5, 1));
      sendRows(ROWS, last.version);
      await userEvent.keyboard('{Delete}');
      expect(sentOf(api, 'edit')).toMatchObject([
        {
          version: last.version,
          edit: { kind: 'setCells', row: 6, column: 1, values: [['']] },
        },
      ]);
    });

    it.each(['click', 'key'])(
      'shows the found rows and cancels an editor without text: %s',
      async (how) => {
        const api = open({ write: true }, [cutRow, ...ROWS.slice(1)]);
        await userEvent.type(search(), 'me');
        await waitFor(() => {
          expect(sentOf(api, 'search')).toHaveLength(1);
        });
        act(() => {
          keyOwner().focus();
        });
        await userEvent.keyboard('{F2}');
        const found = { version: 2, write: true, search: 'me', shownRows: 3 };
        const requestAnswer = sentOf(api, 'search')[0]?.id ?? -1;
        show({ ...found, sameContent: true, requestAnswer });
        noEditor();
        expect(find('.totals').textContent).toContain('3 of 40 rows');
        expect(sentOf(api, 'rows').at(-1)).toMatchObject({ version: 2, from: 0 });
        sendRows([rowAt(4), rowAt(9), rowAt(20)], 2);
        if (how === 'click') {
          await userEvent.click(cellAt(2, 1));
        } else {
          // The first cell is another one than the user edited.
          await userEvent.keyboard('q');
          noEditor();
          expect(note()).toBe('Your last input was not applied.');
          await userEvent.keyboard('{ArrowDown}');
        }
        await userEvent.keyboard('{Delete}');
        expect(sentOf(api, 'edit')).toMatchObject([
          { version: 2, edit: { row: how === 'click' ? 21 : 10 } },
        ]);
      },
    );
  });

  it('keeps undo of the search field in it', () => {
    open({ write: true });
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    fireEvent.keyDown(search(), { key: 'z', ctrlKey: true });
    fireEvent.keyDown(search(), { key: 'Y', metaKey: true });
    expect(outside).not.toHaveBeenCalled();
    window.removeEventListener('keydown', outside);
  });
});
