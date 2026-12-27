// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/boardVscode')>('./helpers/boardVscode')
  ).fakeVscode(),
);

import { BoardService } from '../src/boards/boardService';
import { emptyBoard, writeBoard } from '../src/boards/format';
import { LIMITS, type Actor, type Board, type BoardOperation } from '../src/boards/types';
import { type FakeDocument, host, openDocument, resetHost, uriOf } from './helpers/boardVscode';

const user: Actor = { kind: 'user', name: 'Sam' };
const agent: Actor = { kind: 'agent', name: 'Claude Code' };
const noLinks = process.platform === 'win32';
const CHANGED = 'The file has just changed on disk. Nothing was written.';

let root: string;
let folder: string;
let file: string;
let uri: vscode.Uri;
let service: BoardService;

const add = (title: string): BoardOperation => ({ op: 'add', type: 'task', title });
const disk = (): Promise<string> => fs.readFile(file, 'utf8');
const boardOnDisk = async (): Promise<Board> => JSON.parse(await disk()) as Board;
const titles = async (): Promise<string[]> => (await boardOnDisk()).cards.map((c) => c.title);
const open = (): Promise<FakeDocument> => openDocument(uriOf(file));
const at = (name: string): vscode.Uri => uriOf(name) as unknown as vscode.Uri;
const real = (document: FakeDocument): vscode.TextDocument =>
  document as unknown as vscode.TextDocument;

function errorOf(result: { ok: true } | { ok: false; error: string }): string {
  expect(result.ok).toBe(false);
  const text = result.ok ? '' : result.error;
  expect(text).not.toBe('');
  expect(text).not.toContain(root);
  return text;
}

beforeEach(async () => {
  resetHost();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-board-')));
  folder = path.join(root, 'env', 'workspace', '.aitools', 'boards');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(root, 'env', 'docker-compose.yaml'), '');
  host.progress.folders = [{ uri: uriOf(root, 'env'), name: 'env' }];
  file = path.join(folder, 'shop.ai-board');
  uri = at(file);
  await fs.writeFile(file, writeBoard(emptyBoard('Shop'), ''));
  service = new BoardService();
});

afterEach(async () => {
  service.dispose();
  await fs.rm(root, { recursive: true, force: true });
});

