// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { CanceledError } from '../src/archives/engine/client';
import { ENGLISH, type L10n } from '../src/archives/l10n';
import { ArchiveModel } from '../src/archives/model';
import { ArchiveError, UNKNOWN_WARNING, openArchive } from '../src/archives/reader';
import { SaveCheckError, checkEntries } from '../src/archives/saveCheck';
import {
  addLabel,
  cannotKeepQuestion,
  changedOnDiskQuestion,
  errorText,
  extractReport,
  extractSummary,
  itemLabel,
  otherZipQuestion,
  viewNote,
} from '../src/archives/texts';
import { messageText } from '../src/archives/visibleText';
import { tempDir, testEngine } from './helpers/sevenZip';

const text = (error: unknown): string => errorText(ENGLISH, error);
/** Shows the text after it from right to left. */
const MARK = String.fromCodePoint(0x202e);

describe('errorText', () => {
  it('explains each code', () => {
    expect(text(new ArchiveError('passwordNeeded'))).toBe('This archive needs a password.');
    expect(text(new ArchiveError('wrongPassword', 'ERROR: x'))).toBe('The password is wrong.');
    expect(text(new ArchiveError('notArchive'))).toBe('7-Zip cannot open this file as an archive.');
    expect(text(new ArchiveError('damaged'))).toBe('The archive is damaged.');
    expect(text(new ArchiveError('damaged', 'CRC Failed : a'))).toBe(
      'The archive is damaged. (CRC Failed : a)',
    );
    expect(text(new ArchiveError('noSpace'))).toBe('There is not enough free space on the disk.');
    expect(text(new ArchiveError('failed', 'The archive is not open.'))).toBe(
      'The archive is not open.',
    );
  });

  it('shows the texts of the model and of the check after a save', () => {
    expect(text(new Error('There is no file "a" in the archive.'))).toContain('no file "a"');
    const check = text(new SaveCheckError((l10n) => l10n.t('"{0}" is missing.', 'a.txt')));
    expect(check).toContain('"a.txt" is missing');
    expect(check).toContain('was not changed');
  });

  it('translates the texts of modules without the vscode API', async () => {
    const other: L10n = { t: (message, ...args) => '<' + ENGLISH.t(message, ...args) + '>' };
    const errorOf = async (work: () => unknown): Promise<unknown> => {
      try {
        await work();
      } catch (error) {
        return error;
      }
      throw new Error('No error.');
    };
    const dir = await tempDir();
    const noFile = await errorOf(() =>
      openArchive(testEngine, { file: dir, workDir: dir, password: '' }),
    );
    expect(errorText(other, noFile)).toBe('<This is not a file.>');
    const missing = await errorOf(() => {
      new ArchiveModel([]).edit('{0}', { copy: '/c', size: 1, modified: 0 });
    });
    expect(errorText(other, missing)).toBe('<There is no file "{0}" in the archive.>');
    const lost = await errorOf(() => {
      checkEntries({ files: new Map([['a', { encrypted: false }]]), folders: new Set() }, []);
    });
    expect(errorText(other, lost)).toContain(
      '<The new archive is not as expected: <"a" is missing.>>',
    );
    const note = viewNote(other, {
      ...{ warning: 'x\n' + UNKNOWN_WARNING, hasChanges: false, isRestoreFailed: false },
    });
    expect(note).toContain('x; <7-Zip opened the archive with a warning.>');
  });

  it('never shows a path of a system error', () => {
    const secret = '/home/me/.aitoolbelt-save-1/archive.zip';
    const errors = [
      Object.assign(new Error(`EACCES: permission denied, open '${secret}'`), { code: 'EACCES' }),
      new ArchiveError('failed', `EACCES: permission denied, rename '${secret}' -> '/b'`),
      new ArchiveError('failed', `EBUSY: resource busy or locked, rename '${secret}'`),
      new ArchiveError('failed', `EXYZ: strange, open '${secret}'`),
      new ArchiveError('failed', `7-Zip could not use the files (errno 2): ${secret}`),
      new ArchiveError('failed', `7-Zip crashed: ${secret}`),
      Object.assign(new Error(`Bad ${secret}`), { code: 'ERR_FS_EISDIR' }),
    ];
    for (const error of errors) {
      expect(text(error)).not.toContain('aitoolbelt');
      expect(text(error)).toMatch(/\.$/);
    }
    expect(text(errors[0])).toBe('You do not have the rights for this file or folder.');
    expect(text(errors[3])).toContain('EXYZ');
  });

  it('has a text for everything', () => {
    expect(text(new CanceledError())).toBe('Canceled.');
    expect(text('odd')).toBe('odd');
    expect(text(new ArchiveError('damaged', 'x'.repeat(5000))).length).toBeLessThan(400);
  });
});

