// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { TableEdit } from '../src/tables/csv/edit';
import type { ReadyTableView } from '../src/tables/protocol';
import type { TableSource } from '../src/tables/types';
import { FakeUri } from './helpers/fakeUri';
import {
  type FakeDocument,
  FakePanel,
  applyToDocument,
  fakeVscode,
  host,
  messages,
  putFile,
  putText,
  resetHost,
} from './helpers/tableVscode';

const mocks = vi.hoisted(() => ({
  /** Changes a source before the editor gets it. */
  change: undefined as ((source: TableSource) => TableSource) | undefined,
}));

vi.mock(
  'vscode',
  async () =>
    (await vi.importActual<typeof import('./helpers/tableVscode')>('./helpers/tableVscode'))
      .fakeVscode,
);
vi.mock('../src/tables/csv/csvSource', async (original) => {
  const { csvSource } = await original<typeof import('../src/tables/csv/csvSource')>();
  return {
    csvSource: (table: Parameters<typeof csvSource>[0]) => {
      const source = csvSource(table);
      return mocks.change?.(source) ?? source;
    },
  };
});

import type * as vscode from 'vscode';

import { openAsTable, openTableAsText } from '../src/commands/tableCommands';
import { registerTableEditors } from '../src/tables/tableEditor';

const FILE = '/data/users.csv';
const TEXT = 'id,name\n1,Anna\n2,Ben\n3,Chloe\n';

class CsvTab extends FakePanel {
  private lastId = 0;

  constructor(readonly document: FakeDocument) {
    super();
  }

  /** Sends an edit and waits for its answer. */
  async edit(edit: TableEdit, version?: number): Promise<ReadyTableView> {
    const id = ++this.lastId;
    const shown = version ?? (await this.view('ready')).version;
    this.send({ type: 'edit', id, version: shown, edit });
    return this.answer(id);
  }

  async paste(text: string, row: number, column: number): Promise<ReadyTableView> {
    host.clipboard = text;
    const id = ++this.lastId;
    const { version } = await this.view('ready');
    this.send({ type: 'paste', id, version, row, column });
    return this.answer(id);
  }

  answer(id: number): Promise<ReadyTableView> {
    return vi.waitFor(() => {
      const found = this.answers(id);
      expect(found).toHaveLength(1);
      return found[0] as ReadyTableView;
    });
  }

  answers(id: number): ReadyTableView[] {
    return this.views.flatMap((view) =>
      view.kind === 'ready' && view.editAnswer?.id === id ? [view] : [],
    );
  }

  async write(): Promise<void> {
    await this.view('ready');
    this.request({ type: 'setWrite', write: true });
    await this.view('ready', ({ write }) => write);
  }
}

async function open(document: FakeDocument): Promise<CsvTab> {
  registerTableEditors({
    extensionUri: FakeUri.file('/ext'),
    subscriptions: [],
  } as unknown as vscode.ExtensionContext);
  const provider = host.providers.get('aitoolbelt.tableText') as vscode.CustomTextEditorProvider;
  const tab = new CsvTab(document);
  await provider.resolveCustomTextEditor(
    document as unknown as vscode.TextDocument,
    tab.panel as unknown as vscode.WebviewPanel,
    {} as vscode.CancellationToken,
  );
  tab.send({ type: 'ready' });
  return tab;
}

const openText = (text: string, encoding?: string, file = FILE): Promise<CsvTab> =>
  open(putText(file, text, encoding));

async function openWrite(text = TEXT, encoding?: string): Promise<CsvTab> {
  const tab = await openText(text, encoding);
  await tab.write();
  return tab;
}

const setCell = (row: number, column: number, value: string): TableEdit => ({
  ...{ kind: 'setCells', row, column },
  values: [[value]],
});

beforeEach(() => {
  resetHost();
  mocks.change = undefined;
});

