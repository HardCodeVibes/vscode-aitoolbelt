// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Endings that open in the archive editor on a click. Lower case, without a dot. */
export const DEFAULT_ENDINGS: readonly string[] = [
  ...['7z', 'zip', 'rar', 'tar', 'gz', 'bz2', 'xz', 'zst', 'lzma', 'z'],
  ...['tgz', 'tbz', 'tbz2', 'txz', 'tzst', 'taz'],
  ...['cab', 'arj', 'lzh', 'lha', 'iso', 'wim', 'cpio', 'rpm', 'deb', 'xar'],
  ...['dmg', 'vhd', 'vhdx', 'vmdk', 'qcow2', 'squashfs'],
];

/** Endings of files that people mostly use for something else. They open with "Open With...". */
export const OPTION_ENDINGS: readonly string[] = [
  ...['docx', 'xlsx', 'pptx', 'odt', 'ods', 'epub', 'jar', 'war', 'apk', 'vsix'],
  ...['nupkg', 'whl', 'exe', 'dll', 'msi', 'img', '001', 'ai-app'],
];

export type WriteType = '7z' | 'zip' | 'tar' | 'wim';
export type PackType = 'gzip' | 'bzip2' | 'xz';
/** 7-Zip would write a tar that other programs cannot unpack, or lose a global header of it. */
export type TarProblem = 'hardLinks' | 'globalHeader';
export type ReadOnlyReason =
  'format' | 'split' | 'nested' | 'warning' | TarProblem | 'place' | 'untrusted' | 'packedTar';

export interface WriteQuery {
  type: string; // as 7-Zip reports it
  packedIn?: string; // outer type of a tar.gz and similar
  fileName: string;
  split: boolean;
  nested: boolean;
  /** 7-Zip opened the archive with a warning. A save could drop data that is not in the list. */
  warning: boolean;
  readOnly?: TarProblem; // from OpenedArchive
  fileWritable: boolean;
  trusted: boolean;
}

const WRITE_TYPES: readonly string[] = ['7z', 'zip', 'tar', 'wim'] satisfies WriteType[];
const PACK_TYPES: readonly string[] = ['gzip', 'bzip2', 'xz'] satisfies PackType[];
/** Types that hold exactly one file. All names are in lower case. */
const SINGLE_FILE_TYPES: readonly string[] = [...PACK_TYPES, 'zstd', 'z', 'lzma', 'lzma86'];
const TAR_NAME = /\.(tar\.(gz|bz2|xz|zst|z|lzma)|tgz|tbz|tbz2|txz|tzst|taz)$/i;
/** These WIM files are solid or split, and 7-Zip cannot change them. */
const READ_ONLY_WIM_NAME = /\.(esd|swm)$/i;

function formatProblem(q: WriteQuery): 'format' | 'packedTar' | undefined {
  const type = q.type.toLowerCase();
  if (q.packedIn !== undefined) {
    if (type !== 'tar') {
      return 'format';
    }
    return PACK_TYPES.includes(q.packedIn.toLowerCase()) ? undefined : 'packedTar';
  }
  if (!WRITE_TYPES.includes(type) || (type === 'wim' && READ_ONLY_WIM_NAME.test(q.fileName))) {
    return 'format';
  }
  return undefined;
}

export function writeSupport(q: WriteQuery): { ok: true } | { ok: false; reason: ReadOnlyReason } {
  // The first reason wins: what the user cannot change comes first.
  const reason =
    formatProblem(q) ??
    (q.split ? 'split' : undefined) ??
    (q.nested ? 'nested' : undefined) ??
    (q.warning ? 'warning' : undefined) ??
    q.readOnly ??
    (q.fileWritable ? undefined : 'place') ??
    (q.trusted ? undefined : 'untrusted');
  return reason === undefined ? { ok: true } : { ok: false, reason };
}

/** True for a zip file whose name does not end with .zip (warning before Write). */
export function isOtherZip(type: string, fileName: string): boolean {
  return type.toLowerCase() === 'zip' && !fileName.toLowerCase().endsWith('.zip');
}

/** Could the single file in it be a tar? (.tar.gz, .tgz, .tar.zst, .taz, ..., or inner name *.tar) */
export function mayHoldTar(outerType: string, fileName: string, innerName?: string): boolean {
  if (!SINGLE_FILE_TYPES.includes(outerType.toLowerCase())) {
    return false;
  }
  return TAR_NAME.test(fileName) || (innerName?.toLowerCase().endsWith('.tar') ?? false);
}
