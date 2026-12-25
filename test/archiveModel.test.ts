// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import type { ListedEntry } from '../src/archives/listing';
import { ArchiveModel, type SavePlan } from '../src/archives/model';

function file(path: string, more: Partial<ListedEntry> = {}): ListedEntry {
  const base = { folder: false, size: 10, modified: 1000, encrypted: false, method: 'Store' };
  return { path, rawPaths: [path], ...base, ...more };
}

function folder(path: string, more: Partial<ListedEntry> = {}): ListedEntry {
  return { path, rawPaths: [path], folder: true, encrypted: false, method: '', ...more };
}

const hard = (path: string, target: string): ListedEntry =>
  file(path, { link: { kind: 'hard', target } });

const copy = { copy: '/c/1', size: 5, modified: 2000 };
const copy2 = { copy: '/c/2', size: 6, modified: 3000 };

/** No folder entries, like in many zip files. */
const model = (): ArchiveModel =>
  new ArchiveModel([file('src/a.ts'), file('src/lib/b.ts'), file('README')]);

const names = (m: ArchiveModel, path: string): string[] => m.rows(path).map((r) => r.name);
const marks = (m: ArchiveModel, path: string): Record<string, string | undefined> =>
  Object.fromEntries(m.rows(path).map((r) => [r.name, r.mark]));

/** What 7-Zip lists after the plan was written. */
function written(before: readonly ListedEntry[], plan: SavePlan): ListedEntry[] {
  const gone = (raw: string): boolean =>
    plan.deletes.some((name) => raw === name || raw.startsWith(name + '/'));
  return [
    ...before.filter((entry) => !entry.rawPaths.some(gone)),
    ...plan.adds.map((item) =>
      item.copy === undefined ? folder(item.path) : file(item.path, { size: 5, modified: 2000 }),
    ),
  ];
}

/** Saves like save.ts: keeps the old content, writes the plan, and tells the model. */
function save(m: ArchiveModel, before: readonly ListedEntry[]): ListedEntry[] {
  const kept = new Map(
    m.contentToKeep().map(({ content, rawPath }) => [content, '/kept/' + rawPath]),
  );
  const after = written(before, m.savePlan());
  m.saved(after, kept);
  expect(m.dirty).toBe(false);
  expect(m.changeCount()).toBe(0);
  expect(m.savePlan()).toEqual({ deletes: [], adds: [] });
  return after;
}

function contentOf(m: ArchiveModel, path: string): number {
  const node = m.node(path);
  if (node?.kind !== 'file') {
    throw new Error('Not a file: ' + path);
  }
  return node.content;
}

describe('folders', () => {
  it('shows folders without own entries, folders first', () => {
    expect(names(model(), '')).toEqual(['src', 'README']);
    expect(names(model(), 'src')).toEqual(['lib', 'a.ts']);
    expect(model().node('src')).toEqual({ kind: 'folder' });
    expect(model().node('missing')).toBeUndefined();
    expect(model().children('src').sort()).toEqual(['src/a.ts', 'src/lib']);
    expect(model().dirty).toBe(false);
  });

  it('gives all values of a row', () => {
    const link = { kind: 'symbolic', target: 'x' } as const;
    const m = new ArchiveModel([folder('d', { modified: 7 }), file('d/l', { link })]);
    expect(m.rows('')).toEqual([
      { path: 'd', name: 'd', parent: '', folder: true, modified: 7, mark: undefined },
    ]);
    expect(m.rows('d')).toEqual([
      {
        ...{ path: 'd/l', name: 'l', parent: 'd', folder: false },
        ...{ size: 10, modified: 1000, mark: undefined, link: 'x' },
      },
    ]);
  });

  it('shows no size when it is not known', () => {
    const entry = file('a');
    delete entry.size;
    expect(new ArchiveModel([entry]).rows('')[0]).not.toHaveProperty('size');
  });

  it('works with names of JavaScript objects and with bad names', () => {
    const paths = ['__proto__/constructor', 'constructor', '/abs/x', '../up'];
    const m = new ArchiveModel(paths.map((path) => file(path)));
    expect(names(m, '').sort()).toEqual(['..', '/abs', '__proto__', 'constructor']);
    expect(names(m, '__proto__')).toEqual(['constructor']);
    expect(m.node('toString')).toBeUndefined();
    m.remove(['__proto__']);
    expect(m.savePlan().deletes).toEqual(['__proto__/constructor']);
  });
});