describe('CSV editor: modes', () => {
  it('opens Read-only, and Write is possible', async () => {
    const view = await (await openText(TEXT)).view('ready');
    expect(view).toMatchObject({
      typeLabel: 'CSV',
      details: ['Comma', 'UTF-8'],
      canPickDelimiter: true,
      write: false,
      totalRows: 3,
      columns: 2,
    });
    expect(view.readOnlyText).toBeUndefined();
    expect(view.changes).toBeUndefined();
  });

  it('uses a tab for TSV', async () => {
    const view = await (await openText('a\tb,c\n', 'utf8', '/data/x.tsv')).view('ready');
    expect(view).toMatchObject({ typeLabel: 'TSV', canPickDelimiter: false, columns: 2 });
  });

  it('asks before Write when auto save is on, and Cancel keeps Read-only', async () => {
    host.settings.set('files.autoSave', 'afterDelay');
    const tab = await openText(TEXT);
    await tab.view('ready');
    tab.request({ type: 'setWrite', write: true });
    await vi.waitFor(() => {
      expect(messages()).toEqual(['Auto save is on.']);
    });
    expect((await tab.view('ready')).write).toBe(false);
    host.message.mockResolvedValue('Write Anyway');
    await tab.write();
  });

  it.each<[string, string, string, (() => void)?]>([
    ['empty', '', 'This file is empty. Start it in the text editor.'],
    ['lineEnds', 'a,b\r\n1,2\n', 'This file mixes different line ends.'],
    ['quotes', 'a,b\n"1"x,2\n', 'Row 1 has a quote that is not closed correctly.'],
    ['quotes', '"a"x,b\n1,2\n', 'The header row has a quote that is not closed correctly.'],
    [
      ...(['delimiter', 'a;b,c\n1;2,3\n'] as const),
      'The delimiter is not clear. Pick it at the bottom of the table.',
    ],
    [
      ...(['trimWhitespace', TEXT] as const),
      'The setting "files.trimTrailingWhitespace" could remove empty cells on save.',
      () => host.settings.set('files.trimTrailingWhitespace', true),
    ],
    [
      ...(['formatter', TEXT, 'A formatter would change this file on save.'] as const),
      () => {
        host.settings.set('editor.formatOnSave', true);
        host.formatterEdits = [{}];
      },
    ],
  ])('says why Write is not possible: %s', async (_reason, text, expected, prepare) => {
    prepare?.();
    const tab = await openText(text);
    expect((await tab.view('ready')).readOnlyText).toBe(expected);
    tab.request({ type: 'setWrite', write: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await tab.view('ready')).write).toBe(false);
  });

  it('names an uneven row, also behind the rows that find the delimiter', async () => {
    const view = await (await openText('a,b,c\n1,2,3\n1,2\n')).view('ready');
    expect(view.readOnlyText).toBe('Row 2 has another number of cells than the header row.');
    const tab = await openText('a,b\n' + '1,2\n'.repeat(300) + '1\n');
    expect((await tab.view('ready')).readOnlyText).toBe(
      'Row 301 has another number of cells than the header row.',
    );
    const { length } = tab.views;
    tab.request({ type: 'setWrite', write: true });
    await vi.waitFor(() => {
      expect(tab.views).toHaveLength(length + 1);
    });
    expect((await tab.view('ready')).write).toBe(false);
  });

  it('counts the first row when it is no header', async () => {
    const tab = await openText('a\tb\n1\t2\n1\n', 'utf8', '/data/x.tsv');
    expect((await tab.view('ready')).readOnlyText).toBe(
      'Row 2 has another number of cells than the header row.',
    );
    tab.request({ type: 'header', on: false });
    const view = await tab.view('ready', ({ header }) => header === undefined);
    expect(view.readOnlyText).toBe('Row 3 has another number of cells than the first row.');
  });

  it('is Read-only for a file that cannot be written or cannot be kept', async () => {
    const document = putText(FILE, TEXT);
    putFile(FILE, new TextEncoder().encode(TEXT), { permissions: 1 });
    expect((await (await open(document)).view('ready')).readOnlyText).toBe(
      'You cannot write to this file.',
    );
    const broken = putText(FILE, TEXT);
    putFile(FILE, Uint8Array.from([0x61, 0x2c, 0xff, 0x0a]));
    expect((await (await open(broken)).view('ready')).readOnlyText).toBe(
      'Some characters of this file cannot be kept. Check its encoding.',
    );
  });

  it('is Read-only when VS Code does not know if the place can be written', async () => {
    const isWritable = vi.spyOn(fakeVscode.workspace.fs, 'isWritableFileSystem');
    isWritable.mockReturnValue(undefined as never);
    onTestFinished(() => {
      isWritable.mockRestore();
    });
    expect((await (await openText(TEXT)).view('ready')).readOnlyText).toBe(
      'You cannot write to this file.',
    );
  });

  it('does not read a file above 10 MB for the checks', async () => {
    const document = putText(FILE, TEXT);
    putFile(FILE, new Uint8Array(1), { size: 10 * 1024 * 1024 + 1 });
    expect((await (await open(document)).view('ready')).readOnlyText).toBe(
      'This file is larger than 10 MB. Change it in the text editor.',
    );
    expect(host.reads).toEqual([]);
  });

  it('shows no table for too many rows or columns', async () => {
    for (const text of ['\n'.repeat(1_048_577), ','.repeat(16_384)]) {
      const view = await (await openText(text)).view('error');
      expect(view.message).toBe('This file is too large to show as a table.');
    }
  });

  it('lets the user pick the delimiter', async () => {
    const tab = await openText('a;b,c\n1;2,3\n');
    await tab.view('ready');
    host.quickPick.mockImplementation((items) =>
      Promise.resolve(items.find((item) => (item as { label: string }).label === 'Semicolon')),
    );
    tab.send({ type: 'pickDelimiter' });
    const view = await tab.view('ready', ({ details }) => details[0] === 'Semicolon');
    expect(view.readOnlyText).toBeUndefined();
    expect(view.header?.map(({ text }) => text)).toEqual(['a', 'b,c']);
  });
});

