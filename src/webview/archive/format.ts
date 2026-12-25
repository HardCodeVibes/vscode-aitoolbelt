// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { Row } from '../../archives/types';

export { visibleLines, visibleText } from '../../archives/visibleText';

const UNITS = ['KB', 'MB', 'GB', 'TB'] as const;

/** 4310 -> '4.2 KB'. An unknown size is ''. */
export function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) {
    return '';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  let value = bytes / 1024;
  let unit = 0;
  // 1023.96 would show as "1024.0".
  while (value >= 1023.95 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${UNITS[unit] ?? ''}`;
}

/** '2026-12-24 18:50' in the local time zone. An unknown or impossible time is ''. */
export function formatTime(time: number | undefined): string {
  const date = new Date(time ?? NaN);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const two = (value: number): string => String(value).padStart(2, '0');
  const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-');
  return `${day} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

export function parentOf(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('/'), 0));
}

const ICONS: readonly (readonly [icon: string, endings: RegExp])[] = [
  ['json', /\.jsonc?$/i],
  ['markdown', /\.(md|markdown)$/i],
  ['file-media', /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|mp[34]|webm|mov|wav|ogg|flac)$/i],
  ['file-zip', /\.(zip|7z|rar|tar|gz|tgz|bz2|xz|zst|jar|vsix)$/i],
  [
    'file-code',
    /\.([cm]?[jt]sx?|html?|css|scss|less|xml|ya?ml|py|rb|php|go|rs|java|kt|swift|cs|[ch]|cpp|hpp|sh|ps1|sql|vue)$/i,
  ],
];

/** The name of the codicon. */
export function fileIcon(row: Pick<Row, 'name' | 'folder' | 'link'>): string {
  if (row.folder) {
    return 'folder';
  }
  if (row.link !== undefined) {
    return 'file-symlink-file';
  }
  return ICONS.find(([, endings]) => endings.test(row.name))?.[0] ?? 'file';
}
