// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect } from 'react';

type Viewport = Pick<VisualViewport, 'height' | 'pageTop' | 'scale'>;

/**
 * The keyboard of a phone covers the page and does not make it smaller. iOS also moves the page up.
 * `height` is what the keyboard covers, `top` is where the visible part starts.
 */
export function keyboardOf(
  pageHeight: number,
  { height, pageTop, scale }: Viewport,
): { height: number; top: number } {
  // After a zoom with two fingers, the browser itself moves the page to the field.
  const covered = scale > 1.01 ? 0 : Math.round((pageHeight - height) * 10) / 10;
  return covered > 0 ? { height: covered, top: pageTop } : { height: 0, top: 0 };
}

/** From so much on it is a keyboard, and not only a bar of the browser. */
const MIN_KEYBOARD = 100;

/** Less than this is visible: `tiny` has no room for the header, `small` none for the notes. */
function sizeOf(visible: number): 'tiny' | 'small' | undefined {
  return visible < 280 ? 'tiny' : visible < 340 ? 'small' : undefined;
}

/** Keeps the page in the visible part, see `.page` in phone.css. */
export function useKeyboard(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) {
      return undefined;
    }
    const { style, dataset } = document.documentElement;
    const setVisible = (size: string | undefined): void => {
      if (size === undefined) {
        delete dataset['visible'];
      } else {
        dataset['visible'] = size;
      }
    };
    const update = (): void => {
      const pageHeight = document.documentElement.clientHeight;
      const { height, top } = keyboardOf(pageHeight, viewport);
      setVisible(height > MIN_KEYBOARD ? sizeOf(pageHeight - height) : undefined);
      style.setProperty('--keyboard', `${String(height)}px`);
      style.setProperty('--page-top', `${String(top)}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      setVisible(undefined);
      style.removeProperty('--keyboard');
      style.removeProperty('--page-top');
    };
  }, []);
}
