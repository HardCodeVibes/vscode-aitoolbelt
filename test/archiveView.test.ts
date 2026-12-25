// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { buildReadyView, nearestFolder, typeLabel } from '../src/archives/archiveView';
import type { ListedEntry } from '../src/archives/listing';
import { ArchiveModel } from '../src/archives/model';
import type { OpenedArchive } from '../src/archives/reader';

function entry(path: string, size?: number): ListedEntry {
  return {
    ...{ path, rawPaths: [path], folder: size === undefined, encrypted: false, method: '' },
    ...(size === undefined ? {} : { size }),
  };
}

function archive(more: Partial<OpenedArchive>): OpenedArchive {
  return {
    ...{ file: '/a/a.zip', listedFile: '/a/a.zip', type: 'zip', split: false, entries: [] },
    stamp: { size: 0, mtimeMs: 0 },
    ...more,
  };
}

const createModel = (): ArchiveModel =>
  new ArchiveModel([
    entry('src/main.ts', 10),
    entry('src/lib/a.ts', 5),
    entry('docs'),
    entry('b', 1),
  ]);

describe('typeLabel', () => {
  it.each([
    ['ZIP', { type: 'zip', file: '/a/a.docx' }],
    ['7Z', { type: '7z' }],
    ['RAR', { type: 'Rar5' }],
    ['TAR.GZ', { type: 'tar', packedIn: 'gzip', file: '/a/a.tgz' }],
    ['TAR.BZ2', { type: 'tar', packedIn: 'bzip2' }],
    ['TAR.XZ', { type: 'tar', packedIn: 'xz' }],
    ['TAR.ZST', { type: 'tar', packedIn: 'zstd' }],
    ['TAR.Z', { type: 'tar', packedIn: 'Z' }],
    ['GZ', { type: 'gzip' }],
    ['WIM', { type: 'wim', file: '/a/a.wim', listedFile: '/a/a.wim' }],
    ['ESD', { type: 'wim', file: '/a/a.wim', listedFile: '/b/A.ESD' }],
    ['SWM', { type: 'wim', file: '/a/a.swm', listedFile: '/a/a.swm' }],
    ['ISO', { type: 'Iso' }],
  ])('is %s', (label, more) => {
    expect(typeLabel(archive(more))).toBe(label);
  });
});

describe('buildReadyView', () => {
  const base = { fileName: 'a.zip', archive: archive({}), write: false, folder: '', search: '' };

  it('shows a folder with the totals of the whole archive', () => {
    const model = createModel();
    model.remove(['b']);
    const view = buildReadyView({ ...base, model, folder: 'src', write: true });
    expect(view).toMatchObject({
      ...{ kind: 'ready', fileName: 'a.zip', typeLabel: 'ZIP', folder: 'src', search: '' },
      ...{ fileCount: 2, totalSize: 15, changeCount: 1, write: true },
    });
    expect(view.rows.map((row) => row.path)).toEqual(['src/lib', 'src/main.ts']);
    expect(view).not.toHaveProperty('readOnlyReason');
    expect(view).not.toHaveProperty('note');
    expect(view).not.toHaveProperty('select');
  });

  it('shows the search in the whole archive, with its exact text', () => {
    const model = createModel();
    const view = buildReadyView({ ...base, model, folder: 'docs', search: 'A.TS' });
    expect(view).toMatchObject({ search: 'A.TS', folder: 'docs' });
    expect(view.rows.map((row) => row.path)).toEqual(['src/lib/a.ts']);
    expect(buildReadyView({ ...base, model, search: ' ' }).search).toBe(' ');
  });

  it('gives the reason, the note and the new entries', () => {
    const select = { id: 2, paths: ['b'] };
    const more = { readOnlyReason: 'split', note: 'n', select } as const;
    expect(buildReadyView({ ...base, model: createModel(), ...more })).toMatchObject(more);
  });
});

describe('nearestFolder', () => {
  it('goes up when the folder is not there', () => {
    const model = createModel();
    expect(nearestFolder(model, 'src/lib')).toBe('src/lib');
    expect(nearestFolder(model, 'docs')).toBe('docs');
    expect(nearestFolder(model, 'src/gone/deep')).toBe('src');
    expect(nearestFolder(model, 'src/main.ts')).toBe('src');
    expect(nearestFolder(model, '../x')).toBe('');
    model.remove(['src/lib']);
    // It is still visible until the save.
    expect(nearestFolder(model, 'src/lib')).toBe('src/lib');
  });
});
