// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the texts of the two table editors for the user.

import type { Question } from '../archives/texts';
import type { L10n } from '../archives/l10n';
import type { WriteProblem } from './csv/checks';
import type { EditProblem, TableEdit } from './csv/edit';
import type { CsvTable, Delimiter } from './csv/parse';
import { MAX_COLUMNS, MAX_SHOWN_ROWS } from './limits';
import type { ReadProblem } from './read/guard';
import type { SearchProblem } from './tableView';

export function numberText(value: number): string {
  return value.toLocaleString('en');
}

export function readProblemText(l10n: L10n, problem: ReadProblem): string {
  switch (problem) {
    case 'tooLarge':
      return l10n.t('This file is too large to show as a table.');
    case 'password':
      return l10n.t('This file has a password. AI ToolBelt cannot open it.');
    case 'damaged':
      return l10n.t(
        'This file cannot be read. It is damaged, has a password, or uses an unknown variant.',
      );
    case 'empty':
      return l10n.t('This file has no visible sheet.');
  }
}

/** The number of a row as in the view: without the header row, the first row is 1. */
function shownNumber(row: number, hasHeader: boolean): number {
  return hasHeader ? row : row + 1;
}

export function writeProblemText(l10n: L10n, problem: WriteProblem, hasHeader: boolean): string {
  switch (problem.reason) {
    case 'place':
      return l10n.t('You cannot write to this file.');
    case 'size':
      return l10n.t('This file is larger than 10 MB. Change it in the text editor.');
    case 'empty':
      return l10n.t('This file is empty. Start it in the text editor.');
    case 'encoding':
      return l10n.t('Some characters of this file cannot be kept. Check its encoding.');
    case 'lineEnds':
      return l10n.t('This file mixes different line ends.');
    case 'delimiter':
      return l10n.t('The delimiter is not clear. Pick it at the bottom of the table.');
    case 'trimWhitespace':
      return l10n.t('The setting "files.trimTrailingWhitespace" could remove empty cells on save.');
    case 'trimFinalNewlines':
      return l10n.t('The setting "files.trimFinalNewlines" could remove empty rows on save.');
    case 'formatter':
      return l10n.t('A formatter would change this file on save.');
    case 'quotes':
      return hasHeader && problem.row === 0
        ? l10n.t('The header row has a quote that is not closed correctly.')
        : l10n.t(
            'Row {0} has a quote that is not closed correctly.',
            shownNumber(problem.row, hasHeader),
          );
    case 'uneven':
      // With a header, "the first row" would be the row with the number 1.
      return hasHeader
        ? l10n.t('Row {0} has another number of cells than the header row.', problem.row)
        : l10n.t('Row {0} has another number of cells than the first row.', problem.row + 1);
  }
}

export type EditRefusal = EditProblem | SearchProblem | 'rowLimit' | 'columnLimit' | 'size';

export function editProblemText(l10n: L10n, problem: EditRefusal): string {
  switch (problem) {
    case 'tooManyColumns':
      return l10n.t('There are not enough columns for these cells. Nothing was changed.');
    case 'lastRow':
      return l10n.t('One row must stay in the file.');
    case 'lastColumn':
      return l10n.t('One column must stay in the file.');
    case 'notInTable':
      return l10n.t('This place is not in the table. Nothing was changed.');
    case 'unexpected':
      return l10n.t('This change could damage other cells. Use the text editor for it.');
    case 'rowsInSearch':
      return l10n.t('End the search to change more than one row.');
    case 'moveInSearch':
      return l10n.t('End the search to insert or move rows.');
    case 'rowLimit':
      return l10n.t('A table can have at most {0} rows.', numberText(MAX_SHOWN_ROWS));
    case 'size':
      return l10n.t('The file would be larger than 10 MB. Nothing was changed.');
    case 'columnLimit':
      return l10n.t('A table can have at most {0} columns.', numberText(MAX_COLUMNS));
  }
}

/** Would the table be too large to show after the edit? */
export function limitProblem(table: CsvTable, edit: TableEdit): EditRefusal | undefined {
  switch (edit.kind) {
    case 'setCells':
      if (edit.row + edit.values.length > MAX_SHOWN_ROWS) {
        return 'rowLimit';
      }
      return edit.values.some((cells) => edit.column + cells.length > MAX_COLUMNS)
        ? 'columnLimit'
        : undefined;
    case 'insertRow':
      return table.rowCount >= MAX_SHOWN_ROWS ? 'rowLimit' : undefined;
    case 'insertColumn':
      return table.columnCount >= MAX_COLUMNS ? 'columnLimit' : undefined;
    case 'deleteRows':
    case 'moveRow':
    case 'deleteColumns':
      return undefined;
  }
}

export function delimiterName(l10n: L10n, delimiter: Delimiter): string {
  switch (delimiter) {
    case ',':
      return l10n.t('Comma');
    case ';':
      return l10n.t('Semicolon');
    case '\t':
      return l10n.t('Tab');
    case '|':
      return l10n.t('Pipe');
  }
}

const ENCODING_NAMES: Readonly<Record<string, string>> = {
  utf8: 'UTF-8',
  utf8bom: 'UTF-8 with BOM',
  utf16le: 'UTF-16 LE',
  utf16be: 'UTF-16 BE',
};

/** A name for the ID of VS Code, for example "windows1252". */
export function encodingName(encoding: string): string {
  return (
    ENCODING_NAMES[encoding] ??
    encoding
      .replace(/^windows(\d+)$/, 'Windows $1')
      .replace(/^iso8859(\d+)$/, 'ISO 8859-$1')
      .replace(/^cp(\d+)$/, 'CP $1')
  );
}

export function autoSaveQuestion(l10n: L10n): Question {
  return {
    message: l10n.t('Auto save is on.'),
    detail: l10n.t('VS Code writes each change to the file without a question.'),
    button: l10n.t('Write Anyway'),
  };
}
