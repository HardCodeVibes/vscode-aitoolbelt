// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ENDINGS,
  isOtherZip,
  mayHoldTar,
  OPTION_ENDINGS,
  writeSupport,
} from '../src/archives/formats';

const q = {
  type: 'zip',
  fileName: 'a.zip',
  split: false,
  nested: false,
  warning: false,
  fileWritable: true,
  trusted: true,
};

describe('endings', () => {
  it('has the default endings', () => {
    expect([...DEFAULT_ENDINGS].sort()).toEqual(
      [
        ...['7z', 'zip', 'rar', 'tar', 'gz', 'bz2', 'xz', 'zst', 'lzma', 'z', 'cab', 'arj'],
        ...['lzh', 'lha', 'iso', 'wim', 'cpio', 'rpm', 'deb', 'xar', 'dmg', 'vhd', 'vhdx'],
        ...['vmdk', 'qcow2', 'squashfs', 'tgz', 'tbz', 'tbz2', 'txz', 'tzst', 'taz'],
      ].sort(),
    );
  });

  it('has the option endings', () => {
    expect([...OPTION_ENDINGS].sort()).toEqual(
      [
        ...['docx', 'xlsx', 'pptx', 'odt', 'ods', 'epub', 'jar', 'war', 'apk', 'vsix'],
        ...['nupkg', 'whl', 'exe', 'dll', 'msi', 'img', '001', 'ai-app'],
      ].sort(),
    );
  });

  it('has no ending in both lists', () => {
    expect(DEFAULT_ENDINGS.filter((e) => OPTION_ENDINGS.includes(e))).toEqual([]);
  });
});

describe('writeSupport', () => {
  it.each(['7z', 'zip', 'tar', 'wim'])('%s can be written', (type) => {
    expect(writeSupport({ ...q, type, fileName: 'a.' + type })).toEqual({ ok: true });
  });

  it.each(['ZIP', 'Tar'])('compares the type %s without case', (type) => {
    expect(writeSupport({ ...q, type })).toEqual({ ok: true });
  });

  it.each([
    [{ type: 'Rar5', fileName: 'a.rar' }, 'format'],
    [{ type: 'gzip', fileName: 'a.gz' }, 'format'],
    [{ type: 'wim', fileName: 'a.esd' }, 'format'],
    [{ type: 'wim', fileName: 'a.swm' }, 'format'],
    [{ type: 'Wim', fileName: 'A.ESD' }, 'format'],
    [{ type: 'tar', packedIn: 'zstd', fileName: 'a.tar.zst' }, 'packedTar'],
    [{ type: 'tar', packedIn: 'Z', fileName: 'a.tar.Z' }, 'packedTar'],
    [{ type: 'zip', packedIn: 'gzip', fileName: 'a.zip.gz' }, 'format'],
    [{ split: true }, 'split'],
    [{ nested: true }, 'nested'],
    [{ warning: true }, 'warning'],
    [{ warning: true, type: 'rar' }, 'format'],
    [{ warning: true, type: 'tar', packedIn: 'zstd' }, 'packedTar'],
    [{ warning: true, split: true }, 'split'],
    [{ warning: true, nested: true }, 'nested'],
    [{ warning: true, fileWritable: false, trusted: false }, 'warning'],
    [{ readOnly: 'hardLinks', type: 'tar' }, 'hardLinks'],
    [{ readOnly: 'globalHeader', type: 'tar', packedIn: 'gzip' }, 'globalHeader'],
    [{ readOnly: 'hardLinks', warning: true }, 'warning'],
    [{ readOnly: 'globalHeader', fileWritable: false }, 'globalHeader'],
    [{ fileWritable: false }, 'place'],
    [{ trusted: false }, 'untrusted'],
  ] as const)('%o is read-only: %s', (change, reason) => {
    expect(writeSupport({ ...q, ...change })).toEqual({ ok: false, reason });
  });

  it.each(['gzip', 'bzip2', 'xz', 'GZip'])('tar in %s can be written', (packedIn) => {
    expect(writeSupport({ ...q, type: 'tar', packedIn })).toEqual({ ok: true });
  });
});

describe('isOtherZip', () => {
  it.each([
    ['zip', 'x.DOCX', true],
    ['Zip', 'x.jar', true],
    ['zip', 'x.ZIP', false],
    ['7z', 'x.docx', false],
  ])('%s %s -> %s', (type, fileName, expected) => {
    expect(isOtherZip(type, fileName)).toBe(expected);
  });
});

describe('mayHoldTar', () => {
  it.each([
    ['gzip', 'a.tar.gz', undefined, true],
    ['gzip', 'A.TGZ', undefined, true],
    ['bzip2', 'a.tbz', undefined, true],
    ['bzip2', 'a.tbz2', undefined, true],
    ['xz', 'a.txz', undefined, true],
    ['zstd', 'a.tar.zst', undefined, true],
    ['zstd', 'a.tzst', undefined, true],
    ['Z', 'a.taz', undefined, true],
    ['lzma', 'a.tar.lzma', undefined, true],
    ['gzip', 'a.gz', 'a.TAR', true],
    ['gzip', 'a.gz', 'a.txt', false],
    ['gzip', 'a.gz', undefined, false],
    ['zip', 'a.zip', 'a.tar', false],
    ['7z', 'a.tar.gz', undefined, false],
  ])('%s %s %s -> %s', (outerType, fileName, innerName, expected) => {
    expect(mayHoldTar(outerType, fileName, innerName)).toBe(expected);
  });
});
