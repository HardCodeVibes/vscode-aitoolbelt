// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: symbolic links between the entries of an archive.

import { posix } from 'node:path';

import { type ArchiveModel, parentsOf } from './model';
import { linkIsInside } from './safePaths';

const MAX_LINKS = 40;

/**
 * The path of an entry without symbolic links, also when a parent folder is a link. It can be a path
 * that does not exist. Undefined when a link leads out of the archive, or in a circle.
 */
export function followLinks(model: ArchiveModel, entry: string): string | undefined {
  let path = entry;
  for (let count = 0; count < MAX_LINKS; count += 1) {
    let link: { path: string; target: string } | undefined;
    // The last match is the top one.
    for (const part of [path, ...parentsOf(path)]) {
      const node = model.node(part);
      if (node?.kind === 'file' && node.link?.kind === 'symbolic') {
        link = { path: part, target: node.link.target };
      }
    }
    if (link === undefined) {
      return path;
    }
    // "/etc/link -> real" leads to "/etc/real". Such names are safe here: nothing is written.
    const root = link.path.startsWith('/') ? '/' : '';
    if (!linkIsInside(link.path.slice(root.length), link.target)) {
      return undefined;
    }
    const target = posix.join('/', posix.dirname(link.path), link.target).replace(/\/$/, '');
    path = root + (target + path.slice(link.path.length)).slice(1);
  }
  return undefined;
}
