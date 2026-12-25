// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: names and content of exported design files.
import { Buffer } from 'node:buffer';

import { strToU8, zipSync, type Zippable } from 'fflate';

import { MAX_EXPORT_BYTES, type ZipItem } from './protocol';
import type { MockupDesign } from './sets';

/** Max size of the static HTML for the agent: it has to repeat the whole text as tokens. */
export const MAX_FIGMA_AGENT_BYTES = 200 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Names that Windows does not allow, also with an extension. */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;
const MAX_NAME_LENGTH = 60;

/** A file name without extension that works on every system, for example "login-variant-a". */
export function fileBaseName(title: string): string {
  const words = title
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-/, '');
  const name = Array.from(words).slice(0, MAX_NAME_LENGTH).join('').replace(/-$/, '');
  if (name === '') {
    return 'design';
  }
  return RESERVED.test(name) ? `${name}-design` : name;
}

/** The bytes of a base64 PNG, or undefined when it is not a PNG or too big. */
export function decodePng(base64: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return undefined;
  }
  const bytes = Buffer.from(base64, 'base64');
  const isPng = PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
  return isPng && bytes.length <= MAX_EXPORT_BYTES ? new Uint8Array(bytes) : undefined;
}

/**
 * The static HTML for Figma, next to the mockup. `id` must be random: the container can write into
 * this folder, and with a known name it could put a symbolic link there at the right moment.
 */
export function figmaPath(mockupPath: string, id: string): string {
  return mockupPath.replace(/\.html$/i, `.${id}.figma.html`);
}

function uniqueName(title: string, used: Set<string>): string {
  const base = fileBaseName(title);
  let name = base;
  for (let count = 2; used.has(name); count++) {
    name = `${base}-${count}`;
  }
  used.add(name);
  return name;
}

/** HTML, PNG and SVG of all designs, and designs.json. `missing` has the names of failed files. */
export function buildZip(
  designs: readonly MockupDesign[],
  items: readonly ZipItem[],
): { zip: Uint8Array; missing: string[] } {
  const files: Zippable = {};
  const missing: string[] = [];
  const used = new Set<string>();
  const list = designs.map((design) => {
    const item = items.find((candidate) => candidate.id === design.id);
    const name = uniqueName(design.title, used);
    const png = item?.png === undefined ? undefined : decodePng(item.png);
    const content: [string, Uint8Array | undefined][] = [
      ['html', strToU8(design.html)],
      ['png', png],
      ['svg', item?.svg === undefined ? undefined : strToU8(item.svg)],
    ];
    const names: string[] = [];
    const failed: string[] = [];
    for (const [extension, bytes] of content) {
      const file = `${name}.${extension}`;
      if (bytes === undefined) {
        failed.push(extension);
        missing.push(file);
      } else {
        files[file] = bytes;
        names.push(file);
      }
    }
    const size = item?.size ?? design.size;
    return {
      title: design.title,
      ...(design.description === undefined ? {} : { description: design.description }),
      device: design.device,
      width: size.width,
      height: size.height,
      files: names,
      ...(failed.length === 0 ? {} : { missing: failed }),
    };
  });
  files['designs.json'] = strToU8(`${JSON.stringify({ designs: list }, undefined, 2)}\n`);
  return { zip: zipSync(files), missing };
}
