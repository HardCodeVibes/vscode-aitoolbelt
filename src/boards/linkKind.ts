// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** What a link in the Markdown of a board is. The view uses it in the browser: no node modules. */

import { hasHiddenCharacters, isHttpUrl } from '../bridge/checks';

export type LinkKind =
  { kind: 'web'; url: string } | { kind: 'file'; path: string } | { kind: 'refused' };

const REFUSED: LinkKind = { kind: 'refused' };
const SCHEME = /^[a-z][a-z\d+.-]*:/i;

/** Only the form of the link. Where a file really is, "resolveLink" checks on the disk. */
export function linkKind(href: string): LinkKind {
  if (hasHiddenCharacters(href)) {
    return REFUSED;
  }
  if (/^https?:/i.test(href)) {
    return isHttpUrl(href) ? { kind: 'web', url: href } : REFUSED;
  }
  if (/^mailto:[^\\]+$/i.test(href)) {
    return { kind: 'web', url: href };
  }
  if (SCHEME.test(href)) {
    return REFUSED;
  }
  let path: string;
  try {
    path = decodeURIComponent(href.replace(/[?#].*$/, ''));
  } catch {
    return REFUSED;
  }
  // Checked after decoding: "%2F", "%5C" and "%3A" have a meaning in a path too.
  return path === '' || /^\/|^[a-z]:|\\/i.test(path) || hasHiddenCharacters(path)
    ? REFUSED
    : { kind: 'file', path };
}
