// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Links in the Markdown of a board, and the names of the files next to it. Pure: no vscode import. */

import * as nodePath from 'node:path';

import { entryNameProblem } from '../archives/safePaths';

const MAX_NAME_LENGTH = 100;
/** Linux allows 255 bytes for a name, and one character can have 4 of them. */
const MAX_NAME_BYTES = 200;
/** A longer "ending" is part of the name. */
const MAX_ENDING_LENGTH = 20;
const DEFAULT_NAME = 'file';

/** The link from a board to a file, for Markdown. A file on another drive has no such link. */
export function relativeLink(
  boardPath: string,
  filePath: string,
  pathApi: typeof nodePath = nodePath,
): string {
  return pathApi
    .relative(pathApi.dirname(boardPath), filePath)
    .split(pathApi.sep)
    .map((part) =>
      // Markdown ends a link at ")".
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
      ),
    )
    .join('/');
}

/** "a.png" -> ["a", ".png"]. The files of Windows and Linux have the same endings. */
function splitName(name: string): [stem: string, ending: string] {
  const ending = nodePath.posix.extname(name);
  return ending.length > MAX_ENDING_LENGTH
    ? [name, '']
    : [name.slice(0, name.length - ending.length), ending];
}

/** Cuts the stem until the name is short enough. The end stays. */
function joinName(stem: string, end: string): string {
  const characters = Array.from(stem.slice(0, MAX_NAME_LENGTH));
  const isTooLong = (): boolean => {
    const name = characters.join('') + end;
    return name.length > MAX_NAME_LENGTH || new TextEncoder().encode(name).length > MAX_NAME_BYTES;
  };
  while (characters.length > 1 && isTooLong()) {
    characters.pop();
  }
  return characters.join('') + end;
}

/** "a.png" -> "a-2.png", when "a.png" is taken. */
export function freeName(name: string, taken: (name: string) => boolean): string {
  const [stem, ending] = splitName(name);
  let free = name;
  for (let number = 2; taken(free); number++) {
    free = joinName(stem, `-${number}${ending}`);
  }
  return free;
}

/** A name that is safe on every system, from a name that can be a path or hold anything. */
export function cleanFileName(name: string): string {
  const last = name.split(/[\\/]/).at(-1) ?? '';
  const clean = last
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '')
    .replace(/[<>:"|?*]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '');
  // All other problems are gone, so this is a name that Windows reserves, like "con.txt".
  const isReserved = entryNameProblem(clean || DEFAULT_NAME, 'win32') !== undefined;
  const [stem, ending] = splitName((isReserved ? '_' : '') + (clean || DEFAULT_NAME));
  return joinName(stem, ending).replace(/[. ]+$/, '');
}
