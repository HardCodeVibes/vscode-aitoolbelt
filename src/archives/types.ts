// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Types that the extension and the WebView share. This file must not import anything: the type
// check of the WebView knows no Node.js types.

/** A = added, M = changed, D = deleted. contains = something in this folder changed. */
export type Mark = 'A' | 'M' | 'D' | 'contains' | undefined;

export interface Row {
  path: string;
  name: string;
  parent: string;
  folder: boolean;
  size?: number;
  modified?: number; // ms since 1970
  mark: Mark;
  link?: string; // the target, '' when it is not known
}

/** What 7-Zip has to add. Without "copy" it is an empty folder. */
export interface AddItem {
  path: string;
  copy?: string;
}
