// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

const MB = 1024 * 1024;

/** A larger file does not open. */
export const MAX_FILE_BYTES = 100 * MB;
/** A larger CSV or TSV file does not open: VS Code does not give it to extensions. */
export const MAX_TEXT_BYTES = 50 * MB;
/** A larger CSV or TSV file opens only Read-only. */
export const MAX_WRITE_BYTES = 10 * MB;
/** Rows after this one are not shown. */
export const MAX_SHOWN_ROWS = 1_048_576;
/** Columns of a table, as in Excel. */
export const MAX_COLUMNS = 16_384;
/** Cells of one copy to the clipboard. */
export const MAX_COPY_CELLS = 1_000_000;

/** Limits of the readers of all other formats. */
export const READ_LIMITS = {
  unpackedBytes: 500 * MB,
  cells: 1_000_000, // of a whole workbook; the same limit for its shared texts
  rows: MAX_SHOWN_ROWS, // of a whole workbook, also without cells: the libraries keep them too
  parquetRows: 1_000_000,
  parquetCells: 5_000_000,
  partBytes: 200 * MB, // of all parts that ExcelJS or hucre reads: they need several times more memory
} as const;

/** XLSB and ODS: hucre keeps empty cells too. A larger used area would fill the memory. */
export const MAX_GRID_CELLS = 20_000_000;

/** A real decimal of Parquet has fewer digits. More would make a very long text. */
export const MAX_DECIMAL_SCALE = 1_000;
