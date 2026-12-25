// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Reads Parquet with hyparquet, one row group after another.

import type { AsyncBuffer, Compressors, FileMetaData } from 'hyparquet' with {
  'resolution-mode': 'import',
};

import { toCell } from '../cellText';
import type { Cell, TableInfo, TableSource } from '../types';
import { asReadError, createCounter, ReadError, type ReadLimits } from './guard';
import { withoutDecimals } from './decimal';
import { hasText } from './sparseSheet';

/** Row groups that stay in the memory. */
const KEPT_GROUPS = 4;

interface RowGroup {
  start: number;
  end: number; // not part of the group
}

/** Row 0 has the names of the columns, so row 1 is the first row of the data. */
class ParquetSource implements TableSource {
  readonly info: TableInfo;
  private readonly kept = new Map<RowGroup, Promise<Cell[][]>>();

  constructor(
    private readonly names: readonly string[],
    private groups: readonly RowGroup[],
    totalRows: number,
    private readonly read: (group: RowGroup) => Promise<Cell[][]>,
  ) {
    const rows = groups.at(-1)?.end ?? 0;
    this.info = {
      sheets: [{ name: '', rows: rows + 1, columns: names.length }],
      hiddenSheets: 0,
      fixedHeader: true,
      ...(rows < totalRows ? { totalRows } : {}),
    };
  }

  async rows(_sheet: number, rows: readonly number[]): Promise<Cell[][]> {
    const result: Cell[][] = [];
    for (const row of rows) {
      const group = this.groups.find(({ start, end }) => row > start && row <= end);
      if (group === undefined) {
        result.push(row === 0 ? this.names.map((text) => ({ text, kind: 'text' })) : []);
      } else {
        result.push((await this.load(group))[row - 1 - group.start] ?? []);
      }
    }
    return result;
  }

  async search(_sheet: number, text: string): Promise<number[]> {
    const wanted = text.toLowerCase();
    const found: number[] = [];
    for (const group of this.groups) {
      (await this.load(group)).forEach((cells, index) => {
        if (hasText(cells, wanted)) {
          found.push(group.start + index + 1);
        }
      });
    }
    return found;
  }

  dispose(): void {
    this.groups = [];
    this.kept.clear();
  }

  private load(group: RowGroup): Promise<Cell[][]> {
    const rows = this.kept.get(group) ?? this.read(group);
    // The last one in the map is the newest one.
    this.kept.delete(group);
    this.kept.set(group, rows);
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= KEPT_GROUPS) {
        break;
      }
      this.kept.delete(oldest);
    }
    return rows;
  }
}

function toAsyncBuffer(bytes: Uint8Array): AsyncBuffer {
  return {
    byteLength: bytes.length,
    slice: (start, end) => new Uint8Array(bytes.subarray(start, end)).buffer,
  };
}

function rowGroups(metadata: FileMetaData, shownRows: number): RowGroup[] {
  const groups: RowGroup[] = [];
  let start = 0;
  for (const group of metadata.row_groups) {
    const end = Math.min(start + Number(group.num_rows), shownRows);
    if (end > start) {
      groups.push({ start, end });
      start = end;
    }
  }
  return groups;
}

export async function openParquet(bytes: Uint8Array, limits: ReadLimits): Promise<TableSource> {
  const { parquetMetadataAsync, parquetRead, parquetSchema } = await import('hyparquet');
  const { compressors } = await import('hyparquet-compressors');
  const file = toAsyncBuffer(bytes);
  const metadata = await parquetMetadataAsync(file);
  const root = parquetSchema(metadata);
  const names = root.children.map(({ element }) => element.name);
  if (names.length === 0) {
    throw new ReadError('empty');
  }
  if (new Set(names).size < names.length) {
    // hyparquet finds columns by name and would show the first one twice.
    throw new Error('Two columns have the same name');
  }

  const { schema, converts } = withoutDecimals(
    metadata.schema,
    root,
    await import('hyparquet/src/schema.js'),
  );
  const toColumnCell = (value: unknown, column: number): Cell => {
    const convert = converts[column];
    if (convert === undefined) {
      return toCell(value);
    }
    const cell = toCell(convert(value));
    const isNested = typeof value === 'object' && !(value instanceof Uint8Array);
    return isNested || cell.kind === 'empty' ? cell : { ...cell, kind: 'number' };
  };

  const read = async (group: RowGroup): Promise<Cell[][]> => {
    // The sizes in the file can be wrong. Each group may unpack up to the limit.
    const addBytes = createCounter(limits.unpackedBytes);
    const limited: Compressors = Object.fromEntries(
      Object.entries(compressors).map(([name, unpack]) => [
        name,
        (input: Uint8Array, size: number) => {
          addBytes(size);
          return unpack(input, size);
        },
      ]),
    );
    let cells: Cell[][] = [];
    try {
      await parquetRead({
        file,
        metadata: { ...metadata, schema },
        utf8: false,
        compressors: limited,
        columns: names,
        rowStart: group.start,
        rowEnd: group.end,
        onComplete: (rows: unknown[][]) => {
          cells = rows.map((row) => row.map(toColumnCell));
        },
      });
    } catch (error) {
      throw asReadError(error);
    }
    return cells;
  };

  const totalRows = metadata.row_groups.reduce((sum, group) => sum + Number(group.num_rows), 0);
  const shownRows = Math.min(limits.parquetRows, Math.floor(limits.parquetCells / names.length));
  return new ParquetSource(names, rowGroups(metadata, shownRows), totalRows, read);
}