describe('apply', () => {
  it('keeps a saved card when the file cannot be read once after the save', async () => {
    const document = await open();
    host.duringWrite = () => {
      host.beforeRead = () => {
        throw new Error('EIO');
      };
    };
    expect(errorOf(await service.apply(uri, [add('One')], user))).toContain('not clear');
    expect(await titles()).toEqual(['One']);
    expect(document.getText()).toBe(await disk());
  });

  it('writes the file, also without a tab', async () => {
    const result = await service.apply(uri, [add('One')], agent);
    expect(result).toMatchObject({ ok: true, added: [{ id: 1 }] });
    expect(await titles()).toEqual(['One']);
    const document = await open();
    expect(document.isDirty).toBe(false);
    expect(document.undoCount).toBe(1);
  });

  it('runs one after the other', async () => {
    await Promise.all([
      service.apply(uri, [add('One')], user),
      service.apply(uri, [add('Two')], agent),
    ]);
    const { cards } = await boardOnDisk();
    expect(cards.map(({ id, title }) => [id, title])).toEqual([
      [1, 'One'],
      [2, 'Two'],
    ]);
  });

  it('goes on after an error, and keeps no queue', async () => {
    host.applyEdit.mockRejectedValueOnce(new Error(file));
    const results = await Promise.all([
      service.apply(uri, [add('One')], user),
      service.apply(uri, [add('Two')], user),
      service.read(at(path.join(folder, 'none.ai-board'))),
    ]);
    expect(results.map(({ ok }) => ok)).toEqual([false, true, false]);
    expect(await titles()).toEqual(['Two']);
    await vi.waitFor(() => {
      expect((service as unknown as { queues: Map<string, unknown> }).queues.size).toBe(0);
    });
  });

  it('changes nothing while there is unsaved typing', async () => {
    const before = await disk();
    const document = await open();
    document.type(before + ' {');
    expect(errorOf(await service.apply(uri, [add('One')], user))).toContain('unsaved');
    expect(document.getText()).toBe(before + ' {');
    expect(await disk()).toBe(before);
    expect(await service.read(uri)).toMatchObject({ ok: false, reason: 'typing' });
  });

  it('does not write over a file that is newer than the document', async () => {
    await open();
    const newer = writeBoard(emptyBoard('Newer'), '');
    await fs.writeFile(file, newer);
    expect(errorOf(await service.apply(uri, [add('One')], user))).toBe(CHANGED);
    expect(await disk()).toBe(newer);
    expect(host.applyEdit).not.toHaveBeenCalled();
    // Readers get what is in the file.
    expect(await service.read(uri)).toMatchObject({ ok: true, board: { title: 'Newer' } });
  });

  it.each([
    ['merge conflict markers', '<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> x\n', 'broken'],
    ['a file that is cut off', '{ "version": 1, "cards": [', 'broken'],
    ['a newer version', '{ "version": 2 }', 'newer'],
    ['a broken rule', '{ "version": 1, "cards": 1 }', 'rules'],
    ['a file without a version', '{}', 'rules'],
    ['bytes that are no UTF-8', Uint8Array.from([0x7b, 0xff, 0x7d]), 'broken'],
  ])('writes not one byte into %s', async (_name, content, reason) => {
    await fs.writeFile(file, content);
    const before = await fs.readFile(file);
    expect(await service.read(uri)).toMatchObject({ ok: false, reason });
    errorOf(await service.apply(uri, [add('One')], user));
    expect(host.applyEdit).not.toHaveBeenCalled();
    expect(host.writeFile).not.toHaveBeenCalled();
    expect(await fs.readFile(file)).toEqual(before);
  });

  it('takes the change back when the save fails', async () => {
    const before = await disk();
    host.save.mockResolvedValueOnce(false);
    errorOf(await service.apply(uri, [add('One')], user));
    expect((await open()).getText()).toBe(before);
    expect(await disk()).toBe(before);
    expect(await service.read(uri)).toMatchObject({ ok: true });
    expect(await service.apply(uri, [add('One')], user)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(['One']);
    host.save.mockRejectedValueOnce(new Error(file));
    errorOf(await service.apply(uri, [add('Two')], user));
    expect(await titles()).toEqual(['One']);
  });

  it('says that there are unsaved changes when the change cannot be taken back', async () => {
    const before = await disk();
    host.save.mockResolvedValueOnce(false);
    const [normal] = [host.applyEdit.getMockImplementation()];
    host.applyEdit
      .mockImplementationOnce((edit) => normal?.(edit) ?? Promise.resolve(false))
      .mockResolvedValueOnce(false);
    expect(errorOf(await service.apply(uri, [add('One')], user))).toContain('unsaved changes');
    expect(await disk()).toBe(before);
  });

  it('keeps what the user types while the save fails', async () => {
    host.save.mockImplementationOnce((document) => {
      document.type(document.getText() + 'typed');
      return Promise.resolve(false);
    });
    expect(errorOf(await service.apply(uri, [add('One')], user))).toContain('unsaved changes');
    expect((await open()).getText()).toMatch(/typed$/);
  });

  it('keeps what the user types between the check and the edit', async () => {
    const before = await disk();
    const document = await open();
    host.beforeEdit = () => {
      document.type(before + 'typed');
    };
    expect(errorOf(await service.apply(uri, [add('One')], user))).toContain('unsaved changes');
    expect(document.getText()).toBe(before + 'typed');
    expect(host.save).not.toHaveBeenCalled();
    expect(await disk()).toBe(before);
  });

  it('leaves the newer text in the document when the file changes before the save', async () => {
    const newer = writeBoard(emptyBoard('Newer'), '');
    host.save.mockImplementationOnce(async () => {
      await fs.writeFile(file, newer);
      return false;
    });
    expect(errorOf(await service.apply(uri, [add('One')], user))).toBe(CHANGED);
    expect(await disk()).toBe(newer);
    expect((await open()).getText()).toBe(newer);
  });

  /** Runs after the edit is in the document, while the service looks at the disk before the save. */
  const beforeSave = (run: (document: FakeDocument) => void | Promise<void>): void => {
    host.beforeEdit = () => {
      host.beforeEdit = undefined;
      host.beforeRead = () => {
        return run([...host.documents.values()][0] as FakeDocument);
      };
    };
  };

  it('does not save what the user types between the edit and the save', async () => {
    const before = await disk();
    beforeSave((document) => {
      document.type(document.getText() + 'typed');
    });
    expect(errorOf(await service.apply(uri, [add('One')], user))).toContain('unsaved changes');
    expect(host.save).not.toHaveBeenCalled();
    expect(await disk()).toBe(before);
    expect((await open()).getText()).toMatch(/One[^]*typed$/);
  });

  it('reports no success after an undo between the edit and the save', async () => {
    const before = await disk();
    beforeSave((document) => {
      document.undo();
    });
    errorOf(await service.apply(uri, [add('One')], user));
    expect(host.save).not.toHaveBeenCalled();
    expect(await disk()).toBe(before);
    expect((await open()).getText()).toBe(before);
    expect(await service.apply(uri, [add('One')], user)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(['One']);
  });

  it('reports no success when typing or an undo gets into the save', async () => {
    host.save.mockImplementationOnce((document) => {
      document.undo();
      return Promise.resolve(true);
    });
    errorOf(await service.apply(uri, [add('One')], user));
    expect(await titles()).toEqual([]);
    host.save.mockImplementationOnce((document) => {
      document.type(document.getText() + 'typed');
      return Promise.resolve(true);
    });
    const error = errorOf(await service.apply(uri, [add('One')], user));
    expect(error).not.toContain('Nothing was written');
    expect(await disk()).toMatch(/typed$/);
  });

  it('does not say that nothing was written when auto save writes the typed text', async () => {
    beforeSave(async (document) => {
      document.type(document.getText().replace('Shop', 'Shop1'));
      await document.save();
    });
    const error = errorOf(await service.apply(uri, [add('One')], agent));
    expect(await titles()).toEqual(['One']);
    expect(error).toContain('Read the board');
    expect(error).not.toContain('Nothing was written');
  });

  it('does not say that nothing was written when the user types before and in the write', async () => {
    host.save.mockImplementationOnce((document) => {
      document.type(document.getText().replace('Shop', 'Shop1'));
      return Promise.resolve(true);
    });
    host.duringWrite = (document) => {
      document.type(document.getText().replace('Shop1', 'Shop12'));
    };
    const error = errorOf(await service.apply(uri, [add('One')], agent));
    expect(await boardOnDisk()).toMatchObject({ title: 'Shop1', cards: [{ title: 'One' }] });
    expect(error).toContain('may have only a part of this change');
    expect((await open()).getText()).toContain('Shop12');
  });

  it('reports success when the user types only during the write', async () => {
    host.duringWrite = (document) => {
      document.type(document.getText() + 'typed');
    };
    expect(await service.apply(uri, [add('One')], user)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(['One']);
    expect((await open()).getText()).toMatch(/typed$/);
  });

  it('does not say that nothing was written when the file is gone after the edit', async () => {
    beforeSave(() => {
      fsSync.rmSync(file);
    });
    const error = errorOf(await service.apply(uri, [add('One')], user));
    expect(error).not.toContain('Nothing was written');
    expect(host.save).not.toHaveBeenCalled();
    expect((await open()).getText()).not.toContain('One');
  });

  it('accepts a formatter that runs in the save', async () => {
    host.save.mockImplementationOnce((document) => {
      document.type(JSON.stringify(JSON.parse(document.getText())));
      return Promise.resolve(true);
    });
    expect(await service.apply(uri, [add('One')], user)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(['One']);
  });

  it('works again after "changed on disk", when VS Code has loaded the file', async () => {
    const document = await open();
    await fs.writeFile(file, writeBoard(emptyBoard('Much newer'), ''));
    expect(errorOf(await service.apply(uri, [add('One')], user))).toBe(CHANGED);
    await document.reload();
    expect(await service.apply(uri, [add('One')], user)).toMatchObject({ ok: true });
    expect(await boardOnDisk()).toMatchObject({ title: 'Much newer', cards: [{ title: 'One' }] });
  });

  it('says how to go on when VS Code refuses each save after "changed on disk"', async () => {
    const newer = writeBoard(emptyBoard('Much newer'), '');
    host.beforeEdit = () => {
      host.beforeEdit = undefined;
      fsSync.writeFileSync(file, newer);
    };
    expect(errorOf(await service.apply(uri, [add('One')], user))).toBe(CHANGED);
    const document = await open();
    expect([document.isDirty, document.getText()]).toEqual([true, newer]);
    for (let call = 0; call < 2; call++) {
      const error = errorOf(await service.apply(uri, [add('One')], user));
      expect(error).toContain('"File: Revert File"');
      expect(error).toContain('Nothing was written');
      expect(await disk()).toBe(newer);
    }
    await document.revert();
    expect(await service.apply(uri, [add('One')], user)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(['One']);
  });

  it('does not save when the file changes during the edit', async () => {
    const newer = (await disk()).replace('Shop', 'Pohs');
    host.beforeEdit = () => {
      host.beforeEdit = undefined;
      fsSync.writeFileSync(file, newer);
    };
    expect(errorOf(await service.apply(uri, [add('One')], user))).toBe(CHANGED);
    expect(host.save).not.toHaveBeenCalled();
    expect(await disk()).toBe(newer);
  });

  it.skipIf(noLinks)('does not save when the file becomes a link during the edit', async () => {
    const before = await disk();
    const outside = path.join(root, 'outside.ai-board');
    host.beforeEdit = () => {
      host.beforeEdit = undefined;
      fsSync.renameSync(file, outside);
      fsSync.symlinkSync(outside, file);
    };
    errorOf(await service.apply(uri, [add('One')], agent));
    expect(host.save).not.toHaveBeenCalled();
    expect(await fs.readFile(outside, 'utf8')).toBe(before);
  });

  it('writes nothing in an untrusted window', async () => {
    const before = await disk();
    host.progress.trusted = false;
    errorOf(await service.apply(uri, [add('One')], user));
    errorOf(await service.create(at(path.join(folder, 'x.ai-board')), undefined, [], user));
    expect(await service.read(uri)).toMatchObject({ ok: false, reason: 'untrusted' });
    expect(await disk()).toBe(before);
    expect(await fs.readdir(folder)).toEqual(['shop.ai-board']);
  });

  it('gives back the refusal of an operation, and writes nothing', async () => {
    await service.apply(uri, [add('One')], user);
    const before = await disk();
    const result = await service.apply(uri, [{ op: 'edit', id: 1, rev: 'old', title: 'X' }], agent);
    expect(result).toMatchObject({ ok: false, stale: 1 });
    expect(await disk()).toBe(before);
  });

  it('writes nothing when nothing is different', async () => {
    const result = await service.apply(uri, [{ op: 'board', title: 'Shop' }], user);
    expect(result).toMatchObject({ ok: true });
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('refuses a text above the limit, counted in bytes', async () => {
    const base = writeBoard(emptyBoard('Shop'), '');
    // One character of this text has 3 bytes. The file is below the limit before the change.
    const filler = '€'.repeat(Math.floor((LIMITS.fileBytes - base.length - 200) / 3));
    await fs.writeFile(
      file,
      base.replace('"version": 1,', '"version": 1,\n  "x": "' + filler + '",'),
    );
    const before = await disk();
    expect(await service.read(uri)).toMatchObject({ ok: true });
    const operation = { ...add('Big'), description: '€'.repeat(200) } as BoardOperation;
    expect(errorOf(await service.apply(uri, [operation], user))).toContain('5 MB');
    expect(host.applyEdit).not.toHaveBeenCalled();
    expect(await disk()).toBe(before);
  });

  it.each([
    ['a BOM', (text: string) => '\u{feff}' + text],
    ['CRLF', (text: string) => text.replace(/\n/g, '\r\n')],
    ['mixed line breaks', (text: string) => text.replace(/\n/, '\r\n')],
  ])('works again and again with %s', async (name, change) => {
    await fs.writeFile(file, change(await disk()));
    expect(await service.read(uri)).toMatchObject({ ok: true });
    expect(await service.apply(uri, [add('One')], user)).toMatchObject({ ok: true });
    expect(await service.apply(uri, [add('Two')], user)).toMatchObject({ ok: true });
    const text = await disk();
    expect(text.startsWith('\u{feff}')).toBe(name === 'a BOM');
    expect(/(?<!\r)\n/.test(text)).toBe(name !== 'CRLF');
    expect((JSON.parse(text.replace('\u{feff}', '')) as Board).cards).toHaveLength(2);
  });

  it('refuses a document with another encoding', async () => {
    (await open()).encoding = 'windows1252';
    expect(errorOf(await service.apply(uri, [add('One')], user))).toContain('UTF-8');
    expect(await service.read(uri)).toMatchObject({ ok: false, reason: 'rules' });
  });

  it('writes into an empty file', async () => {
    await fs.writeFile(file, '');
    expect(await service.read(uri)).toMatchObject({ ok: true, board: { cards: [] } });
    expect(await service.apply(uri, [add('One')], user)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(['One']);
  });

  it.skipIf(noLinks)('sees unsaved typing and changes through a link to the file', async () => {
    const link = path.join(root, 'link.ai-board');
    await fs.symlink(file, link);
    const [first, second] = await Promise.all([
      service.apply(uri, [add('One')], user),
      service.apply(at(link), [add('Two')], user),
    ]);
    expect([first.ok, second.ok]).toEqual([true, true]);
    // Each call looks up its real path first, so the calls through two paths have no fixed order.
    const order = await titles();
    expect([...order].sort()).toEqual(['One', 'Two']);
    // The document of the first change does not know the second one.
    const older = order[0] === 'One' ? uri : at(link);
    expect(errorOf(await service.apply(older, [add('Three')], user))).toBe(CHANGED);
    (await openDocument(uriOf(link))).type('{');
    expect(await service.read(uri)).toMatchObject({ ok: false, reason: 'typing' });
  });

  it.skipIf(noLinks)('checks the path of an agent again', async () => {
    const outside = path.join(root, 'outside.ai-board');
    await fs.rename(file, outside);
    await fs.symlink(outside, file);
    const before = await fs.readFile(outside, 'utf8');
    errorOf(await service.apply(uri, [add('One')], agent));
    errorOf(await service.create(at(path.join(root, 'x.ai-board')), undefined, [], agent));
    expect(await fs.readFile(outside, 'utf8')).toBe(before);
    expect(await fs.readdir(root)).not.toContain('x.ai-board');
  });
});

describe('read', () => {
  it('says why there is no board', async () => {
    const none = await service.read(at(path.join(folder, 'none.ai-board')));
    expect(none).toMatchObject({ ok: false, reason: 'missing' });
    expect(JSON.stringify(none)).not.toContain(root);
    await fs.writeFile(file, Buffer.alloc(LIMITS.fileBytes + 1, ' '));
    expect(await service.read(uri)).toMatchObject({ ok: false, reason: 'large' });
    errorOf(await service.apply(uri, [add('One')], user));
    expect(host.documents.size).toBe(0);
  });

  it('does not count a document with the text of the file as unsaved', async () => {
    (await open()).isDirty = true;
    expect(await service.read(uri)).toMatchObject({ ok: true });
  });
});

describe('create', () => {
  it('writes a new board, and its folder', async () => {
    const target = path.join(folder, 'new', 'deep', 'a.ai-board');
    const result = await service.create(at(target), 'New', [add('One')], agent);
    expect(result).toMatchObject({ ok: true, added: [{ id: 1 }] });
    const text = await fs.readFile(target, 'utf8');
    expect(JSON.parse(text)).toMatchObject({ version: 1, title: 'New', cards: [{ title: 'One' }] });
    expect(await fs.readdir(path.dirname(target))).toEqual(['a.ai-board']);
  });

  it.each(['', 'text'])('does not touch an existing file with the text %j', async (text) => {
    await fs.writeFile(file, text);
    expect(errorOf(await service.create(uri, 'New', [], user))).toContain('already exists');
    expect(await disk()).toBe(text);
  });

  it('does not replace a file that appears in the meantime', async () => {
    const target = path.join(folder, 'a.ai-board');
    host.writeFile.mockImplementationOnce(async (temporary, data) => {
      await fs.writeFile(temporary.fsPath, data);
      await fs.writeFile(target, 'other');
    });
    expect(errorOf(await service.create(at(target), 'New', [], user))).toContain('already exists');
    expect(await fs.readFile(target, 'utf8')).toBe('other');
    expect((await fs.readdir(folder)).sort()).toEqual(['a.ai-board', 'shop.ai-board']);
  });

  it('makes one board of two calls at the same time', async () => {
    const target = at(path.join(folder, 'a.ai-board'));
    const results = await Promise.all([
      service.create(target, 'One', [], user),
      service.create(target, 'Two', [], user),
    ]);
    expect(results.map(({ ok }) => ok)).toEqual([true, false]);
    expect(await service.read(target)).toMatchObject({ ok: true, board: { title: 'One' } });
  });

  it('creates no folder when the operations are refused', async () => {
    const target = at(path.join(folder, 'new', 'a.ai-board'));
    errorOf(await service.create(target, 'New', [{ op: 'delete', id: 9 }], user));
    errorOf(await service.create(target, 'a\nb', [], user));
    expect(await fs.readdir(folder)).toEqual(['shop.ai-board']);
  });

  it('gives an error without a path when the write fails', async () => {
    host.writeFile.mockRejectedValueOnce(new Error(file));
    errorOf(await service.create(at(path.join(folder, 'a.ai-board')), 'New', [], user));
    expect(await fs.readdir(folder)).toEqual(['shop.ai-board']);
  });
});

describe('saveUndo', () => {
  /** Like the editor: with the text of the step. */
  const saveUndo = (document: FakeDocument): Promise<boolean> =>
    service.saveUndo(real(document), document.getText());

  it('leaves a later step alone, without a warning', async () => {
    await service.apply(uri, [add('One')], user);
    const after = await disk();
    const document = await open();
    document.undo();
    const step = document.getText();
    document.type(step + '\n');
    expect(await service.saveUndo(real(document), step)).toBe(false);
    expect(await disk()).toBe(after);
    expect(warnings()).toEqual([]);
  });

  const warnings = (): unknown[][] => host.progress.message.mock.calls;

  it('saves an undo and a redo, also when the document does not say that it is unsaved', async () => {
    const before = await disk();
    await service.apply(uri, [add('One')], agent);
    const after = await disk();
    const document = await open();
    const saves: Promise<boolean>[] = [];
    const seen: boolean[] = [];
    host.progress.changeDocument.event(() => {
      seen.push(document.isDirty);
      saves.push(saveUndo(document));
    });
    document.undo();
    await Promise.all(saves);
    expect(await disk()).toBe(before);
    document.redo();
    await Promise.all(saves);
    expect(await disk()).toBe(after);
    expect(seen).toEqual([false, false]);
    expect(warnings()).toEqual([]);
  });

  it('saves several quick undos', async () => {
    const before = await disk();
    await service.apply(uri, [add('One')], user);
    await service.apply(uri, [add('Two')], user);
    const document = await open();
    document.undo();
    const first = saveUndo(document);
    document.undo();
    await Promise.all([first, saveUndo(document)]);
    expect(await disk()).toBe(before);
    expect(document.isDirty).toBe(false);
  });

  it('does not write over a newer file', async () => {
    await service.apply(uri, [add('One')], user);
    const document = await open();
    const newer = (await disk()).replace('One', 'Two');
    await fs.writeFile(file, newer);
    document.undo();
    await saveUndo(document);
    expect(await disk()).toBe(newer);
    expect(warnings()).toHaveLength(1);
  });

  it('knows a save by the user', async () => {
    await service.apply(uri, [add('One')], user);
    const document = await open();
    document.type(document.getText().replace('One', 'Two'));
    await document.save();
    document.undo();
    await saveUndo(document);
    expect(await titles()).toEqual(['One']);
  });

  it('does not write half of a typed text', async () => {
    const document = await open();
    const text = document.getText();
    document.type('{ "version"');
    document.type(text + '\n');
    await document.save();
    await service.read(uri);
    document.undo();
    await saveUndo(document);
    expect(await disk()).toBe(text + '\n');
    expect(warnings()).toHaveLength(1);
  });

  it('tells the user when the save fails, and does not bring back a deleted file', async () => {
    await service.apply(uri, [add('One')], user);
    const document = await open();
    document.undo();
    host.save.mockResolvedValueOnce(false);
    await saveUndo(document);
    expect(await titles()).toEqual(['One']);
    await fs.rm(file);
    await saveUndo(document);
    await expect(disk()).rejects.toThrow();
    expect(warnings()).toHaveLength(2);
  });

  it('does not save with another encoding', async () => {
    await service.apply(uri, [add('One')], user);
    const document = await open();
    document.encoding = 'windows1252';
    document.undo();
    await saveUndo(document);
    expect(await titles()).toEqual(['One']);
    expect(warnings()).toHaveLength(1);
  });

  it('does not save a file above the limit', async () => {
    // The text has exactly the allowed size. The BOM makes the file larger.
    const text = '{"version":1,"x":"","cards":[]}';
    const large = text.replace('""', '"' + 'x'.repeat(LIMITS.fileBytes - text.length) + '"');
    await fs.writeFile(file, '\u{feff}' + text);
    const document = await open();
    document.type(large);
    document.type(text);
    await document.save();
    document.undo();
    await saveUndo(document);
    expect((await fs.stat(file)).size).toBeLessThan(100);
    expect(warnings()).toHaveLength(1);
  });

  it('tells the user when half of a typed text gets into the save', async () => {
    await service.apply(uri, [add('One')], user);
    const document = await open();
    document.undo();
    host.save.mockImplementationOnce(() => {
      document.type('{ "version"');
      return Promise.resolve(true);
    });
    await saveUndo(document);
    expect(warnings()).toHaveLength(1);
  });

  it('saves the next undo that comes during the write', async () => {
    const before = await disk();
    await service.apply(uri, [add('One')], user);
    await service.apply(uri, [add('Two')], user);
    const document = await open();
    let second: Promise<boolean> | undefined;
    const written: number[] = [];
    host.duringWrite = () => {
      written.push((JSON.parse(fsSync.readFileSync(file, 'utf8')) as Board).cards.length);
      document.undo();
      second = saveUndo(document);
    };
    document.undo();
    await saveUndo(document);
    await second;
    expect(written).toEqual([1]);
    expect(await disk()).toBe(before);
    expect(document.isDirty).toBe(false);
    expect(warnings()).toEqual([]);
  });

  it('knows the text of the file, not the text that is typed during a save', async () => {
    await service.apply(uri, [add('One')], user);
    const document = await open();
    const other = document.getText().replace('One', 'Three');
    document.type(document.getText().replace('One', 'Two'));
    host.duringWrite = () => {
      document.type(other);
    };
    await document.save();
    await service.read(uri);
    // Another window writes the same text as the typed one. It is not from this document.
    await fs.writeFile(file, other);
    document.undo();
    await saveUndo(document);
    expect(await disk()).toBe(other);
    expect(warnings()).toEqual([
      ['warning', 'The board was not saved, because its file has changed on disk.'],
    ]);
  });

  it('reads the file also when the save throws', async () => {
    await service.apply(uri, [add('One')], user);
    const document = await open();
    document.undo();
    host.save.mockRejectedValueOnce(new Error(file));
    await saveUndo(document);
    expect(warnings()).toEqual([
      ['warning', 'The board could not be saved. It has unsaved changes.'],
    ]);
  });

  it('waits for a change that is running', async () => {
    const before = await disk();
    await service.apply(uri, [add('One')], user);
    const document = await open();
    const running = service.apply(uri, [add('Two')], user);
    const undo = saveUndo(document);
    expect((await running).ok).toBe(true);
    await undo;
    expect(await titles()).toEqual(['One', 'Two']);
    expect(before).not.toBe(await disk());
  });
});

describe('authorOfUndo', () => {
  it('knows who made the change that was taken back', async () => {
    const texts = [await disk()];
    await service.apply(uri, [add('One')], agent);
    texts.push(await disk());
    await service.apply(uri, [{ op: 'delete', id: 1 }], user);
    texts.push(await disk());
    const [start = '', one = '', none = ''] = texts;
    expect(service.authorOfUndo(one, start)).toEqual(agent);
    expect(service.authorOfUndo(none, one)).toEqual(user);
    // A redo, and a text that is not from this service.
    expect(service.authorOfUndo(start, one)).toBeUndefined();
    expect(service.authorOfUndo('x', 'y')).toBeUndefined();
  });
});
