// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Makes the export files inside the mockup frame, in the current state of the mockup.

import { snapdom } from '@zumer/snapdom';
import { vector } from '@zumer/snapdom-vector';

import type { FrameFormat } from './frame';

const PNG_SCALE = 2;
/** Chromium cannot make a canvas with a longer side. */
const MAX_PNG_SIDE = 16_384;

export function pngScale(width: number, height: number): number {
  return Math.min(PNG_SCALE, MAX_PNG_SIDE / Math.max(width, height, 1));
}

/** The page as HTML without code. Values that the user typed or chose are part of it. */
export function staticHtml(doc: Document): string {
  const root = doc.documentElement;
  const copy = root.cloneNode(true) as HTMLElement;
  const controls = copy.querySelectorAll('input, textarea, option');
  root.querySelectorAll('input, textarea, option').forEach((control, index) => {
    const target = controls[index];
    if (target === undefined) {
      return;
    }
    if (control instanceof HTMLTextAreaElement) {
      target.textContent = control.value;
    } else if (control instanceof HTMLOptionElement) {
      target.toggleAttribute('selected', control.selected);
    } else if (control instanceof HTMLInputElement) {
      if (control.type === 'checkbox' || control.type === 'radio') {
        target.toggleAttribute('checked', control.checked);
      } else if (control.type !== 'file') {
        target.setAttribute('value', control.value);
      }
    }
  });
  // <noscript> would show its text now, and a <template> can hide more code.
  copy
    .querySelectorAll('script, noscript, template, iframe, frame, object, embed, meta[http-equiv]')
    .forEach((node) => {
      node.remove();
    });
  for (const element of [copy, ...copy.querySelectorAll('*')]) {
    for (const name of element.getAttributeNames()) {
      // Browsers ignore spaces and line breaks in "javascript:".
      const value = (element.getAttribute(name) ?? '').replace(/[\p{Cc}\s]/gu, '');
      if (/^on/i.test(name) || /^javascript:/i.test(value)) {
        element.removeAttribute(name);
      }
    }
  }
  return `<!DOCTYPE html>\n${copy.outerHTML}\n`;
}

async function png(win: Window, screenOnly: boolean): Promise<string> {
  const root = win.document.documentElement;
  const scale = screenOnly
    ? pngScale(win.innerWidth, win.innerHeight)
    : pngScale(root.scrollWidth, root.scrollHeight);
  const canvas = await snapdom.toCanvas(root, {
    dpr: 1,
    scale,
    backgroundColor: '#ffffff',
    ...(screenOnly ? { clip: 'viewport' as const } : {}),
  });
  const data = canvas.toDataURL('image/png').split(',')[1] ?? '';
  if (data === '') {
    throw new Error('The image is empty.');
  }
  return data;
}

/**
 * The HTML of the Figma clipboard format. The library can only write it to the clipboard, but the
 * sandboxed frame has no right to do that. So the call gets a stand-in for the clipboard.
 */
async function figmaHtml(win: Window): Promise<string> {
  const capture = await snapdom(win.document.documentElement, { plugins: [vector()] });
  type Content = Record<string, Blob | string | PromiseLike<Blob | string>>;
  let html: Blob | string | PromiseLike<Blob | string> | undefined;
  class FakeItem {
    constructor(readonly content: Content) {}
  }
  const targets: [object, string, unknown][] = [
    [win, 'ClipboardItem', FakeItem],
    [
      win.navigator,
      'clipboard',
      {
        write: (items: FakeItem[]) => {
          html = items[0]?.content['text/html'];
          return Promise.resolve();
        },
      },
    ],
  ];
  const old = targets.map(([object, name]) => Object.getOwnPropertyDescriptor(object, name));
  for (const [object, name, value] of targets) {
    Object.defineProperty(object, name, { configurable: true, writable: true, value });
  }
  try {
    await capture.toFigma();
  } finally {
    targets.forEach(([object, name], index) => {
      const descriptor = old[index];
      if (descriptor === undefined) {
        // The real one is on the prototype (navigator.clipboard).
        Reflect.deleteProperty(object, name);
      } else {
        Object.defineProperty(object, name, descriptor);
      }
    });
  }
  const content = await html;
  if (content === undefined || content === '') {
    throw new Error('The Figma export is empty.');
  }
  return typeof content === 'string' ? content : content.text();
}

const TARGET_ATTRIBUTE = 'data-aitoolbelt-target';

/**
 * The exports are copies, and in a copy no element is the `:target` of a "#" link. What such a link
 * opened would be missing. So the element gets an attribute, and the styles use the attribute.
 * Returns a function that restores the page.
 */
function pinTarget(doc: Document): () => void {
  const target = doc.querySelector(':target');
  if (!target) {
    return () => undefined;
  }
  const changed: [HTMLStyleElement, string][] = [];
  for (const style of doc.querySelectorAll('style')) {
    const css = style.textContent;
    const pinned = css.replace(/:target(?![\w-])/g, `[${TARGET_ATTRIBUTE}]`);
    if (pinned !== css) {
      changed.push([style, css]);
      style.textContent = pinned;
    }
  }
  target.setAttribute(TARGET_ATTRIBUTE, '');
  return () => {
    target.removeAttribute(TARGET_ATTRIBUTE);
    for (const [style, css] of changed) {
      style.textContent = css;
    }
  };
}

export async function runExport(win: Window, format: FrameFormat): Promise<string> {
  // PNG does not need it.
  const restore =
    format === 'pngScreen' || format === 'pngFull' ? undefined : pinTarget(win.document);
  try {
    return await makeExport(win, format);
  } finally {
    restore?.();
  }
}

async function makeExport(win: Window, format: FrameFormat): Promise<string> {
  switch (format) {
    case 'pngScreen':
      return png(win, true);
    case 'pngFull':
      return png(win, false);
    case 'svg': {
      const capture = await snapdom(win.document.documentElement, { plugins: [vector()] });
      return capture.toVector();
    }
    case 'figmaHtml':
      return staticHtml(win.document);
    case 'figmaClipboard':
      return figmaHtml(win);
  }
}
