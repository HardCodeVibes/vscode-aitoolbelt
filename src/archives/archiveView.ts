// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: what the view shows of an open archive.

import type { ReadOnlyReason } from './formats';
import type { L10n } from './l10n';
import { type ArchiveModel, parentOf } from './model';
import { READ_ONLY_TEXTS, type ReadyArchiveView } from './protocol';
import type { OpenedArchive } from './reader';

/** Short names for types that 7-Zip calls in another way. All keys are in lower case. */
const LABELS: ReadonlyMap<string, string> = new Map([
  ['gzip', 'GZ'],
  ['bzip2', 'BZ2'],
  ['zstd', 'ZST'],
  ['rar5', 'RAR'],
]);

function labelOf(type: string): string {
  return LABELS.get(type.toLowerCase()) ?? type.toUpperCase();
}

/** 'ZIP', 'TAR.GZ', and for the special kinds of WIM files 'ESD' or 'SWM'. */
export function typeLabel({ type, packedIn, listedFile }: OpenedArchive): string {
  if (packedIn !== undefined) {
    return labelOf(type) + '.' + labelOf(packedIn);
  }
  const special = /\.(esd|swm)$/i.exec(listedFile)?.[1];
  return type.toLowerCase() === 'wim' && special !== undefined
    ? special.toUpperCase()
    : labelOf(type);
}

/** Why the archive is read-only, for a message. */
export function readOnlyText(
  l10n: L10n,
  reason: ReadOnlyReason,
  archive: OpenedArchive | undefined,
): string {
  return l10n.t(READ_ONLY_TEXTS[reason], archive === undefined ? '' : typeLabel(archive));
}

function hasFolder(model: ArchiveModel, folder: string): boolean {
  // With deleted folders: the user can still look into them.
  return (
    folder === '' || model.rows(parentOf(folder)).some((row) => row.folder && row.path === folder)
  );
}

/** The folder itself, or the first parent that the view can show. */
export function nearestFolder(model: ArchiveModel, folder: string): string {
  let found = folder;
  while (!hasFolder(model, found)) {
    found = parentOf(found);
  }
  return found;
}

export interface ViewSource {
  fileName: string;
  archive: OpenedArchive;
  model: ArchiveModel;
  write: boolean;
  folder: string;
  search: string;
  readOnlyReason?: ReadOnlyReason | undefined;
  note?: string | undefined;
  select?: { id: number; paths: string[] } | undefined;
}

export function buildReadyView(source: ViewSource): ReadyArchiveView {
  const { model, folder, search, readOnlyReason, note, select } = source;
  const { files, size } = model.totals();
  return {
    ...{ kind: 'ready', fileName: source.fileName, typeLabel: typeLabel(source.archive) },
    ...{ folder, search, rows: search === '' ? model.rows(folder) : model.search(search) },
    ...{ fileCount: files, totalSize: size, changeCount: model.changeCount() },
    write: source.write,
    ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
    ...(note === undefined ? {} : { note }),
    ...(select === undefined ? {} : { select }),
  };
}
