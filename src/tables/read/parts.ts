// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The parts of an XLSX or XLSB workbook. A part can have any path in the ZIP file: only the links in the
// file say where it is.

import { attribute, readEntries, ReadError } from './guard';

interface Relationship {
  id: string;
  type: string; // only the last part
  target: string; // path in the ZIP file
}

export interface WorkbookParts {
  workbookPath: string;
  links: Relationship[];
  /** All links, the workbook, and each linked sheet, list of texts and list of styles. */
  entries: Map<string, Uint8Array>;
}

/** The parts that a table needs. */
const NEEDED_TYPES = ['worksheet', 'sharedStrings', 'styles'];
/** Sheets without a table. */
const OTHER_SHEETS = ['chartsheet', 'dialogsheet', 'xlMacrosheet', 'xlIntlMacrosheet'];

/** 'xl/' and '../a.xml' -> 'a.xml' */
function resolvePath(folder: string, target: string): string {
  const path: string[] = [];
  for (const name of (target.startsWith('/') ? target : folder + target).split('/')) {
    if (name === '..') {
      path.pop();
    } else if (name !== '' && name !== '.') {
      path.push(name);
    }
  }
  return path.join('/');
}

function relationships(
  entries: Map<string, Uint8Array>,
  folder: string,
  file: string,
): Relationship[] {
  const text = new TextDecoder().decode(entries.get(`${folder}_rels/${file}.rels`));
  return [...text.matchAll(/<(?:[\w.-]+:)?Relationship\s[^<>]*>/g)].map(([tag]) => ({
    id: attribute(tag, 'Id') ?? '',
    type: attribute(tag, 'Type')?.split('/').at(-1) ?? '',
    target: resolvePath(folder, attribute(tag, 'Target')?.trim() ?? ''),
  }));
}

/** Call `checkZip` first. A missing part would show an empty table, so it is an error. */
export function readWorkbookParts(
  bytes: Uint8Array,
  defaultPath: string,
  addBytes: (count: number) => void,
): WorkbookParts {
  const linkEntries = readEntries(bytes, (name) => name.endsWith('.rels'), addBytes);
  const workbookPath =
    relationships(linkEntries, '', '').find(({ type }) => type === 'officeDocument')?.target ??
    defaultPath;
  const folder = workbookPath.slice(0, workbookPath.lastIndexOf('/') + 1);
  const links = relationships(linkEntries, folder, workbookPath.slice(folder.length));
  const needed = new Set([
    workbookPath,
    ...links.filter(({ type }) => NEEDED_TYPES.includes(type)).map(({ target }) => target),
  ]);
  const entries = readEntries(bytes, (name) => needed.has(name), addBytes);
  if (entries.size < needed.size) {
    throw new ReadError('damaged');
  }
  return { workbookPath, links, entries: new Map([...linkEntries, ...entries]) };
}

/** False for a sheet that is, for example, only a chart. Any other sheet needs a worksheet. */
export function hasWorksheet(links: readonly Relationship[], id: string | undefined): boolean {
  const type = links.find((link) => link.id === id)?.type ?? '';
  if (type !== 'worksheet' && !OTHER_SHEETS.includes(type)) {
    throw new ReadError('damaged');
  }
  return type === 'worksheet';
}
