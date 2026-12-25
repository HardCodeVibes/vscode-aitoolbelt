// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The read-only editor with a small VS Code. The files are read by the real readers, without a Worker.

import { Workbook } from 'exceljs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TableSource } from '../src/tables/types';
import { FakeUri } from './helpers/fakeUri';
import {
  FakePanel,
  fireFileEvent,
  host,
  messages,
  putFile,
  resetHost,
} from './helpers/tableVscode';

const mocks = vi.hoisted(() => ({
  opened: [] as { isDisposed: boolean }[],
  problem: undefined as string | undefined,
  /** Changes a source before the editor gets it. */
  change: undefined as ((source: TableSource) => TableSource) | undefined,
  wait: undefined as Promise<void> | undefined,
}));

vi.mock(
  'vscode',
  async () =>
    (await vi.importActual<typeof import('./helpers/tableVscode')>('./helpers/tableVscode'))
      .fakeVscode,
);
vi.mock('../src/tables/read/client', async () => {
  const { openTable } =
    await vi.importActual<typeof import('../src/tables/read/open')>('../src/tables/read/open');
  const { ReadError } = await vi.importActual<typeof import('../src/tables/read/guard')>(
    '../src/tables/read/guard',
  );
  const { CanceledError } = await vi.importActual<typeof import('../src/archives/engine/client')>(
    '../src/archives/engine/client',
  );
  type Options = Parameters<typeof import('../src/tables/read/client').openInWorker>[0];
  return {
    openInWorker: async ({ bytes, format, limits, signal }: Options): Promise<TableSource> => {
      await mocks.wait;
      if (signal?.aborted === true) {
        throw new CanceledError();
      }
      if (mocks.problem !== undefined) {
        throw new ReadError(mocks.problem as ConstructorParameters<typeof ReadError>[0]);
      }
      const read = await openTable(bytes, format, limits);
      const source = mocks.change?.(read) ?? read;
      const state = { isDisposed: false };
      mocks.opened.push(state);
      return {
        info: source.info,
        rows: (...args) => source.rows(...args),
        search: (...args) => source.search(...args),
        dispose: () => {
          state.isDisposed = true;
        },
      };
    },
  };
});

import type * as vscode from 'vscode';

import { ReadError } from '../src/tables/read/guard';
import { registerTableEditors } from '../src/tables/tableEditor';

const FILE = '/data/numbers.xlsx';

async function workbook(sheets: Record<string, (string | number)[][]>): Promise<Uint8Array> {
  const book = new Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    book.addWorksheet(name).addRows(rows);
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
}

async function open(file = FILE): Promise<FakePanel> {
  registerTableEditors({
    extensionUri: FakeUri.file('/ext'),
    subscriptions: [],
  } as unknown as vscode.ExtensionContext);
  const provider = host.providers.get('aitoolbelt.table') as vscode.CustomReadonlyEditorProvider;
  const tab = new FakePanel();
  const uri = FakeUri.file(file) as unknown as vscode.Uri;
  const token = {} as vscode.CancellationToken;
  const document = await provider.openCustomDocument(uri, {} as never, token);
  await provider.resolveCustomEditor(document, tab.panel as unknown as vscode.WebviewPanel, token);
  tab.send({ type: 'ready' });
  return tab;
}

beforeEach(async () => {
  resetHost();
  mocks.opened = [];
  mocks.problem = undefined;
  mocks.change = undefined;
  mocks.wait = undefined;
  putFile(
    FILE,
    await workbook({
      One: [['a'], [1]],
      Two: [
        ['b', 'c'],
        [2, 3],
      ],
    }),
  );
});

