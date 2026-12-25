// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: prepares the HTML of an agent for the sandboxed frame, and finds addresses that the CSP
// blocks.

/** CSP inside the frame. data: and blob: in connect-src are for the PNG export (no network). */
export const MOCKUP_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data: blob:',
  'media-src data: blob:',
  'connect-src data: blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const BOM = 0xfeff;

/**
 * Puts the CSP and the runtime before everything of the mockup. The mockup is never parsed to find
 * a place: tricks with comments could then move its scripts before the CSP. The HTML parser ignores
 * the second doctype and still takes the attributes of a later <html> tag.
 */
export function prepareMockup(html: string, runtimeSource: string): string {
  // Both texts would end or change the script tag. The escapes mean the same in JavaScript strings.
  const runtime = runtimeSource
    .replace(/<\/(script)/gi, (_match, name: string) => `<\\/${name}`)
    .replace(/<!--/g, () => '<\\!--');
  // A BOM in the middle of the text would end the head too early.
  const content = html.charCodeAt(0) === BOM ? html.slice(1) : html;
  return `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${MOCKUP_CSP}"><script>${runtime}</script>${content}`;
}

// The length limits keep the search fast for broken or hostile HTML.
const TAG = /<(?:script|link|img|source|video|audio|iframe|image|use|input)\s[^>]{0,4000}/gi;
const ATTRIBUTE =
  /\s(?:src|href|srcset|poster|xlink:href)\s{0,9}=\s{0,9}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const CSS_ADDRESS = /(?:url\(\s{0,9}["']?|@import\s{1,9}["'])((?:https?:)?\/\/[^"')\s]{1,2000})/gi;
const EXTERNAL = /^(?:https?:)?\/\/\S/i;

/** Addresses of files on the network that the HTML loads, each one once. */
export function externalAddresses(html: string, max = 5): string[] {
  const found = new Set<string>();
  for (const [tag] of html.matchAll(TAG)) {
    for (const match of tag.matchAll(ATTRIBUTE)) {
      const value = match[1] ?? match[2] ?? match[3] ?? '';
      // srcset is a list: "a.png 1x, b.png 2x".
      for (const part of value.split(/,\s/)) {
        const address = part.trim().split(/\s/)[0] ?? '';
        if (EXTERNAL.test(address)) {
          found.add(address);
        }
      }
    }
    if (found.size >= max) {
      return [...found].slice(0, max);
    }
  }
  for (const match of html.matchAll(CSS_ADDRESS)) {
    found.add(match[1] ?? '');
    if (found.size >= max) {
      break;
    }
  }
  return [...found].slice(0, max);
}
