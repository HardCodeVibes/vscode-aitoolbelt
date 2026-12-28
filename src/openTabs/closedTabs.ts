// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Finds the tabs that were closed between two looks at the window. Pure: no vscode import. */

export interface OpenTab {
  /** The same for all tabs of one file. Tabs without a file can share one key. */
  key: string;
  column: number;
  isPreview: boolean;
  /** Of a custom editor. */
  viewType?: string;
}

/** Tabs whose key is in no tab any more. Not a preview tab when its column has a tab with a new key. */
export function closedTabs(before: readonly OpenTab[], after: readonly OpenTab[]): OpenTab[] {
  const count = (tabs: readonly OpenTab[], key: string, column?: number): number =>
    tabs.filter((tab) => tab.key === key && (column === undefined || tab.column === column)).length;
  // Not only moved: when a group closes, the next groups get other columns.
  const isNew = ({ key, column }: OpenTab): boolean =>
    count(after, key) > count(before, key) &&
    count(after, key, column) > count(before, key, column);
  const columnsWithNew = new Set(after.filter(isNew).map(({ column }) => column));
  return before.filter(
    ({ key, column, isPreview }) =>
      count(after, key) === 0 && !(isPreview && columnsWithNew.has(column)),
  );
}