describe('CSV editor: edits', () => {
  it('changes only the text of the cell, and answers with its id', async () => {
    const tab = await openWrite();
    const before = await tab.view('ready');
    const view = await tab.edit(setCell(2, 1, 'Be, n'));
    expect(tab.document.getText()).toBe('id,name\n1,Anna\n2,"Be, n"\n3,Chloe\n');
    expect(host.applyEdit).toHaveBeenCalledTimes(1);
    expect(host.applyEdit.mock.calls[0]?.[0].items).toEqual([
      expect.objectContaining({ text: '"Be, n"' }),
    ]);
    expect(view).toMatchObject({
      editAnswer: { id: 1, done: true },
      version: before.version + 1,
      changes: { count: 1 },
    });
    // The change event of the own edit gives no view that looks like another change.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await tab.view('ready')).version).toBe(view.version);
    tab.send({ type: 'rows', version: view.version, from: 1, to: 2 });
    await vi.waitFor(() => {
      expect(tab.sent.at(-1)).toMatchObject({
        type: 'rows',
        rows: [{ cells: [{ text: '2' }, { text: 'Be, n', isChanged: true }] }],
      });
    });
  });

  it('answers an edit that changes nothing with done', async () => {
    const tab = await openWrite();
    expect((await tab.edit(setCell(1, 1, 'Anna'))).editAnswer?.done).toBe(true);
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('keeps the BOM and the line ends', async () => {
    const tab = await openWrite('a,b\r\n1,2\r\n', 'utf8bom');
    await tab.edit({ kind: 'insertRow', at: 2 });
    expect(tab.document.getText()).toBe('a,b\r\n1,2\r\n,\r\n');
    tab.document.save();
    expect([...(host.files.get(FILE)?.bytes.slice(0, 4) ?? [])]).toEqual([0xef, 0xbb, 0xbf, 0x61]);
  });

  it('uses the line end of the document for a file with one row', async () => {
    const document = putText(FILE, 'a,b');
    Object.assign(document, { eol: 2 });
    const tab = await open(document);
    await tab.write();
    const view = await tab.edit({ kind: 'insertRow', at: 1 });
    expect(document.getText()).toBe('a,b\r\n,');
    expect(view.changes).toEqual({ count: 1 });
  });

  it('refuses an old version', async () => {
    const tab = await openWrite();
    const { version } = await tab.view('ready');
    await tab.edit(setCell(1, 1, 'x'));
    const view = await tab.edit(setCell(1, 1, 'old'), version);
    expect(view.editAnswer?.done).toBe(false);
    expect(tab.document.getText()).toContain('1,x');
    expect(messages()).toEqual([]);
  });

  it('refuses all edits in Read-only mode', async () => {
    const tab = await openText(TEXT);
    expect((await tab.edit(setCell(1, 1, 'x'))).editAnswer?.done).toBe(false);
    expect((await tab.paste('x', 1, 1)).editAnswer?.done).toBe(false);
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('refuses an edit right after a change in the text editor', async () => {
    const tab = await openWrite();
    const { version } = await tab.view('ready');
    const changed = 'id,name\n0,New\n' + TEXT.slice(8);
    tab.document.setText(changed);
    const view = await tab.edit(setCell(1, 1, 'wrong'), version);
    expect(view.editAnswer?.done).toBe(false);
    expect(view.version).toBeGreaterThan(version);
    expect(view.totalRows).toBe(4);
    expect(tab.document.getText()).toBe(changed);
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('refuses the second of two edits after a change in between', async () => {
    const tab = await openWrite();
    const { version } = await tab.edit(setCell(1, 1, 'first'));
    tab.document.setText('id,name\n' + tab.document.getText());
    expect((await tab.edit(setCell(1, 1, 'second'), version)).editAnswer?.done).toBe(false);
    expect(tab.document.getText()).toBe('id,name\nid,name\n1,first\n2,Ben\n3,Chloe\n');
  });

  it('checks again directly before the edit', async () => {
    const tab = await openWrite();
    host.onEncode = () => {
      host.onEncode = undefined;
      tab.document.setText('id,name\n' + TEXT);
    };
    expect((await tab.edit(setCell(1, 1, 'wrong'))).editAnswer?.done).toBe(false);
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('refuses an edit while a new text is still loading', async () => {
    const tab = await openWrite();
    tab.request({ type: 'search', text: 'n' });
    const { version } = await tab.view('ready', ({ search }) => search === 'n');
    let go: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      go = resolve;
    });
    const search = vi.fn();
    mocks.change = (source) => ({
      ...source,
      search: async (...args) => {
        search();
        await wait;
        return source.search(...args);
      },
    });
    tab.document.setText('id,name\n0,New\n' + TEXT.slice(8));
    await vi.waitFor(() => {
      expect(search).toHaveBeenCalled();
    });
    const answer = tab.edit(setCell(1, 1, 'wrong'), version);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(host.applyEdit).not.toHaveBeenCalled();
    go();
    expect((await answer).editAnswer?.done).toBe(false);
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('shows an error, not the old table, when the new text cannot be shown', async () => {
    const tab = await openWrite();
    tab.request({ type: 'search', text: 'n' });
    await tab.view('ready', ({ search }) => search === 'n');
    const dispose = vi.fn();
    mocks.change = (source) => ({
      ...source,
      search: () => Promise.reject(new Error('No search')),
      dispose,
    });
    tab.document.setText(TEXT + '4,Dan\n');
    expect((await tab.view('error')).message).toContain('No search');
    expect(dispose).toHaveBeenCalled();
    mocks.change = undefined;
    tab.send({ type: 'retry' });
    expect((await tab.view('ready')).totalRows).toBe(4);
  });

  it('runs edits one after the other', async () => {
    const tab = await openWrite();
    const { version } = await tab.view('ready');
    tab.send({ type: 'edit', id: 101, version, edit: setCell(1, 1, 'x') });
    tab.send({ type: 'edit', id: 102, version, edit: setCell(2, 1, 'y') });
    tab.request({ type: 'setWrite', write: false });
    expect((await tab.answer(101)).editAnswer?.done).toBe(true);
    expect((await tab.answer(102)).editAnswer?.done).toBe(false);
    await tab.view('ready', ({ write }) => !write);
    expect(tab.document.getText()).toContain('1,x\n2,Ben');
  });

  it('sends the version of an own edit first with its answer', async () => {
    const tab = await openWrite();
    host.applyEdit.mockImplementation(async (edit) => {
      const isDone = await applyToDocument(edit);
      tab.send({ type: 'ready' });
      return isDone;
    });
    const { version, editAnswer } = await tab.edit(setCell(1, 1, 'x'));
    expect(editAnswer?.done).toBe(true);
    const first = tab.views.find((view) => view.kind === 'ready' && view.version === version);
    expect(first).toHaveProperty('editAnswer');
  });

  it('sends a view without an answer first when more than the edit changed', async () => {
    const tab = await openWrite();
    host.applyEdit.mockImplementation(async (edit) => {
      const isDone = await applyToDocument(edit);
      tab.document.setText('0,More\n' + tab.document.getText());
      return isDone;
    });
    const { version, editAnswer, changes } = await tab.edit(setCell(1, 1, 'x'));
    expect(editAnswer?.done).toBe(true);
    expect(changes).toEqual({ count: undefined });
    const same = tab.views.filter((view) => view.kind === 'ready' && view.version === version);
    expect(same[0]).not.toHaveProperty('editAnswer');
    expect(same).toHaveLength(2);
  });

  it('refuses a character that the encoding cannot store', async () => {
    const tab = await openWrite(TEXT, 'windows1252');
    const view = await tab.edit(setCell(1, 1, '日'));
    expect(view.editAnswer?.done).toBe(false);
    expect(tab.document.getText()).toBe(TEXT);
    expect(messages()).toEqual([
      'The encoding of this file (Windows 1252) cannot store this text.',
    ]);
    expect((await tab.edit(setCell(1, 1, 'Zoé'))).editAnswer?.done).toBe(true);
  });

  it('answers when VS Code refuses the edit or an error comes', async () => {
    const tab = await openWrite();
    host.applyEdit.mockResolvedValueOnce(false);
    expect((await tab.edit(setCell(1, 1, 'x'))).editAnswer?.done).toBe(false);
    expect(messages()).toEqual(['VS Code did not change the file. Try again.']);
    host.applyEdit.mockRejectedValueOnce(new Error('Broken'));
    expect((await tab.edit(setCell(1, 1, 'x'))).editAnswer?.done).toBe(false);
    expect(messages()[1]).toContain('Broken');
    expect((await tab.edit(setCell(1, 1, 'x'))).editAnswer?.done).toBe(true);
  });

  it('refuses edits of several rows during a search', async () => {
    const tab = await openWrite();
    tab.request({ type: 'search', text: 'n' });
    await tab.view('ready', ({ search }) => search === 'n');
    const view = await tab.edit({ kind: 'deleteRows', from: 1, count: 2 });
    expect(view.editAnswer?.done).toBe(false);
    expect(messages()).toEqual(['End the search to change more than one row.']);
  });

  it('keeps the delimiter after an own edit that has another one', async () => {
    const tab = await openWrite();
    const view = await tab.edit(setCell(0, 1, 'a;b'));
    expect(view).toMatchObject({ write: true, details: ['Comma', 'UTF-8'], columns: 2 });
  });

  it('refuses a column above the limit', async () => {
    const tab = await openWrite(','.repeat(16_383) + '\n');
    const view = await tab.edit({ kind: 'insertColumn', at: 0, name: 'x' });
    expect(view.editAnswer?.done).toBe(false);
    expect(messages()).toEqual(['A table can have at most 16,384 columns.']);
  });

  it('joins very many changes into one', async () => {
    const lines = Array.from({ length: 10_001 }, (_, row) => `${row},x`);
    const tab = await openWrite(lines.join('\n') + '\n');
    await tab.edit({ kind: 'insertColumn', at: 1, name: 'n' });
    expect(host.applyEdit.mock.calls[0]?.[0].items).toHaveLength(1);
    expect(tab.document.getText()).toBe(
      lines.map((line, row) => line.replace(',', row === 0 ? ',n,' : ',,')).join('\n') + '\n',
    );
  });
});

describe('CSV editor: settings that remove something on save', () => {
  const TRIM_ROWS = 'The setting "files.trimFinalNewlines" could remove empty rows on save.';

  it('is Read-only when the last rows could go', async () => {
    host.settings.set('files.trimFinalNewlines', true);
    expect((await (await openText('a\n1\n\n')).view('ready')).readOnlyText).toBe(TRIM_ROWS);
    expect((await (await openText('a\n1\n')).view('ready')).readOnlyText).toBeUndefined();
  });

  it('refuses an edit that leaves an empty last row, and Write stays on', async () => {
    host.settings.set('files.trimFinalNewlines', true);
    const text = 'a\n1\n\n2\n';
    const tab = await openWrite(text);
    const refused = await tab.edit({ kind: 'deleteRows', from: 3, count: 1 });
    expect(refused).toMatchObject({ write: true, editAnswer: { done: false } });
    expect(messages()).toEqual([TRIM_ROWS]);
    expect(tab.document.getText()).toBe(text);

    // The quotes keep this row.
    expect((await tab.edit({ kind: 'insertRow', at: 4 })).editAnswer?.done).toBe(true);
    expect(tab.document.getText()).toBe(text + '""\n');
    tab.document.save();
    const view = await tab.view('ready', ({ changes }) => changes === undefined);
    expect(view.write).toBe(true);
  });

  it('keeps Write after an own edit and "files.insertFinalNewline"', async () => {
    const tab = await openWrite('a,b\n1,2');
    await tab.edit(setCell(0, 1, 'x;y'));
    // VS Code adds it directly before the save.
    tab.document.setText(tab.document.getText() + '\n');
    tab.document.save();
    const view = await tab.view('ready', ({ changes }) => changes === undefined);
    expect(view).toMatchObject({ write: true, columns: 2 });
  });

  it('checks again when a setting changes during the edit', async () => {
    const tab = await openWrite();
    host.onEncode = () => {
      host.settings.set('editor.formatOnSave', true);
      host.formatterEdits = [{}];
      host.onConfiguration.fire({ affectsConfiguration: () => true });
    };
    const view = await tab.edit(setCell(1, 1, 'x'));
    expect(view).toMatchObject({ write: false, editAnswer: { done: false } });
    expect(view.readOnlyText).toBe('A formatter would change this file on save.');
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('refuses an edit when a setting changed in this moment', async () => {
    const tab = await openWrite();
    host.onEncode = () => {
      host.settings.set('files.trimTrailingWhitespace', true);
    };
    expect((await tab.edit(setCell(1, 1, ''))).editAnswer?.done).toBe(false);
    expect(host.applyEdit).not.toHaveBeenCalled();
    expect(messages()).toEqual([
      'The setting "files.trimTrailingWhitespace" could remove empty cells on save.',
    ]);
  });

  it('refuses an edit that makes the file larger than 10 MB, and Write stays on', async () => {
    const tab = await openWrite('a,b\n1,' + 'x'.repeat(10 * 1024 * 1024 - 10) + '\n');
    const view = await tab.edit(setCell(1, 0, '1234567890'));
    expect(view).toMatchObject({ write: true, editAnswer: { done: false } });
    expect(messages()).toEqual(['The file would be larger than 10 MB. Nothing was changed.']);
  }, 30_000);
});

describe('CSV editor: changes of the file on the disk', () => {
  const windows = new TextEncoder().encode('id,name\r\n' + TEXT.slice(8));

  it.each([
    [
      'its line ends',
      () => {
        putFile(FILE, windows);
      },
      'This file mixes different line ends.',
    ],
    [
      'its rights',
      () => {
        Object.assign(host.files.get(FILE) ?? {}, { permissions: 1 });
      },
      'You cannot write to this file.',
    ],
    [
      'nothing, because it is gone',
      () => {
        host.files.delete(FILE);
      },
      'You cannot write to this file.',
    ],
  ])('refuses an edit after a change without an event: %s', async (_name, change, reason) => {
    const tab = await openWrite();
    change();
    const view = await tab.edit(setCell(1, 1, 'x'));
    expect(view).toMatchObject({ write: false, readOnlyText: reason, editAnswer: { done: false } });
    expect(tab.document.getText()).toBe(TEXT);
  });

  it('reads the file again for Write, also with the same size and time', async () => {
    const tab = await openText('a,b\n1,2\n3,4\n');
    await tab.view('ready');
    const old = host.files.get(FILE);
    const bytes = new TextEncoder().encode('a,b\r\n1,\n3,4\n');
    expect(bytes).toHaveLength(old?.bytes.length ?? 0);
    Object.assign(old ?? {}, { bytes });
    const view = await tab.requestAnswer(tab.request({ type: 'setWrite', write: true }));
    expect(view.write).toBe(false);
  });

  it('follows Reopen with Encoding', async () => {
    const document = putText(FILE, 'a,b\nZoé,2\n', 'windows1252');
    document.reopen('utf8');
    const tab = await open(document);
    expect((await tab.view('ready')).readOnlyText).toContain('Some characters');
    document.reopen('windows1252');
    const view = await tab.view('ready', ({ details }) => details[1] === 'Windows 1252');
    expect(view.readOnlyText).toBeUndefined();
    await tab.write();
    await tab.edit(setCell(1, 1, '3'));
    document.save();
    expect(Buffer.from(host.files.get(FILE)?.bytes ?? []).toString('latin1')).toBe('a,b\nZoé,3\n');
  });

  it('refuses the edit when VS Code has a newer version', async () => {
    const tab = await openWrite();
    const changed = 'id,name\n0,New\n' + TEXT.slice(8);
    host.onApply = () => {
      host.onApply = undefined;
      tab.document.setText(changed);
    };
    expect((await tab.edit(setCell(1, 1, 'wrong'))).editAnswer?.done).toBe(false);
    expect(tab.document.getText()).toBe(changed);
  });
});

describe('CSV editor: changes of other programs on save', () => {
  const CHANGED = 'Something changed this file on save. Look at it in the text editor.';

  it('turns Write off, and the user can turn it on again', async () => {
    const tab = await openWrite('a,b\n1, \n');
    host.onSaving = () => {
      tab.document.setText('a,b\n1,\n');
    };
    tab.document.save();
    const view = await tab.view('ready', ({ write }) => !write);
    expect(view.note).toBe(CHANGED);
    expect(view.readOnlyText).toBeUndefined();
    host.onSaving = undefined;
    await tab.write();
    expect((await tab.view('ready')).note).toBeUndefined();
  });

  interface SaveEvent {
    document: FakeDocument;
    waitUntil(text: Promise<string | undefined>): void;
  }

  /** Another extension that changes the text on save. */
  function onSaving(change: (text: string) => Promise<string | undefined>): void {
    const listener = host.onWillSave.event((event) => {
      const save = event as SaveEvent;
      save.waitUntil(change(save.document.getText()));
    });
    onTestFinished(() => {
      listener.dispose();
    });
  }
  const trim = (text: string): Promise<string> => Promise.resolve(text.replace(/ +$/gm, ''));
  const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  it.each(['before', 'after'])('sees an extension that listens %s the table', async (order) => {
    if (order === 'before') {
      onSaving(trim);
    }
    const tab = await openWrite();
    if (order === 'after') {
      onSaving(trim);
    }
    await tab.edit(setCell(1, 1, 'x '));
    await tab.document.saveInOrder();
    const view = await tab.view('ready', ({ write }) => !write);
    expect(view.note).toBe(CHANGED);
    expect(view.changes).toBeUndefined();
    tab.send({ type: 'cell', version: view.version, row: 1, column: 1 });
    await vi.waitFor(() => {
      expect(tab.sent.at(-1)).toMatchObject({ type: 'cell', text: 'x' });
    });
  });

  it('sees it also when a slow extension runs between it and the table', async () => {
    onSaving(trim);
    onSaving(() => pause(500).then(() => undefined));
    const tab = await openWrite();
    await tab.edit(setCell(1, 1, 'x '));
    await tab.document.saveInOrder();
    expect((await tab.view('ready', ({ write }) => !write)).note).toBe(CHANGED);
  });

  it('keeps Write when an extension before the table adds the final line end', async () => {
    onSaving((text) => Promise.resolve(text.endsWith('\n') ? text : text + '\n'));
    const tab = await openWrite('a,b\n1,2');
    await tab.edit(setCell(1, 1, '3'));
    await tab.document.saveInOrder();
    await pause(400);
    expect(await tab.view('ready')).toMatchObject({ write: true });
    expect(tab.document.getText()).toBe('a,b\n1,3\n');
  });

  it('keeps Write after undo or redo and a fast save', async () => {
    const tab = await openWrite();
    await tab.edit(setCell(1, 1, 'x'));
    const after = tab.document.getText();
    const { Undo, Redo } = fakeVscode.TextDocumentChangeReason;
    for (const [text, reason] of [
      [TEXT, Undo],
      [after, Redo],
    ] as const) {
      tab.document.setText(text, true, reason);
      await tab.document.saveInOrder();
      await pause(400);
      expect(await tab.view('ready')).toMatchObject({ write: true });
    }
  });

  it('sees a change on save after a fast undo', async () => {
    onSaving(trim);
    const text = 'a,b\n1,x \n';
    const tab = await openWrite(text);
    await tab.edit(setCell(1, 1, 'y'));
    tab.document.setText(text, true, fakeVscode.TextDocumentChangeReason.Undo);
    await tab.document.saveInOrder();
    expect((await tab.view('ready', ({ write }) => !write)).note).toBe(CHANGED);
  });

  it('keeps Write after typing in the text editor, a short pause and a save', async () => {
    const tab = await openWrite();
    tab.panel.active = false; // the user is in the text editor
    tab.document.setText(TEXT + '4,Dan\n');
    await pause(400);
    await tab.document.saveInOrder();
    await pause(400);
    expect(await tab.view('ready')).toMatchObject({ write: true, totalRows: 4 });
  });

  it('says nothing in Read-only mode', async () => {
    const tab = await openText(TEXT);
    await tab.view('ready');
    host.onSaving = () => {
      tab.document.setText(TEXT + '4,Dan\n');
    };
    tab.document.save();
    expect((await tab.view('ready', ({ totalRows }) => totalRows === 4)).note).toBeUndefined();
  });

  it('keeps Write after a save without changes, or with a new final line end', async () => {
    const tab = await openWrite('a,b\n1,2');
    host.onSaving = () => {
      tab.document.setText('a,b\n1,2\n');
    };
    tab.document.save();
    host.onSaving = undefined;
    tab.document.save();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await tab.view('ready')).toMatchObject({ write: true });
  });

  it('keeps Write when an own edit comes during the save', async () => {
    const tab = await openWrite();
    host.onWillSave.fire({ document: tab.document });
    await tab.edit(setCell(1, 1, 'x'));
    host.onSave.fire(tab.document);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await tab.view('ready')).write).toBe(true);
  });

  it('keeps Write when a save ends before VS Code answers the own edit', async () => {
    const tab = await openWrite();
    host.onWillSave.fire({ document: tab.document });
    host.applyEdit.mockImplementation(async (edit) => {
      const isApplied = await applyToDocument(edit);
      host.onSave.fire(tab.document);
      return isApplied;
    });
    expect((await tab.edit(setCell(1, 1, 'x'))).editAnswer?.done).toBe(true);
    await pause(400);
    const view = await tab.view('ready');
    expect(view.write).toBe(true);
    expect(view.note).toBeUndefined();
  });

  it.each(['refuses', 'fails'])('sees another program when VS Code %s the edit', async (end) => {
    const tab = await openWrite('a,b\n1,x \n');
    host.onWillSave.fire({ document: tab.document });
    host.applyEdit.mockImplementation(() => {
      tab.document.setText('a,b\n1,x\n');
      host.onSave.fire(tab.document);
      return end === 'fails' ? Promise.reject(new Error('No edit')) : Promise.resolve(false);
    });
    expect((await tab.edit(setCell(1, 0, '2'))).editAnswer?.done).toBe(false);
    expect((await tab.view('ready', ({ write }) => !write)).note).toBe(CHANGED);
  });

  it('keeps Write after an undo while the table still loads the text before it', async () => {
    const tab = await openWrite();
    tab.request({ type: 'search', text: 'n' });
    await tab.view('ready', ({ search }) => search === 'n');
    let go: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      go = resolve;
    });
    const search = vi.fn();
    mocks.change = (source) => ({
      ...source,
      search: async (...args) => {
        search();
        await wait;
        return source.search(...args);
      },
    });
    const { Undo } = fakeVscode.TextDocumentChangeReason;
    tab.document.setText(TEXT + '4,Dan\n', true, Undo);
    await vi.waitFor(() => {
      expect(search).toHaveBeenCalled();
    });
    tab.document.setText(TEXT, true, Undo);
    go();
    await pause(50);
    await tab.document.saveInOrder();
    await pause(400);
    const view = await tab.view('ready');
    expect(view.write).toBe(true);
    expect(view.note).toBeUndefined();
  });
});

describe('CSV editor: one view for each message', () => {
  it('answers search, header, sheet and setWrite, also when nothing changes', async () => {
    host.settings.set('files.autoSave', 'afterDelay'); // and the user presses Cancel
    const tab = await openText(TEXT);
    await tab.view('ready');
    let { length } = tab.views;
    for (const message of [
      { type: 'search', text: '' },
      { type: 'header', on: true },
      { type: 'sheet', sheet: 0 },
      { type: 'setWrite', write: false },
      { type: 'setWrite', write: true },
    ] as const) {
      await tab.requestAnswer(tab.request(message));
      length += 1;
      expect(tab.views).toHaveLength(length);
    }
    host.message.mockRejectedValueOnce(new Error('No question'));
    const view = await tab.requestAnswer(tab.request({ type: 'setWrite', write: true }));
    expect(view.write).toBe(false);
  });

  it('answers only the newest search, and only once', async () => {
    const tab = await openWrite();
    const old = tab.request({ type: 'search', text: 'n' });
    const newest = tab.request({ type: 'search', text: 'nn' });
    expect((await tab.requestAnswer(newest)).search).toBe('nn');
    // A view after a save is no answer.
    const { length } = tab.views;
    tab.document.save();
    await vi.waitFor(() => {
      expect(tab.views.length).toBeGreaterThan(length);
    });
    expect(tab.views.at(-1)).not.toHaveProperty('requestAnswer');
    expect(tab.requestAnswers(newest)).toHaveLength(1);
    expect(tab.requestAnswers(old)).toHaveLength(0);
  });

  it('ends a search before it answers the change of the mode behind it', async () => {
    const tab = await openWrite();
    const search = tab.request({ type: 'search', text: 'n' });
    const mode = tab.request({ type: 'setWrite', write: false });
    expect(await tab.requestAnswer(mode)).toMatchObject({ search: 'n', write: false });
    expect(tab.requestAnswers(search)).toHaveLength(0);
  });

  it('sends the old view when a search fails', async () => {
    let isBroken = true;
    mocks.change = (source) => ({
      ...source,
      search: (...args) =>
        isBroken ? Promise.reject(new Error('No search')) : source.search(...args),
    });
    const tab = await openText(TEXT);
    const { version } = await tab.view('ready');
    const { length } = tab.views;
    tab.request({ type: 'search', text: 'n' });
    await vi.waitFor(() => {
      expect(tab.views).toHaveLength(length + 1);
    });
    expect(await tab.view('ready')).toMatchObject({ version, search: '' });
    isBroken = false;
    tab.request({ type: 'search', text: 'n' });
    await tab.view('ready', ({ search }) => search === 'n');
  });

  it('answers a paste when the clipboard cannot be read', async () => {
    const tab = await openWrite();
    vi.spyOn(fakeVscode.env.clipboard, 'readText').mockRejectedValueOnce(new Error('No clipboard'));
    expect((await tab.paste('x', 1, 1)).editAnswer?.done).toBe(false);
    expect(messages()[0]).toContain('No clipboard');
  });

  it('says when a new version has the same content', async () => {
    const tab = await openText(TEXT);
    expect(await tab.view('ready')).not.toHaveProperty('sameContent');
    await tab.write();
    tab.request({ type: 'search', text: 'n' });
    expect((await tab.view('ready', ({ search }) => search === 'n')).sameContent).toBe(true);
    tab.request({ type: 'header', on: false });
    const view = await tab.view('ready', ({ header }) => header === undefined);
    expect(view.sameContent).toBe(true);
    expect(await tab.edit(setCell(1, 1, 'Nina'))).not.toHaveProperty('sameContent');
    tab.document.setText(TEXT);
    const { length } = tab.views;
    await vi.waitFor(() => {
      expect(tab.views.length).toBeGreaterThan(length);
    });
    expect(tab.views[length]).not.toHaveProperty('sameContent');
    tab.send({ type: 'ready' });
    await vi.waitFor(() => {
      expect(tab.views.length).toBe(length + 2);
    });
    expect(tab.views.at(-1)).not.toHaveProperty('sameContent');
  });
});

describe('CSV editor: copy and paste', () => {
  it('pastes a block, and adds rows', async () => {
    const tab = await openWrite();
    const view = await tab.paste('3,5\tx\n4\ty\n', 3, 0);
    expect(view.editAnswer?.done).toBe(true);
    expect(tab.document.getText()).toBe('id,name\n1,Anna\n2,Ben\n"3,5",x\n4,y\n');
  });

  it('refuses an empty clipboard and too many columns', async () => {
    const tab = await openWrite();
    expect((await tab.paste('', 1, 0)).editAnswer?.done).toBe(false);
    expect((await tab.paste('a\tb', 1, 1)).editAnswer?.done).toBe(false);
    expect(messages()).toEqual([
      'The clipboard has no text.',
      'There are not enough columns for these cells. Nothing was changed.',
    ]);
    expect(tab.document.getText()).toBe(TEXT);
  });

  it('says when a copy is too large', async () => {
    const tab = await openText(('a'.repeat(10) + ',b\n').repeat(500_001));
    const { version } = await tab.view('ready');
    host.clipboard = 'before';
    tab.send({ type: 'copy', version, from: 0, to: 500_000, column: 0, columns: 2 });
    await vi.waitFor(() => {
      expect(host.clipboard).not.toBe('before');
    }, 5000);
    host.clipboard = 'before';
    tab.request({ type: 'header', on: false });
    const next = await tab.view('ready', ({ header }) => header === undefined);
    tab.send({
      ...{ type: 'copy', version: next.version, from: 0, to: 500_001, column: 0, columns: 2 },
    });
    await vi.waitFor(() => {
      expect(messages()).toEqual(['You can copy at most 1,000,000 cells at once.']);
    }, 5000);
    expect(host.clipboard).toBe('before');
  });
});

describe('CSV editor: changes from outside', () => {
  it('follows the text editor, without an answer or marks', async () => {
    const tab = await openWrite();
    await tab.edit(setCell(1, 1, 'x'));
    tab.document.setText(tab.document.getText() + '4,Dan\n');
    const view = await tab.view('ready', ({ totalRows }) => totalRows === 4);
    expect(view.editAnswer).toBeUndefined();
    expect(view.changes).toEqual({ count: undefined });
    expect(view.write).toBe(true);
  });

  it.each(['undo', 'save'])(
    'uses the delimiter of the text that is there after: %s',
    async (kind) => {
      const tab = await openWrite();
      const semicolons = TEXT.replaceAll(',', ';');
      tab.document.setText(semicolons);
      if (kind === 'save') {
        // Before the table loads again.
        tab.document.save();
      }
      await tab.view(
        'ready',
        ({ details, columns }) => details[0] === 'Semicolon' && columns === 2,
      );
      if (kind === 'undo') {
        tab.document.setText(TEXT, false);
        await tab.view('ready', ({ details, columns }) => details[0] === 'Comma' && columns === 2);
        await tab.edit(setCell(1, 1, 'A,B'));
        expect(tab.document.getText()).toContain('1,"A,B"\n');
      }
    },
  );

  it('turns Write off with the reason when a check fails', async () => {
    const tab = await openText('a\tb\n1\t2\n', 'utf8', '/data/x.tsv');
    await tab.write();
    tab.document.setText('a\tb\n1\t2\n3\n');
    const view = await tab.view('ready', ({ write }) => !write);
    expect(view.readOnlyText).toBe('Row 2 has another number of cells than the header row.');
  });

  it('turns Write off when a setting changes', async () => {
    const tab = await openWrite();
    host.settings.set('files.trimTrailingWhitespace', true);
    host.onConfiguration.fire({ affectsConfiguration: () => true });
    const view = await tab.view('ready', ({ write }) => !write);
    expect(view.readOnlyText).toContain('files.trimTrailingWhitespace');
  });

  it('shows the marks of undo, redo and save', async () => {
    const tab = await openWrite();
    await tab.edit(setCell(1, 1, 'x'));
    const one = tab.document.getText();
    await tab.edit(setCell(2, 1, 'y'));
    expect((await tab.view('ready')).changes).toEqual({ count: 2 });
    const { Undo, Redo } = fakeVscode.TextDocumentChangeReason;
    tab.document.setText(one, true, Undo);
    await tab.view('ready', ({ changes }) => changes?.count === 1);
    tab.document.setText(TEXT, false, Undo);
    await tab.view('ready', ({ changes }) => changes === undefined);
    tab.document.setText(one, true, Redo);
    await tab.view('ready', ({ changes }) => changes?.count === 1);
    tab.document.save();
    await tab.view('ready', ({ changes, write }) => changes === undefined && write);
  });

  it('shows no marks of another delimiter', async () => {
    const tab = await openWrite();
    await tab.edit(setCell(1, 1, 'x'));
    const pick = (label: string): void => {
      host.quickPick.mockImplementation((items) =>
        Promise.resolve(items.find((item) => (item as { label: string }).label === label)),
      );
      tab.send({ type: 'pickDelimiter' });
    };
    pick('Pipe');
    const view = await tab.view('ready', ({ details }) => details[0] === 'Pipe');
    expect(view.changes).toEqual({ count: undefined });
    pick('Comma');
    await tab.view('ready', ({ changes }) => changes?.count === 1);
  });

  it('counts from the text on the disk after a reload and a fast click on Write', async () => {
    const tab = await openText(TEXT);
    await tab.view('ready');
    tab.document.setText(TEXT + '4,Dan\n', false);
    await tab.requestAnswer(tab.request({ type: 'setWrite', write: true }));
    expect((await tab.edit(setCell(1, 1, 'x'))).changes).toEqual({ count: 1 });
  });

  it('shows only "Unsaved changes" after a hot exit', async () => {
    const document = putText(FILE, TEXT);
    document.setText(TEXT + '4,Dan\n');
    const tab = await open(document);
    expect((await tab.view('ready')).changes).toEqual({ count: undefined });
  });

  it('sends a view again after it was hidden, and stops after it was closed', async () => {
    const tab = await openWrite();
    const count = tab.views.length;
    tab.send({ type: 'ready' });
    await vi.waitFor(() => {
      expect(tab.views).toHaveLength(count + 1);
    });
    expect((await tab.view('ready')).write).toBe(true);
    tab.close();
    tab.document.setText(TEXT + '4,Dan\n');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(tab.views).toHaveLength(count + 1);
  });
});

describe('table commands', () => {
  const uri = FakeUri.file(FILE);

  it('opens the table and the text of a file', async () => {
    putText(FILE, TEXT);
    await openAsTable(uri);
    host.activeInput = new fakeVscode.TabInputCustom(uri);
    await openTableAsText();
    expect(host.commands).toEqual([
      ['vscode.openWith', uri, 'aitoolbelt.tableText', 1],
      ['vscode.openWith', uri, 'default', 1],
    ]);
  });

  it('opens nothing above 50 MB', async () => {
    putFile(FILE, new Uint8Array(1), { size: 50 * 1024 * 1024 + 1 });
    await openAsTable(uri);
    expect(host.commands).toEqual([]);
    expect(messages()).toEqual(['This file is too large to show as a table. The limit is 50 MB.']);
  });

  it('needs a CSV or TSV file', async () => {
    await openAsTable(FakeUri.file('/data/a.txt'));
    await openTableAsText();
    expect(host.commands).toEqual([]);
    expect(messages()).toHaveLength(2);
  });
});
