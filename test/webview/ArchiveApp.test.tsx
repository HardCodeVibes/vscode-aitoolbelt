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
    title?: string;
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
      title={props.title}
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

import type {
  ArchiveFromWebview,
  ArchiveView,
  ReadyArchiveView,
} from '../../src/archives/protocol';
import type { Mark, Row } from '../../src/archives/types';
import { App } from '../../src/webview/archive/App';
import type { VsCodeApi } from '../../src/webview/vscodeApi';

type FakeApi = VsCodeApi<ArchiveFromWebview, unknown> & { sent: ArchiveFromWebview[] };

function fakeApi(): FakeApi {
  const sent: ArchiveFromWebview[] = [];
  return {
    sent,
    postMessage: (message) => {
      sent.push(message);
    },
    getState: () => undefined,
    setState: () => {
      throw new Error('The view must not store anything.');
    },
  };
}

function receive(view: ArchiveView): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'view', view } }));
  });
}

function row(path: string, extra: Partial<Row> = {}): Row {
  const cut = path.lastIndexOf('/');
  return {
    path,
    name: path.slice(cut + 1),
    parent: path.slice(0, Math.max(cut, 0)),
    folder: false,
    mark: undefined,
    ...extra,
  };
}

const ROWS: Row[] = [
  row('src', { folder: true }),
  row('a.txt', { size: 4310, modified: new Date(2026, 11, 15, 14, 20).getTime() }),
  row('b.txt'),
  row('c.txt'),
];

function ready(extra: Partial<ReadyArchiveView> = {}): ReadyArchiveView {
  return {
    kind: 'ready',
    fileName: 'release.zip',
    typeLabel: 'ZIP',
    folder: '',
    search: '',
    rows: ROWS,
    fileCount: 16,
    totalSize: 392_000,
    changeCount: 0,
    write: false,
    ...extra,
  };
}

function open(extra: Partial<ReadyArchiveView> = {}): FakeApi {
  const api = fakeApi();
  render(<App api={api} />);
  receive(ready(extra));
  api.sent.length = 0;
  return api;
}

function rowOf(name: string): HTMLElement {
  return screen.getByText(name).closest('[role="row"]') as HTMLElement;
}

function find(selector: string): HTMLElement {
  return document.querySelector(selector) as HTMLElement;
}

function selected(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[aria-selected="true"] .label')].map(
    (item) => item.textContent,
  );
}

function button(name: string | RegExp): HTMLButtonElement {
  return screen.getByRole('button', { name });
}

/** For the buttons of vscode-elements. */
function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute('aria-disabled') === 'true';
}

function field(name: string): HTMLInputElement {
  return screen.getByLabelText(name);
}

function focusedName(): string | undefined {
  return document.activeElement?.querySelector('.label')?.textContent;
}

afterEach(() => {
  cleanup();
});