describe('changes', () => {
  it('marks and undoes', () => {
    const m = model();
    const step = m.remove(['src']);
    expect(m.rows('src').map((r) => r.mark)).toEqual(['D', 'D']);
    expect(marks(m, '')).toEqual({ src: 'D', README: undefined });
    expect(m.node('src')).toBeUndefined();
    expect(m.changeCount()).toBe(2);
    expect(step.undo()).toBe('done');
    expect(m.dirty).toBe(false);
    expect(step.redo()).toBe('done');
    expect(m.changeCount()).toBe(2);
  });

  it('shows a change on the parent folders', () => {
    const m = model();
    m.edit('src/lib/b.ts', copy);
    expect(m.rows('')[0]?.mark).toBe('contains');
    expect(m.rows('src/lib')[0]).toMatchObject({ mark: 'M', size: 5, modified: 2000 });
    expect(m.place(contentOf(m, 'src/lib/b.ts'))).toEqual({ in: 'copy', file: '/c/1' });
  });

  it('adds files and folders, and replaces a file', () => {
    const m = model();
    const files = [
      { ...copy, path: 'README' },
      { ...copy2, path: 'n/x' },
    ];
    m.addFiles(files, ['empty', 'src']);
    expect(marks(m, '')).toEqual({ empty: 'A', n: 'A', src: undefined, README: 'M' });
    expect(marks(m, 'n')).toEqual({ x: 'A' });
    expect(m.changeCount()).toBe(3);
  });

  it('removes an added entry from the list', () => {
    const m = model();
    m.addFiles([{ ...copy, path: 'new.ts' }]);
    m.remove(['new.ts']);
    expect(names(m, '')).toEqual(['src', 'README']);
    expect(m.dirty).toBe(false);
  });

  it('restores the parent folder of a restored file', () => {
    const m = new ArchiveModel([folder('src'), file('src/a.ts'), file('src/b.ts')]);
    m.remove(['src']);
    m.restore(['src/a.ts']);
    expect(marks(m, '')).toEqual({ src: 'contains' });
    expect(marks(m, 'src')).toEqual({ 'a.ts': undefined, 'b.ts': 'D' });
    m.restore(['src']);
    expect(m.dirty).toBe(false);
  });

  it('does not throw away an edit when it restores the folder', () => {
    const m = model();
    m.edit('src/a.ts', copy);
    m.remove(['src/lib']);
    m.restore(['src']);
    expect(marks(m, 'src')).toEqual({ lib: undefined, 'a.ts': 'M' });
  });

  it('counts empty folders, but not folders with files', () => {
    const m = new ArchiveModel([folder('d'), file('d/a'), folder('e')]);
    m.remove(['d', 'e']);
    expect(m.changeCount()).toBe(2);
    m.addFiles([{ ...copy, path: 'n/a' }], ['n', 'm']);
    expect(m.changeCount()).toBe(4);
  });

  it('refuses a file where a folder is, and a folder where a file is', () => {
    const m = model();
    expect(() => m.addFiles([{ ...copy, path: 'src' }])).toThrow();
    expect(() => m.addFiles([{ ...copy, path: 'README/x' }])).toThrow();
    expect(() => m.addFiles([], ['README'])).toThrow();
    const both = ['a', 'a/b'].map((path) => ({ ...copy, path }));
    expect(() => m.addFiles(both)).toThrow();
    expect(() => m.edit('src', copy)).toThrow();
    expect(() => m.edit('missing', copy)).toThrow();
    expect(m.dirty).toBe(false);
  });

  it('refuses a restore where something else is now', () => {
    const m = model();
    m.remove(['README', 'src']);
    m.addFiles([{ ...copy, path: 'README/x' }]);
    m.addFiles([{ ...copy, path: 'src' }]);
    expect(() => m.restore(['README'])).toThrow();
    expect(() => m.restore(['src/a.ts'])).toThrow();
    expect(m.savePlan().adds.map((item) => item.path)).toEqual(['README/x', 'src']);
  });

  it('refuses names that cannot be added', () => {
    const bad = ['', '/x', '../x', 'a/', './a', 'a\nb', '__proto__'];
    for (const path of bad) {
      expect(() => model().addFiles([{ ...copy, path }])).toThrow();
      expect(() => model().addFiles([], [path])).toThrow();
    }
  });

  const UNSAVABLE = ['../up', '/abs/x', 'a/../b', 'd/__proto__'];

  it.each(UNSAVABLE)('does not change the file %s, which cannot be written again', (path) => {
    const entries = [file(path)];
    const m = new ArchiveModel(entries);
    expect(() => m.edit(path, copy)).toThrow('cannot be used');
    expect(m.dirty).toBe(false);
    const removed = [{ path, folder: false, size: 10, modified: 1000 }];
    const backup = { version: 1, removed, folders: [], files: [{ ...copy, path }] };
    expect(m.applyBackup(backup)).toBe(false);

    const step = m.remove([path]);
    expect(step.undo()).toBe('done');
    expect(step.redo()).toBe('done');
    save(m, entries);
    expect(step.undo()).toBe('lost');
    expect(m.dirty).toBe(false);
  });

  it('does not bring back a folder with a bad name after a save', () => {
    const m = new ArchiveModel([folder('../up')]);
    const step = m.remove(['../up']);
    m.saved([], new Map());
    expect(step.undo()).toBe('lost');
    expect(m.dirty).toBe(false);
  });

  it('finds files in the whole archive', () => {
    const m = model();
    m.remove(['README']);
    m.addFiles([{ ...copy, path: 'src/lib/Readme.md' }]);
    const found = m.search('readME');
    expect(found.map((r) => [r.path, r.mark])).toEqual([
      ['README', 'D'],
      ['src/lib/Readme.md', 'A'],
    ]);
    expect(m.search('lib/').map((r) => r.name)).toEqual(['b.ts', 'Readme.md']);
    expect(m.search('')).toEqual([]);
  });
});