describe('read-only table editor', () => {
  it('shows a workbook, and never offers Write', async () => {
    const view = await (await open()).view('ready');
    expect(view).toMatchObject({
      typeLabel: 'XLSX',
      canPickDelimiter: false,
      write: false,
      readOnlyText: 'XLSX files are always read-only. You can search and copy.',
      sheets: ['One', 'Two'],
      totalRows: 1,
    });
    expect(view.changes).toBeUndefined();
  });

  it('sends rows, a cell, and a copy', async () => {
    const tab = await open();
    const { version } = await tab.view('ready');
    tab.send({ type: 'rows', version, from: 0, to: 10 });
    tab.send({ type: 'cell', version, row: 1, column: 0 });
    tab.send({ type: 'copy', version, from: 0, to: 1, column: 0, columns: 1 });
    await vi.waitFor(() => {
      expect(tab.sent).toContainEqual({
        ...{ type: 'rows', version, from: 0 },
        rows: [{ row: 1, cells: [{ text: '1', kind: 'number' }] }],
      });
      expect(tab.sent).toContainEqual({ type: 'cell', version, row: 1, column: 0, text: '1' });
      expect(host.clipboard).toBe('1');
    });
  });

  it('keeps the view of both editors in a hidden tab', () => {
    registerTableEditors({
      extensionUri: FakeUri.file('/ext'),
      subscriptions: [],
    } as unknown as vscode.ExtensionContext);
    for (const viewType of ['aitoolbelt.table', 'aitoolbelt.tableText']) {
      expect(host.providerOptions.get(viewType)).toEqual({
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: { retainContextWhenHidden: true },
      });
    }
  });

  it('ignores a message with a wrong shape', async () => {
    const tab = await open();
    const { version } = await tab.view('ready');
    const { length } = tab.sent;
    for (const message of [
      null,
      undefined,
      'ready',
      {},
      { type: 'rows', version, from: -1, to: 3 },
      { type: 'cell', version, row: 1 },
      { type: 'sheet', id: 1, sheet: '1' },
      { type: 'search', id: 2, text: 5 },
      { type: 'copy', version, from: 0, to: 1, column: 0, columns: '1' },
    ]) {
      tab.send(message as never);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tab.sent).toHaveLength(length);
    expect(host.clipboard).toBe('');
    expect(messages()).toEqual([]);
  });

  it('runs only the own script in the page', async () => {
    const { html } = (await open()).panel.webview;
    const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? '';
    const nonce = /script-src 'nonce-([^']{20,})'/.exec(csp)?.[1] ?? '';
    expect(csp.replaceAll(nonce, 'N').split('; ')).toEqual([
      "default-src 'none'",
      'img-src src data:',
      'font-src src',
      "style-src src 'nonce-N'",
      "script-src 'nonce-N'",
    ]);
    expect(html.match(/<script\b[^>]*>/g)).toEqual([
      expect.stringContaining(`nonce="${nonce}"`) as string,
    ]);
    expect((await open()).panel.webview.html).not.toContain(nonce);
  });

  it('does not read a file above 100 MB', async () => {
    putFile(FILE, new Uint8Array(1), { size: 100 * 1024 * 1024 + 1 });
    const view = await (await open()).view('error');
    expect(view.message).toBe('This file is too large to show as a table.');
    expect(host.reads).toEqual([]);
  });

  it('refuses a file above 100 MB when its size was not known before', async () => {
    putFile(FILE, new Uint8Array(100 * 1024 * 1024 + 1), { size: 0 });
    const view = await (await open()).view('error');
    expect(view.message).toBe('This file is too large to show as a table.');
    expect(host.reads).toEqual([FILE]);
  });

  it.each([
    ['tooLarge', 'This file is too large to show as a table.'],
    ['password', 'This file has a password. AI ToolBelt cannot open it.'],
    [
      'damaged',
      'This file cannot be read. It is damaged, has a password, or uses an unknown variant.',
    ],
    ['empty', 'This file has no visible sheet.'],
  ])('has a message for %s', async (problem, text) => {
    mocks.problem = problem;
    expect((await (await open()).view('error')).message).toBe(text);
  });

  it('refuses more than 16,384 columns', async () => {
    mocks.change = (source) =>
      Object.assign(source, {
        info: { ...source.info, sheets: [{ name: 'Wide', rows: 1, columns: 16_385 }] },
      });
    expect((await (await open()).view('error')).message).toContain('too large');
    expect(mocks.opened).toEqual([{ isDisposed: true }]);
  });

  it('says when only the first rows are there', async () => {
    mocks.change = (source) => Object.assign(source, { info: { ...source.info, totalRows: 900 } });
    const view = await (await open()).view('ready');
    expect(view.note).toBe('This file has 900 rows. The table shows only the first 1.');
  });

  it('ignores edits and Write', async () => {
    const tab = await open();
    const { version, sameContent } = await tab.view('ready');
    expect(sameContent).toBeUndefined();
    const edit = { kind: 'setCells', row: 1, column: 0, values: [['x']] } as const;
    tab.request({ type: 'setWrite', write: true });
    tab.send({ type: 'edit', id: 1, version, edit: { ...edit, values: [['x']] } });
    tab.request({ type: 'sheet', sheet: 1 });
    const view = await tab.view('ready', ({ sheet }) => sheet === 1);
    expect(view).toMatchObject({ write: false, sameContent: true });
    // The view waits for an answer to each of them.
    const views = tab.views.filter(({ kind }) => kind === 'ready');
    expect(views).toHaveLength(4);
    expect(views).toContainEqual(expect.objectContaining({ editAnswer: { id: 1, done: false } }));
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('loads again after a change on the disk, and keeps the sheet', async () => {
    const tab = await open();
    await tab.view('ready');
    tab.request({ type: 'sheet', sheet: 1 });
    await tab.view('ready', ({ sheet }) => sheet === 1);
    putFile(FILE, await workbook({ Two: [['b'], [2], [3], [4]], One: [['a']] }));
    fireFileEvent('/data/other.xlsx');
    fireFileEvent(FILE);
    const view = await tab.view('ready', ({ totalRows }) => totalRows === 3);
    expect(view.sheets[view.sheet]).toBe('Two');
    await vi.waitFor(() => {
      expect(mocks.opened).toEqual([{ isDisposed: true }, { isDisposed: false }]);
    });
    expect(host.reads).toHaveLength(2);
  });

  it('shows an error instead of old data when the new file is damaged', async () => {
    const tab = await open();
    await tab.view('ready');
    tab.request({ type: 'sheet', sheet: 1 });
    await tab.view('ready', ({ sheet }) => sheet === 1);
    mocks.problem = 'damaged';
    fireFileEvent(FILE);
    expect((await tab.view('error')).canRetry).toBe(true);
    mocks.problem = undefined;
    tab.send({ type: 'retry' });
    expect((await tab.view('ready')).sheet).toBe(1);
  });

  it('sends the old view when a search fails', async () => {
    mocks.change = (source) =>
      Object.assign(source, { search: () => Promise.reject(new Error('No search')) });
    const tab = await open();
    const { version } = await tab.view('ready');
    const { length } = tab.views;
    tab.request({ type: 'search', text: 'x' });
    await vi.waitFor(() => {
      expect(tab.views).toHaveLength(length + 1);
    });
    expect(await tab.view('ready')).toMatchObject({ version, search: '' });
    expect(messages()[0]).toContain('No search');
  });

  it('answers only the newest request', async () => {
    const tab = await open();
    await tab.view('ready');
    const search = tab.request({ type: 'search', text: 'x' });
    const sheet = tab.request({ type: 'sheet', sheet: 1 });
    expect(await tab.requestAnswer(sheet)).toMatchObject({ search: 'x', sheet: 1 });
    expect(tab.requestAnswers(search)).toHaveLength(0);
    const mode = tab.request({ type: 'setWrite', write: true });
    expect((await tab.requestAnswer(mode)).write).toBe(false);
  });

  it('can try again after the Worker died while the tab was idle', async () => {
    let isDead = false;
    mocks.change = (source) => {
      const rows = source.rows.bind(source);
      return Object.assign(source, {
        rows: (...args: Parameters<typeof source.rows>) =>
          isDead ? Promise.reject(new ReadError('damaged')) : rows(...args),
      });
    };
    const tab = await open();
    await tab.view('ready');
    isDead = true;
    tab.send({ type: 'ready' });
    expect(await tab.view('error')).toMatchObject({
      message:
        'This file cannot be read. It is damaged, has a password, or uses an unknown variant.',
      canRetry: true,
    });
    isDead = false;
    tab.send({ type: 'retry' });
    await tab.view('ready');
  });

  it('can cancel the load and try again', async () => {
    let go: () => void = () => undefined;
    mocks.wait = new Promise((resolve) => {
      go = resolve;
    });
    const tab = await open();
    await tab.view('loading');
    tab.send({ type: 'cancel' });
    expect(await tab.view('error')).toMatchObject({
      message: 'Loading was canceled.',
      canRetry: true,
    });
    go();
    tab.send({ type: 'retry' });
    await tab.view('ready');
    expect(messages()).toEqual([]);
  });

  it('works again after it was hidden', async () => {
    const tab = await open();
    await tab.view('ready');
    const count = tab.sent.length;
    tab.send({ type: 'ready' });
    await vi.waitFor(() => {
      expect(tab.sent.length).toBe(count + 1);
    });
    await tab.view('ready');
  });

  it('ends the Worker when the tab closes, also during the load', async () => {
    const tab = await open();
    await tab.view('ready');
    tab.close();
    expect(mocks.opened).toEqual([{ isDisposed: true }]);

    const other = await open();
    other.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mocks.opened.every(({ isDisposed }) => isDisposed)).toBe(true);
    expect(other.views.filter(({ kind }) => kind === 'ready')).toEqual([]);
  });
});
