// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

export type CellKind = 'empty' | 'text' | 'number' | 'boolean' | 'date' | 'error';

export interface Cell {
  text: string;
  kind: CellKind;
  formula?: string; // without '='
}

export interface SheetInfo {
  name: string; // '' for CSV, TSV and Parquet
  rows: number; // with the header row
  columns: number;
}

export interface TableInfo {
  sheets: SheetInfo[];
  hiddenSheets: number;
  /** Parquet: the names are not a row of the data, so the header cannot be turned off. */
  fixedHeader: boolean;
  /** Parquet above the limit: only the first rows are there. */
  totalRows?: number;
}

/** Rows can be shorter than `columns`; the rest is empty. */
export interface TableSource {
  readonly info: TableInfo;
  rows(sheet: number, rows: readonly number[]): Promise<Cell[][]>;
  /**
   * Rows with the text in any cell, without the header row. Ignores upper and lower case.
   * A source that can stop rejects after `signal` aborts. Others end the search as usual.
   */
  search(sheet: number, text: string, hasHeader: boolean, signal?: AbortSignal): Promise<number[]>;
  dispose(): void;
}