describe('a file and a folder with the same path', () => {
  const both = [
    [file('x'), folder('x'), file('other')],
    [folder('x'), file('x'), file('other')],
    [file('x'), file('x/y'), file('other')],
  ];

  it.each(both)('shows the folder and never deletes the hidden file (%#)', (...entries) => {
    const m = new ArchiveModel([...entries, file('p/x'), file('p/x/y')]);
    expect(m.rows('').map((r) => [r.name, r.folder])).toContainEqual(['x', true]);
    expect(names(m, '')).toHaveLength(3);
    expect(m.dirty).toBe(false);
    expect(() => m.remove(['x'])).toThrow('same name');
    expect(() => m.remove(['p'])).toThrow('same name');
    m.remove(['other', 'p/x/y']);
    expect(m.savePlan().deletes).toEqual(['other', 'p/x/y']);
  });

  it('never writes over the hidden file', () => {
    const entries = [file('x'), file('x/y')];
    const m = new ArchiveModel(entries);
    m.remove(['x/y']);
    expect(() => m.addFiles([{ ...copy, path: 'x' }])).toThrow('same name');
    expect(m.savePlan()).toEqual({ deletes: ['x/y'], adds: [] });

    const plain = new ArchiveModel([file('x/y')]);
    plain.remove(['x/y']);
    plain.addFiles([{ ...copy, path: 'x' }]);
    const other = new ArchiveModel(entries);
    expect(other.applyBackup(plain.toBackup())).toBe(false);
    expect(other.dirty).toBe(false);
  });

  it('does not touch the hidden file with an undo or redo', () => {
    const m = new ArchiveModel([file('x')]);
    const removeX = m.remove(['x']);
    m.saved([], new Map([[1, '/kept/x']]));
    // Another program writes both.
    m.revert([file('x', { size: 77 }), file('x/y')]);
    m.remove(['x/y']);
    expect(removeX.undo()).toBe('lost');
    expect(m.savePlan()).toEqual({ deletes: ['x/y'], adds: [] });

    const n = new ArchiveModel([]);
    const addFolder = n.addFiles([], ['x']);
    n.saved([folder('x')], new Map());
    n.revert([folder('x'), file('x')]);
    expect(addFolder.undo()).toBe('lost');
    expect(n.dirty).toBe(false);
  });

  it('is fast with many hidden files', () => {
    const paths = Array.from({ length: 20_000 }, (_, i) => 'd/' + String(i));
    const m = new ArchiveModel([
      ...paths.flatMap((path) => [file(path), file(path + '/f')]),
      ...paths.map((path) => file('e' + path)),
    ]);
    const start = performance.now();
    m.remove(paths.map((path) => 'e' + path));
    expect(m.changeCount()).toBe(20_000);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('links', () => {
  it('reads the content of a hard link from its target', () => {
    const target = file('a', { rawPaths: ['./a'] });
    const m = new ArchiveModel([target, hard('h', './a'), hard('i', 'h')]);
    expect(m.place(contentOf(m, 'h'))).toEqual({ in: 'archive', rawPath: './a' });
    expect(m.place(contentOf(m, 'i'))).toEqual({ in: 'archive', rawPath: './a' });
  });

  it('does not hang on hard links in a circle', () => {
    const m = new ArchiveModel([hard('h', 'i'), hard('i', 'h')]);
    expect(names(m, '')).toEqual(['h', 'i']);
  });

  it('refuses to change a file that another hard link needs', () => {
    const m = new ArchiveModel([file('a'), hard('h', 'a')]);
    expect(() => m.remove(['a'])).toThrow('hard link');
    expect(() => m.edit('a', copy)).toThrow('hard link');
    expect(m.dirty).toBe(false);
    m.remove(['a', 'h']);
    expect(() => m.restore(['h'])).toThrow('hard link');
    m.restore(['a', 'h']);
    expect(m.dirty).toBe(false);
  });

  it('brings a hard link back as a normal file, and a symbolic link not at all', () => {
    const symbolic = file('s', { link: { kind: 'symbolic', target: 'a' } });
    const entries = [file('a'), hard('h', 'a'), symbolic];
    const m = new ArchiveModel(entries);
    const first = m.remove(['h']);
    const second = m.remove(['s']);
    expect(m.contentToKeep()).toEqual([{ content: expect.any(Number) as number, rawPath: 'a' }]);
    save(m, entries);
    expect(second.undo()).toBe('lost');
    expect(first.undo()).toBe('done');
    expect(m.node('h')).not.toHaveProperty('link');
    expect(m.savePlan().adds).toEqual([{ path: 'h', copy: '/kept/a' }]);
  });
});

describe('savePlan', () => {
  it('plans a save', () => {
    const m = new ArchiveModel([
      file('README', { rawPaths: ['./README'] }),
      file('src/a.ts', { rawPaths: ['./src/a.ts'] }),
    ]);
    m.remove(['README']);
    m.edit('src/a.ts', copy);
    m.addFiles([], ['new']);
    expect(m.savePlan()).toEqual({
      deletes: ['./README', './src/a.ts'],
      adds: [{ path: 'new' }, { path: 'src/a.ts', copy: '/c/1' }],
    });
  });

  it('deletes all entries with the same name', () => {
    const m = new ArchiveModel([file('a', { rawPaths: ['a', 'a', './a'] })]);
    m.remove(['a']);
    expect(m.savePlan().deletes).toEqual(['./a', 'a']);
  });

  it('does not delete a folder that still has files', () => {
    // The name of a folder would also delete everything in it.
    const m = new ArchiveModel([folder('d'), file('d/a')]);
    m.remove(['d']);
    m.addFiles([{ ...copy, path: 'd/new' }]);
    expect(m.savePlan()).toEqual({ deletes: ['d/a'], adds: [{ path: 'd/new', copy: '/c/1' }] });
  });

  it('replaces a file with a folder and a folder with a file', () => {
    const m = new ArchiveModel([file('f'), folder('d'), file('d/a')]);
    m.remove(['f', 'd']);
    m.addFiles([{ ...copy, path: 'd' }], ['f']);
    expect(m.savePlan()).toEqual({
      deletes: ['d', 'd/a', 'f'],
      adds: [{ path: 'd', copy: '/c/1' }, { path: 'f' }],
    });
  });
});

describe('after a save', () => {
  const entries = [file('src/a.ts'), file('src/lib/b.ts'), file('README')];

  it('undoes a delete', () => {
    const m = new ArchiveModel(entries);
    const contentOfReadme = contentOf(m, 'README');
    const step = m.remove(['README']);
    m.saved(entries.slice(0, 2), new Map([[contentOfReadme, '/kept/1']]));
    expect(m.dirty).toBe(false);
    expect(step.undo()).toBe('done');
    expect(m.savePlan().adds).toEqual([{ path: 'README', copy: '/kept/1' }]);
  });

  it('says "lost" when the content was not kept, and changes nothing', () => {
    const m = new ArchiveModel(entries);
    const step = m.remove(['README', 'src/a.ts']);
    m.saved(entries.slice(1, 2), new Map([[1, '/kept/1']]));
    const before = m.rows('');
    expect(step.undo()).toBe('lost');
    expect(m.dirty).toBe(false);
    expect(m.rows('')).toEqual(before);
  });

  it('delete, save, undo, save, redo', () => {
    const m = new ArchiveModel(entries);
    const step = m.remove(['README']);
    let now = save(m, entries);
    expect(step.undo()).toBe('done');
    expect(marks(m, '')['README']).toBe('A');
    now = save(m, now);
    expect(m.place(contentOf(m, 'README'))).toEqual({ in: 'archive', rawPath: 'README' });
    expect(step.redo()).toBe('done');
    expect(marks(m, '')['README']).toBe('D');
    expect(m.savePlan()).toEqual({ deletes: ['README'], adds: [] });
    now = save(m, now);
    expect(now.map((entry) => entry.path)).not.toContain('README');
    expect(step.undo()).toBe('done');
    expect(m.savePlan().adds).toEqual([{ path: 'README', copy: '/kept/README' }]);
  });

  it('edit, save, undo, save, redo', () => {
    const start = [file('a', { rawPaths: ['./a'] })];
    const m = new ArchiveModel(start);
    const step = m.edit('a', copy);
    let now = save(m, start);
    expect(m.node('a')).toMatchObject({ size: 5, modified: 2000 });
    expect(step.undo()).toBe('done');
    expect(m.rows('')[0]).toMatchObject({ mark: 'M', size: 10 });
    // The new entry has no "./" any more.
    expect(m.savePlan()).toEqual({ deletes: ['a'], adds: [{ path: 'a', copy: '/kept/./a' }] });
    now = save(m, now);
    expect(step.redo()).toBe('done');
    expect(m.savePlan()).toEqual({ deletes: ['a'], adds: [{ path: 'a', copy: '/kept/a' }] });
    save(m, now);
  });

  it('add, save, undo, redo', () => {
    const m = new ArchiveModel(entries);
    const step = m.addFiles([{ ...copy, path: 'n/x' }], ['n']);
    save(m, entries);
    expect(step.undo()).toBe('done');
    expect(marks(m, '')['n']).toBe('D');
    expect(m.savePlan()).toEqual({ deletes: ['n', 'n/x'], adds: [] });
    expect(step.redo()).toBe('done');
    expect(m.dirty).toBe(false);
  });

  it('removes a folder that 7-Zip added on its own with the undo', () => {
    const m = new ArchiveModel(entries);
    const step = m.addFiles([{ ...copy, path: 'n/x' }]);
    // wim stores the parent folders too.
    m.saved([...entries, folder('n'), file('n/x')], new Map());
    expect(m.dirty).toBe(false);
    step.undo();
    expect(m.savePlan().deletes).toEqual(['n', 'n/x']);
    expect(step.redo()).toBe('done');
    expect(m.dirty).toBe(false);
  });

  it('undoes several steps from before and after a save', () => {
    const m = new ArchiveModel(entries);
    const steps = [m.edit('README', copy), m.remove(['src'])];
    let now = save(m, entries);
    steps.push(m.edit('README', copy2), m.addFiles([{ ...copy, path: 'src' }]));
    now = save(m, now);
    expect([...steps].reverse().map((step) => step.undo())).toEqual(Array(4).fill('done'));
    expect(m.search('s').map((r) => r.path)).toEqual(['src', 'src/a.ts', 'src/lib/b.ts'].slice(1));
    expect(m.node('README')).toMatchObject({ size: 10 });
    save(m, now);
    expect(m.node('README')?.kind).toBe('file');
  });

  it('never puts a file and a folder at the same path when a step in between is lost', () => {
    const start = [file('x'), file('z')];
    const m = new ArchiveModel(start);
    const first = m.remove(['x']);
    const second = m.addFiles([
      { ...copy, path: 'x/y' },
      { ...copy2, path: 'z' },
    ]);
    const [x] = m.contentToKeep().filter((item) => item.rawPath === 'x');
    m.saved([file('x/y'), file('z')], new Map([[x?.content ?? -1, '/kept/x']]));
    expect(second.undo()).toBe('lost');
    expect(first.undo()).toBe('lost');
    expect(m.dirty).toBe(false);
  });

  it('shows the values of the new list, also after undo and redo', () => {
    const m = new ArchiveModel([file('a')]);
    const step = m.edit('a', copy);
    m.saved([file('a', { size: 5, encrypted: true })], new Map([[1, '/kept/1']]));
    step.undo();
    step.redo();
    expect(m.node('a')).toMatchObject({ encrypted: true });
  });
});

describe('revert', () => {
  it('drops all changes, and undo works for files that did not change', () => {
    const m = model();
    const steps = [m.remove(['README']), m.edit('src/a.ts', copy)];
    m.revert([file('README'), file('src/a.ts', { size: 99 })]);
    expect(m.dirty).toBe(false);
    expect(names(m, 'src')).toEqual(['a.ts']);
    expect(steps[1]?.undo()).toBe('lost');
    expect(steps[0]?.undo()).toBe('done');
    expect(m.dirty).toBe(false);
  });
});

describe('undo and redo after another program changed the archive', () => {
  const foreign = file('x', { size: 77 });
  const expectLost = (m: ArchiveModel, run: () => string): void => {
    expect(run()).toBe('lost');
    expect(m.savePlan()).toEqual({ deletes: [], adds: [] });
    expect(m.node('x')).toMatchObject({ size: 77 });
  };

  it('does not delete the new file with the undo of an add', () => {
    const m = new ArchiveModel([]);
    const step = m.addFiles([{ ...copy, path: 'x' }]);
    save(m, []);
    m.revert([foreign]);
    expectLost(m, () => step.undo());
  });

  it('does not delete the new file with the redo of a delete', () => {
    const m = new ArchiveModel([file('x')]);
    const step = m.remove(['x']);
    step.undo();
    m.revert([foreign]);
    expectLost(m, () => step.redo());
  });

  it('does not replace the new file with the undo or redo of an edit', () => {
    const m = new ArchiveModel([file('x')]);
    const step = m.edit('x', copy);
    step.undo();
    m.revert([foreign]);
    expectLost(m, () => step.redo());

    const n = new ArchiveModel([file('x')]);
    const edited = n.edit('x', copy);
    save(n, [file('x')]);
    n.revert([foreign]);
    expectLost(n, () => edited.undo());
  });

  it('does not bring a changed file back that was deleted', () => {
    const m = new ArchiveModel([file('x')]);
    const step = m.edit('x', copy);
    step.undo();
    m.revert([]);
    expect(step.redo()).toBe('lost');
    expect(m.dirty).toBe(false);
  });
});

describe('backup', () => {
  const entries = [folder('d'), file('d/a'), file('b'), file('c'), folder('e')];
  const restart = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

  function changed(): ArchiveModel {
    const m = new ArchiveModel(entries);
    m.remove(['d', 'e']);
    m.edit('b', copy);
    m.addFiles([{ ...copy2, path: 'n/x' }], ['m']);
    return m;
  }

  it('survives a backup', () => {
    const before = changed();
    const after = new ArchiveModel(entries);
    expect(after.applyBackup(restart(before.toBackup()))).toBe(true);
    for (const path of ['', 'd', 'n']) {
      expect(after.rows(path)).toEqual(before.rows(path));
    }
    expect(after.savePlan()).toEqual(before.savePlan());
    expect(after.changeCount()).toBe(before.changeCount());
  });

  it('refuses a backup of another state of the archive', () => {
    const backup = restart(changed().toBackup());
    const other = [
      entries.filter((entry) => entry.path !== 'b'),
      entries.map((entry) => (entry.path === 'b' ? file('b', { size: 11 }) : entry)),
      [...entries, file('n')],
      [...entries, file('m')],
    ];
    for (const list of other) {
      const m = new ArchiveModel(list);
      expect(m.applyBackup(backup)).toBe(false);
      expect(m.dirty).toBe(false);
    }
  });

  it('refuses values that are no backup', () => {
    const files = (value: object): object => ({
      version: 1,
      removed: [],
      folders: [],
      files: [value],
    });
    const values = [
      ...[null, 1, 'x', [], {}, { version: 2, removed: [], folders: [], files: [] }],
      ...[files({ path: 'x' }), files({ ...copy, path: '../x' }), files({ ...copy, path: 1 })],
      { version: 1, removed: [null], folders: [], files: [] },
      { version: 1, removed: [], folders: [1], files: [] },
    ];
    for (const value of values) {
      const m = new ArchiveModel(entries);
      expect(m.applyBackup(value)).toBe(false);
      expect(m.dirty).toBe(false);
    }
  });
});

it('is fast', () => {
  const entries = Array.from({ length: 100_000 }, (_, i) =>
    file((i % 2 === 0 ? '' : 'd' + String(i % 1000) + '/') + 'file' + String(i) + '.txt'),
  );
  const start = performance.now();
  const m = new ArchiveModel(entries);
  expect(m.rows('')).toHaveLength(50_500);
  expect(m.search('FILE')).toHaveLength(100_000);
  expect(performance.now() - start).toBeLessThan(2000);
});

describe('the mode of a file', () => {
  const start = (): ArchiveModel =>
    new ArchiveModel([
      file('run.sh', { mode: 0o755 }),
      file('link', { mode: 0o777, link: { kind: 'symbolic', target: 'x' } }),
    ]);

  it('stays when the file is edited or replaced', () => {
    const m = start();
    m.edit('run.sh', copy);
    expect(m.node('run.sh')).toMatchObject({ mode: 0o755 });
    m.addFiles([{ path: 'run.sh', ...copy2 }]);
    expect(m.node('run.sh')).toMatchObject({ mode: 0o755 });
  });

  it('is not known for a new file, and not taken from a link', () => {
    const m = start();
    m.addFiles([
      { path: 'new', ...copy },
      { path: 'link', ...copy },
    ]);
    expect(m.node('new')).not.toHaveProperty('mode');
    expect(m.node('link')).not.toHaveProperty('mode');
  });

  it('is in the backup', () => {
    const m = start();
    m.edit('run.sh', copy);
    const other = start();
    expect(other.applyBackup(JSON.parse(JSON.stringify(m.toBackup())))).toBe(true);
    expect(other.node('run.sh')).toMatchObject({ mode: 0o755 });
  });
});