describe('messageText', () => {
  it('makes hidden characters visible, and no links', () => {
    expect(messageText('a' + MARK + 'b\nc')).toBe('a[U+202E]b\nc');
    const link = messageText('[Open](command:workbench.action.quit)');
    expect(link).not.toContain('](');
    expect(link).toContain('command:workbench.action.quit');
  });
});

describe('extract result', () => {
  it('counts the files', () => {
    expect(extractSummary(ENGLISH, { files: 1, skipped: [] })).toEqual({
      ...{ text: 'Extracted 1 file.', isProblem: false, hasDetails: false },
    });
    const skipped = [{ path: 'a', reason: 'link' } as const];
    expect(extractSummary(ENGLISH, { files: 12, skipped })).toEqual({
      ...{ text: 'Extracted 12 files. 1 entry was skipped.', isProblem: true, hasDetails: true },
    });
  });

  it('says that the extract is not complete, and where old files are', () => {
    const summary = extractSummary(ENGLISH, {
      ...{ files: 3, skipped: [], stopped: 'noSpace' },
      kept: [{ path: 'l', file: '/t/.aitoolbelt-extract-1/old-0' }],
    });
    expect(summary.isProblem).toBe(true);
    expect(summary.text).toContain('The disk is full, so the extract is not complete.');
    expect(summary.text).toContain('/t/.aitoolbelt-extract-1/old-0');
  });

  it('lists each skipped entry with a reason in plain words', () => {
    const reasons = [
      ...(['outside', 'invalidName', 'sameName', 'link'] as const),
      ...(['damaged', 'exists', 'failed'] as const),
    ];
    const report = extractReport(ENGLISH, {
      files: 0,
      skipped: reasons.map((reason) => ({ path: reason + MARK + '.txt', reason })),
      kept: [{ path: 'l', file: '/t/old' }],
    });
    for (const reason of reasons) {
      expect(report).toContain(reason + '[U+202E].txt');
    }
    const explained = report.split('\n').filter((line) => line.startsWith('    '));
    expect(new Set(explained).size).toBe(reasons.length + 1);
    expect(explained.at(-1)).toContain('/t/old');
  });
});

describe('questions and labels', () => {
  it('says what happens with the changes of the other program', () => {
    const { detail } = changedOnDiskQuestion(ENGLISH);
    expect(detail).toContain('new version');
    expect(detail).toContain('stays');
    expect(detail).toContain('Save As');
    const cannotKeep = cannotKeepQuestion(ENGLISH);
    expect(cannotKeep.detail).toContain('damaged');
    expect(cannotKeep.detail).toContain('undo');
  });

  it('warns for e-books too', () => {
    expect(otherZipQuestion(ENGLISH, 'a.docx').detail).not.toContain('reader');
    expect(otherZipQuestion(ENGLISH, 'A.EPUB').detail).toContain('readers');
  });

  it('names the steps', () => {
    expect(addLabel(ENGLISH, 'files', ['d/a'])).toBe('Add a');
    expect(addLabel(ENGLISH, 'files', ['a', 'b', 'c'])).toBe('Add 3 files');
    expect(addLabel(ENGLISH, 'folders', ['a', 'b'])).toBe('Add 2 folders');
    expect(itemLabel(ENGLISH, 'delete', ['x/src'])).toBe('Delete src');
    expect(itemLabel(ENGLISH, 'delete', ['a', 'b'])).toBe('Delete 2 items');
    expect(itemLabel(ENGLISH, 'restore', ['a'])).toBe('Restore a');
    expect(itemLabel(ENGLISH, 'restore', ['a', 'b'])).toBe('Restore 2 items');
  });
});

describe('viewNote', () => {
  const nothing = { hasChanges: false, isRestoreFailed: false };
  it('is empty without news', () => {
    expect(viewNote(ENGLISH, nothing)).toBeUndefined();
  });

  it('shows everything that the user must know', () => {
    const note = viewNote(ENGLISH, {
      ...{ warning: 'Data after the end', diskChange: 'changed', hasChanges: true },
      isRestoreFailed: true,
    });
    expect(note?.split('\n')).toHaveLength(3);
    expect(note).toContain('Data after the end');
    expect(note).toContain('new version');
    const missing = viewNote(ENGLISH, { ...nothing, diskChange: 'missing', hasChanges: true });
    expect(missing).toContain('deleted or moved');
    expect(missing).toContain('unsaved changes');
    expect(viewNote(ENGLISH, { ...nothing, diskChange: 'missing' })).not.toContain('unsaved');
  });
});
