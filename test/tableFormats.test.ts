// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { formatOf, READ_ONLY_ENDINGS, TEXT_ENDINGS } from '../src/tables/formats';

describe('formatOf', () => {
  it.each([...TEXT_ENDINGS, ...READ_ONLY_ENDINGS])('knows the ending %s', (ending) => {
    expect(formatOf(`data.${ending}`)).toBe(ending);
  });

  it('ignores upper and lower case', () => {
    expect(formatOf('Report.XLSX')).toBe('xlsx');
  });

  it.each(['a.csv.txt', 'csv', 'notes.md', 'data.', ''])('does not know "%s"', (name) => {
    expect(formatOf(name)).toBeUndefined();
  });
});

describe('endings', () => {
  it('lists the formats that can only be read', () => {
    expect(READ_ONLY_ENDINGS).toEqual(['xlsx', 'xlsm', 'xls', 'xlsb', 'ods', 'parquet']);
  });

  it('lists the text formats', () => {
    expect(TEXT_ENDINGS).toEqual(['csv', 'tsv']);
  });
});
