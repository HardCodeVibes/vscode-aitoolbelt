// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Devices of the design mockups and their sizes in CSS pixels. Pure: also used by the WebView. */

export type MockupDevice = 'smartphone' | 'tablet' | 'desktop' | 'custom';
export type MockupOrientation = 'portrait' | 'landscape';

export interface MockupSize {
  width: number;
  height: number;
}

export const DEVICE_SIZES: Record<
  Exclude<MockupDevice, 'custom'>,
  Record<MockupOrientation, MockupSize>
> = {
  smartphone: {
    portrait: { width: 390, height: 844 },
    landscape: { width: 844, height: 390 },
  },
  tablet: {
    portrait: { width: 820, height: 1180 },
    landscape: { width: 1180, height: 820 },
  },
  desktop: {
    portrait: { width: 900, height: 1440 },
    landscape: { width: 1440, height: 900 },
  },
};

export const DEFAULT_ORIENTATION: Record<Exclude<MockupDevice, 'custom'>, MockupOrientation> = {
  smartphone: 'portrait',
  tablet: 'portrait',
  desktop: 'landscape',
};