describe('Archive view', () => {
  it('asks for the view and shows loading, error and wrong data', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    expect(api.sent).toEqual([{ type: 'ready' }]);
    expect(screen.getByText('Loading archive...')).toBeTruthy();
    receive({ kind: 'loading', percent: 41.6 });
    expect(screen.getByRole('main').textContent).toBe('Loading archive... 42%');
    // Screen readers do not read each step.
    expect(screen.getByRole('status').textContent).toBe('Loading archive...');
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: null }));
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'other' } }));
    });
    receive({ kind: 'error', message: 'This is not an archive.' });
    expect(screen.getByRole('alert').textContent).toContain('This is not an archive.');
    await userEvent.click(button('Try Again'));
    expect(api.sent.at(-1)).toEqual({ type: 'retry' });
  });

  it('names each button of the toolbar with a tooltip, because narrow windows show only icons', async () => {
    open({ write: true });
    await userEvent.click(rowOf('a.txt'));
    for (const name of ['Add...', 'Delete', 'Extract 1 Item...', 'Read-only', 'Write']) {
      const item = within(find('.toolbar')).getByRole('button', { name });
      expect(item.querySelector('.text')?.textContent, name).toBe(name);
      expect(item.closest('[title]'), name).not.toBeNull();
    }
  });

  it('shows the rows, the totals and the note', () => {
    open({ changeCount: 1, note: 'The file changed on disk.' });
    expect(rowOf('a.txt').textContent).toContain('4.2 KB');
    expect(rowOf('a.txt').textContent).toContain('2026-12-15 14:20');
    expect(screen.getByText('ZIP · 16 files · 382.8 KB')).toBeTruthy();
    expect(screen.getByText('1 unsaved change')).toBeTruthy();
    expect(screen.getByText('The file changed on disk.')).toBeTruthy();
    receive(ready({ changeCount: 2, fileCount: 1 }));
    expect(screen.getByText('2 unsaved changes')).toBeTruthy();
    expect(screen.getByText('ZIP · 1 file · 382.8 KB')).toBeTruthy();
  });

  it('shows Add and Delete only in Write mode', async () => {
    const api = open();
    await userEvent.click(rowOf('a.txt'));
    expect(screen.queryByRole('button', { name: /Add/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    await userEvent.click(button('Write'));
    expect(api.sent).toEqual([{ type: 'setWrite', write: true }]);
    // The extension decides.
    expect(button('Write').getAttribute('aria-pressed')).toBe('false');

    receive(ready({ write: true }));
    expect(button('Write').getAttribute('aria-pressed')).toBe('true');
    expect(button(/Add/)).toBeTruthy();
    await userEvent.click(find('.toolbar .delete'));
    expect(api.sent.at(-1)).toEqual({ type: 'delete', paths: ['a.txt'] });
    await userEvent.click(button('Read-only'));
    expect(api.sent.at(-1)).toEqual({ type: 'setWrite', write: false });
  });

  it('opens the Add menu with keys', async () => {
    const api = open({ write: true });
    await userEvent.click(button(/Add/));
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Add Files...' }));
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Add Folder...' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button(/Add/));

    // The key that opens the menu must not start its first entry.
    await userEvent.keyboard('{Enter}');
    expect(api.sent).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Add Files...' }));
    await userEvent.keyboard('{Enter}');
    expect(api.sent).toEqual([{ type: 'addFiles' }]);
    await userEvent.keyboard('{Enter}{ArrowUp}{Enter}');
    expect(api.sent.at(-1)).toEqual({ type: 'addFolder' });
  });

  it('disables Write with a reason', () => {
    open({ readOnlyReason: 'format', typeLabel: 'RAR' });
    expect(button('Write').disabled).toBe(true);
    expect(button('Write').title).toBe('7-Zip cannot write RAR files.');
    expect(screen.getByRole('status').textContent).toBe(
      'RAR files are always read-only. You can extract files, but not add or delete them.',
    );
    receive(ready({ readOnlyReason: 'hardLinks' }));
    expect(button('Write').title).toMatch(/hard links/);
  });

  it('changes the extract button', async () => {
    const api = open();
    await userEvent.click(button('Extract All...'));
    expect(api.sent.at(-1)).toEqual({ type: 'extract', paths: [] });
    fireEvent.click(rowOf('b.txt'));
    expect(button('Extract 1 Item...')).toBeTruthy();
    fireEvent.click(rowOf('src'), { ctrlKey: true });
    await userEvent.click(button('Extract 2 Items...'));
    expect(api.sent.at(-1)).toEqual({ type: 'extract', paths: ['src', 'b.txt'] });
  });

  it('opens folders with double click and Enter', async () => {
    const api = open();
    await userEvent.dblClick(rowOf('src'));
    expect(api.sent).toEqual([{ type: 'openFolder', path: 'src' }]);
    await userEvent.keyboard('{Enter}');
    expect(api.sent).toHaveLength(2);
    expect(api.sent[1]).toEqual(api.sent[0]);
  });

  it('opens files with double click and Enter, but no deleted ones', async () => {
    const api = open({ rows: [row('a.txt'), row('d/b.txt', { mark: 'D' })], write: true });
    await userEvent.dblClick(rowOf('a.txt'));
    expect(api.sent).toEqual([{ type: 'openFile', path: 'a.txt' }]);
    await userEvent.keyboard('{Enter}');
    expect(api.sent).toHaveLength(2);
    expect(api.sent[1]).toEqual(api.sent[0]);
    await userEvent.dblClick(rowOf('b.txt'));
    await userEvent.keyboard('{Enter}');
    expect(api.sent).toHaveLength(2);
  });

  it('goes up with Backspace', () => {
    const api = open({ folder: 'src/lib', rows: [row('src/lib/x.ts')] });
    fireEvent.keyDown(rowOf('x.ts'), { key: 'Backspace' });
    expect(api.sent).toEqual([{ type: 'openFolder', path: 'src' }]);
    receive(ready());
    fireEvent.keyDown(rowOf('a.txt'), { key: 'Backspace' });
    receive(ready({ folder: 'src', search: 'x', rows: [row('src/x.ts')] }));
    fireEvent.keyDown(rowOf('x.ts'), { key: 'Backspace' });
    expect(api.sent).toHaveLength(1);
  });

  it('keeps the keyboard focus from folder to folder', async () => {
    const api = open({ folder: 'src', rows: [row('src/lib', { folder: true }), row('src/z')] });
    await userEvent.click(rowOf('lib'));
    receive(ready({ folder: 'src/lib', rows: [] }));
    expect(screen.getByText('This folder is empty.')).toBeTruthy();
    await userEvent.keyboard('{Backspace}');
    expect(api.sent.at(-1)).toEqual({ type: 'openFolder', path: 'src' });
    // Back in the parent folder: the focus is on the folder that was open.
    receive(ready({ folder: 'src', rows: [row('src/aa', { folder: true }), row('src/lib')] }));
    expect(focusedName()).toBe('lib');
    expect(selected()).toEqual([]);
  });

  it('selects with Ctrl, Shift and Ctrl+A', () => {
    open();
    fireEvent.click(rowOf('src'));
    fireEvent.click(rowOf('b.txt'), { ctrlKey: true });
    expect(selected()).toEqual(['src', 'b.txt']);
    fireEvent.click(rowOf('b.txt'), { metaKey: true });
    expect(selected()).toEqual(['src']);
    fireEvent.click(rowOf('a.txt'));
    fireEvent.click(rowOf('c.txt'), { shiftKey: true });
    expect(selected()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    fireEvent.click(rowOf('src'), { shiftKey: true });
    expect(selected()).toEqual(['src', 'a.txt']);
    fireEvent.keyDown(rowOf('src'), { key: 'a', ctrlKey: true });
    expect(selected()).toHaveLength(4);
    fireEvent.click(find('.list'));
    expect(selected()).toEqual([]);
  });

  it('moves and selects with keys', async () => {
    open();
    await userEvent.click(rowOf('src'));
    await userEvent.keyboard('{ArrowDown}');
    expect(focusedName()).toBe('a.txt');
    expect(selected()).toEqual(['src']);
    await userEvent.keyboard(' ');
    expect(selected()).toEqual(['src', 'a.txt']);
    await userEvent.keyboard('{Shift>}{End}{/Shift}');
    expect(selected()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    await userEvent.keyboard('{ArrowDown}{Home}{Escape}');
    expect(focusedName()).toBe('src');
    expect(selected()).toEqual([]);
    expect(document.querySelectorAll('.list [role="row"][tabindex="0"]')).toHaveLength(1);
  });

  it('deletes with the Delete key only in Write mode', () => {
    const api = open();
    fireEvent.keyDown(rowOf('src'), { key: 'Delete' });
    expect(api.sent).toEqual([]);
    receive(ready({ write: true }));
    fireEvent.keyDown(rowOf('src'), { key: 'Delete' });
    expect(api.sent.at(-1)).toEqual({ type: 'delete', paths: ['src'] });
    fireEvent.click(rowOf('a.txt'));
    fireEvent.click(rowOf('b.txt'), { ctrlKey: true });
    fireEvent.keyDown(rowOf('b.txt'), { key: 'Delete' });
    expect(api.sent.at(-1)).toEqual({ type: 'delete', paths: ['a.txt', 'b.txt'] });
  });

  it('shows Restore only on deleted rows, and no Extract there', async () => {
    const rows = [row('a.txt'), row('old.ts', { mark: 'D' })];
    const api = open({ write: true, rows });
    const actions = (name: string): (string | null)[] =>
      within(rowOf(name))
        .getAllByRole('button')
        .map((item) => item.getAttribute('aria-label'));
    expect(actions('a.txt')).toEqual(['Extract', 'Delete']);
    expect(actions('old.ts')).toEqual(['Restore']);

    await userEvent.click(within(rowOf('old.ts')).getByRole('button'));
    await userEvent.click(within(rowOf('a.txt')).getByRole('button', { name: 'Extract' }));
    await userEvent.click(within(rowOf('a.txt')).getByRole('button', { name: 'Delete' }));
    expect(api.sent).toEqual([
      { type: 'restore', paths: ['old.ts'] },
      { type: 'extract', paths: ['a.txt'] },
      { type: 'delete', paths: ['a.txt'] },
    ]);
    // A deleted row in the selection is not extracted and not deleted again.
    fireEvent.keyDown(rowOf('a.txt'), { key: 'a', ctrlKey: true });
    await userEvent.click(button('Extract 1 Item...'));
    expect(api.sent.at(-1)).toEqual({ type: 'extract', paths: ['a.txt'] });
    fireEvent.click(rowOf('old.ts'));
    // Not "all": the user selected something.
    expect(isDisabled(find('.toolbar .extract'))).toBe(true);
    // The disabled button gets no mouse events, so the title is around it.
    expect(screen.getByTitle('Deleted items cannot be extracted.').contains(find('.extract'))).toBe(
      true,
    );
    expect(find('.toolbar .extract').title).toBe('');
    expect(find('.toolbar .delete')).toBeNull();
    fireEvent.keyDown(rowOf('old.ts'), { key: 'Delete' });
    expect(api.sent).toHaveLength(4);
  });

  it('shows the path bar parts', async () => {
    const api = open({ folder: 'src/lib', rows: [] });
    const bar = screen.getByRole('navigation');
    const parts = within(bar).getAllByRole('button');
    expect(parts.map((part) => part.textContent)).toEqual(['release.zip', 'src', 'lib']);
    await userEvent.click(within(bar).getByText('src'));
    await userEvent.click(within(bar).getByText('release.zip'));
    expect(api.sent).toEqual([
      { type: 'openFolder', path: 'src' },
      { type: 'openFolder', path: '' },
    ]);
  });

  it('shortens a very deep path', () => {
    const api = open({ folder: 'd/'.repeat(5000) + 'end', rows: [] });
    const bar = screen.getByRole('navigation');
    const parts = within(bar).getAllByRole('button');
    expect(parts.length).toBeLessThan(12);
    expect(parts.at(-1)?.textContent).toBe('end');
    // Opens the last folder that is not shown: 5001 levels, 8 are shown.
    fireEvent.click(within(bar).getByText('...'));
    expect(api.sent).toEqual([{ type: 'openFolder', path: 'd/'.repeat(4992) + 'd' }]);
  });

  it('searches, and shows the folder of search results', async () => {
    const api = open();
    await userEvent.type(field('Search files'), 'main');
    await waitFor(() => {
      expect(api.sent.at(-1)).toEqual({ type: 'search', text: 'main' });
    });
    // A late answer to an older text does not change the field.
    receive(ready({ search: 'ma', rows: [row('src/lib/main.ts')] }));
    expect(field('Search files').value).toBe('main');
    receive(ready({ search: 'main', rows: [row('src/lib/main.ts')] }));
    expect(rowOf('main.ts').textContent).toContain('src/lib');
    expect(screen.queryByRole('navigation')).toBeNull();
    receive(ready({ search: 'main', rows: [] }));
    expect(screen.getByText('No files match your search.')).toBeTruthy();
    // The extension ended the search.
    receive(ready());
    expect(field('Search files').value).toBe('');
  });

  it('ends the search when a folder opens', async () => {
    const api = open();
    fireEvent.change(field('Search files'), { target: { value: 'x' } });
    await userEvent.dblClick(rowOf('src'));
    expect(field('Search files').value).toBe('');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(api.sent).toEqual([{ type: 'openFolder', path: 'src' }]);
  });

  it('says what a mark means to screen readers', () => {
    const marks: [Mark, string][] = [
      ['A', 'Added'],
      ['M', 'Changed'],
      ['D', 'Deleted'],
      ['contains', 'Contains changes'],
    ];
    open({ rows: marks.map(([mark], index) => row(`f${index}`, { mark })) });
    for (const [index, [mark, text]] of marks.entries()) {
      const item = rowOf(`f${index}`);
      expect(item.getAttribute('aria-label')).toContain(text);
      expect(item.querySelector('.badge')?.textContent).toBe(mark === 'contains' ? '' : mark);
    }
  });

  it('draws only visible rows', () => {
    const rows = Array.from({ length: 100_000 }, (_, index) => row(`file${index}`));
    open({ rows });
    expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('100001');
    expect(find('.head').getAttribute('aria-rowindex')).toBe('1');
    expect(document.querySelectorAll('[role="row"]').length).toBeLessThan(200);
    expect(screen.queryByText('file50000')).toBeNull();

    find('.list').scrollTop = 50_000 * 24;
    fireEvent.scroll(find('.list'));
    expect(rowOf('file50000').getAttribute('aria-rowindex')).toBe('50002');
    expect(document.querySelectorAll('[role="row"]').length).toBeLessThan(200);
    // The row with the keyboard focus stays, so the focus is not lost.
    expect(rowOf('file0').tabIndex).toBe(0);

    fireEvent.click(rowOf('file50000'));
    fireEvent.keyDown(rowOf('file50000'), { key: 'End' });
    expect(rowOf('file99999').tabIndex).toBe(0);
  });

  it('keeps selection and focus after a change', async () => {
    const api = open({ write: true });
    await userEvent.click(rowOf('a.txt'));
    fireEvent.click(rowOf('src'), { ctrlKey: true });
    fireEvent.click(rowOf('b.txt'), { ctrlKey: true });
    act(() => {
      rowOf('b.txt').focus();
    });
    receive(ready({ write: true, rows: ROWS.filter(({ path }) => !/^[ab]/.test(path)) }));
    expect(selected()).toEqual(['src']);
    expect(focusedName()).toBe('c.txt');

    // The Delete button goes away with the selection. The focus goes to the list.
    await userEvent.click(rowOf('c.txt'));
    await userEvent.click(find('.toolbar .delete'));
    expect(api.sent.at(-1)).toEqual({ type: 'delete', paths: ['c.txt'] });
    receive(ready({ write: true, rows: ROWS.slice(0, 1) }));
    expect(focusedName()).toBe('src');
    receive(ready({ write: true, rows: [] }));
    expect(document.activeElement).toBe(find('.list'));
  });

  it('keeps the focus on the row whose action was used', async () => {
    const rows = [row('a'), row('b', { mark: 'A' }), row('c'), row('d')];
    const api = open({ write: true, rows });
    const use = async (name: string, action: string): Promise<void> => {
      await userEvent.click(within(rowOf(name)).getByRole('button', { name: action }));
    };
    await userEvent.click(rowOf('a'));
    await use('c', 'Delete');
    expect(selected()).toEqual(['a']);
    const deleted = rows.map((item) => (item.path === 'c' ? row('c', { mark: 'D' }) : item));
    receive(ready({ write: true, rows: deleted }));
    expect(focusedName()).toBe('c');

    await userEvent.click(rowOf('a'));
    await use('c', 'Restore');
    receive(ready({ write: true, rows }));
    expect(focusedName()).toBe('c');

    // An added row goes away at once. Then the next row has the focus.
    await userEvent.click(rowOf('d'));
    await use('b', 'Delete');
    receive(ready({ write: true, rows: rows.filter(({ path }) => path !== 'b') }));
    expect(focusedName()).toBe('c');
    expect(selected()).toEqual(['d']);
    expect(api.sent.map(({ type }) => type)).toEqual(['delete', 'restore', 'delete']);
  });

  it('selects new entries once', async () => {
    const rows = Array.from({ length: 1000 }, (_, index) => row(`f${index}`));
    open({ write: true, rows });
    await userEvent.click(rowOf('f0'));
    const select = { id: 1, paths: ['f901', 'gone', 'f900'] };
    receive(ready({ write: true, rows, select }));
    expect(selected()).toEqual(['f900', 'f901']);
    expect(focusedName()).toBe('f900');
    expect(find('.list').scrollTop).toBeGreaterThan(0);

    // The same id again, also after a reload: the choice of the user stays.
    await userEvent.click(rowOf('f902'));
    receive(ready({ write: true, rows, select: { ...select } }));
    expect(selected()).toEqual(['f902']);
    receive({ kind: 'loading' });
    receive(ready({ write: true, rows, select: { ...select } }));
    expect(selected()).toEqual([]);

    receive(ready({ write: true, rows, select: { id: 2, paths: ['f1'] } }));
    expect(selected()).toEqual(['f1']);
    // Nothing of it is here: nothing changes.
    receive(ready({ write: true, rows, select: { id: 3, paths: ['gone'] } }));
    expect(selected()).toEqual(['f1']);
  });

  it('does not take the focus from the search field', () => {
    open();
    act(() => {
      field('Search files').focus();
    });
    receive(ready({ search: 'x', rows: [row('x')] }));
    expect(document.activeElement).toBe(field('Search files'));
  });

  it('shows an empty archive', () => {
    open({ rows: [], fileCount: 0, totalSize: 0 });
    expect(screen.getByText('This archive is empty.')).toBeTruthy();
    expect(screen.queryByRole('grid')).toBeNull();
  });

  it('shows strange names as harmless text', () => {
    const html = '<img src=x onerror=alert(1)>';
    const long = 'n'.repeat(5000);
    open({ rows: [row('1', { name: html }), row('p\u{202E}gpj.exe'), row(long)] });
    expect(find('.list img')).toBeNull();
    expect(screen.getByText(html)).toBeTruthy();
    expect(rowOf('p[U+202E]gpj.exe').getAttribute('aria-label')).not.toContain('\u{202E}');
    expect(screen.getByText(long).title).toBe(long);
  });

  it('shows strange characters in messages', () => {
    open({ note: 'Skipped "a\u{202E}b".' });
    expect(screen.getByText('Skipped "a[U+202E]b".')).toBeTruthy();
    receive({ kind: 'error', message: 'Bad\u{AD} name.\r\nSecond line.' });
    expect(screen.getByRole('alert').textContent).toBe('Bad[U+00AD] name.\nSecond line.');
  });

  it('says when a selection is too large', async () => {
    const api = open({ rows: [row('x'.repeat(70_000))] });
    fireEvent.keyDown(find('.list [role="row"]'), { key: 'a', ctrlKey: true });
    await userEvent.click(button('Extract 1 Item...'));
    expect(api.sent).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('too many items');
  });

  it('sends the password and clears the field', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    receive({ kind: 'password', wrong: false });
    expect(field('Password').type).toBe('password');
    await waitFor(() => {
      expect(document.activeElement).toBe(field('Password'));
    });
    expect(isDisabled(button('Open'))).toBe(true);
    await userEvent.type(field('Password'), ' s3cret{Enter}');
    expect(api.sent.at(-1)).toEqual({ type: 'password', value: ' s3cret' });
    expect(field('Password').value).toBe('');
    await userEvent.keyboard('{Enter}');
    expect(api.sent).toHaveLength(2);

    receive({ kind: 'password', wrong: true });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Wrong password. Try again.');
    await userEvent.type(field('Password'), 'again');
    await userEvent.click(button('Open'));
    expect(document.activeElement).toBe(field('Password'));
    act(() => {
      field('Password').blur();
    });
    receive({ kind: 'password', wrong: true });
    await waitFor(() => {
      expect(document.activeElement).toBe(field('Password'));
    });
    // A new element, so that screen readers read it again.
    expect(screen.getByRole('alert')).not.toBe(alert);
    // After the password, the list has the focus.
    receive(ready());
    expect(focusedName()).toBe('src');
  });
});
