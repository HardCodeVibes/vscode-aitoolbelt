// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Distance to the edges of the page. */
const EDGE = 8;
const GAP = 3;

/**
 * Puts a list or a menu below its button, over everything else ("position: fixed"). Without enough space it
 * goes above. It never leaves the page: a long one scrolls.
 */
export function placePopup(
  popup: HTMLElement,
  anchor: HTMLElement,
  options: { maxHeight?: number; hasAnchorWidth?: boolean } = {},
): void {
  const { maxHeight = Infinity, hasAnchorWidth = false } = options;
  const { top, bottom, left, right, width } = anchor.getBoundingClientRect();
  const { innerHeight, innerWidth } = window;
  const below = innerHeight - bottom - GAP - EDGE;
  const above = top - GAP - EDGE;
  const isAbove = below < Math.min(popup.scrollHeight, maxHeight) && above > below;
  popup.style.top = isAbove ? 'auto' : px(bottom + GAP);
  popup.style.bottom = isAbove ? px(innerHeight - top + GAP) : 'auto';
  popup.style.maxHeight = px(Math.min(isAbove ? above : below, maxHeight));
  if (hasAnchorWidth) {
    popup.style.left = px(left);
    popup.style.width = px(width);
  } else {
    popup.style.left = px(Math.min(Math.max(right - popup.offsetWidth, EDGE), innerWidth - EDGE));
  }
}

const px = (value: number): string => String(Math.round(value)) + 'px';
