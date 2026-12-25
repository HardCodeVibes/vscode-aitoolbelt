// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

export type TableFormat = 'csv' | 'tsv' | 'xlsx' | 'xlsm' | 'xls' | 'xlsb' | 'ods' | 'parquet';

/** Endings of files that can only be read. Lower case, without a dot. */
export const READ_ONLY_ENDINGS: readonly string[] = [
  'xlsx',
  'xlsm',
  'xls',
  'xlsb',
  'ods',
  'parquet',
] satisfies TableFormat[];

/** Endings of text files. They can be changed. */
export const TEXT_ENDINGS: readonly string[] = ['csv', 'tsv'] satisfies TableFormat[];

function isTableFormat(ending: string): ending is TableFormat {
  return TEXT_ENDINGS.includes(ending) || READ_ONLY_ENDINGS.includes(ending);
}

/** The format by the ending of a file name or path. */
export function formatOf(fileName: string): TableFormat | undefined {
  const dot = fileName.lastIndexOf('.');
  const ending = fileName.slice(dot + 1).toLowerCase();
  return dot >= 0 && isTableFormat(ending) ? ending : undefined;
}
