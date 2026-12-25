// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { TableFormat } from '../formats';
import type { TableSource } from '../types';
import { asReadError, checkZip, ReadError, type ReadLimits } from './guard';
import { openOds, openXls, openXlsb } from './hucre';
import { openParquet } from './parquet';
import { openXlsx } from './xlsx';

function read(bytes: Uint8Array, format: TableFormat, limits: ReadLimits): Promise<TableSource> {
  switch (format) {
    case 'xlsx':
    case 'xlsm':
      checkZip(bytes, format, limits);
      return openXlsx(bytes, limits);
    case 'xlsb':
      checkZip(bytes, format, limits);
      return openXlsb(bytes, limits);
    case 'ods':
      checkZip(bytes, format, limits);
      return openOds(bytes, limits);
    case 'xls':
      return openXls(bytes, limits);
    case 'parquet':
      return openParquet(bytes, limits);
    case 'csv':
    case 'tsv':
      throw new Error(`${format} files have their own editor`);
  }
}

/** Reads a file of a format that can only be read. Rejects with ReadError. */
export async function openTable(
  bytes: Uint8Array,
  format: TableFormat,
  limits: ReadLimits,
): Promise<TableSource> {
  if (bytes.length === 0) {
    throw new ReadError('empty');
  }
  try {
    const source = await read(bytes, format, limits);
    if (source.info.sheets.length === 0) {
      throw new ReadError('empty');
    }
    return source;
  } catch (error) {
    throw asReadError(error);
  }
}
