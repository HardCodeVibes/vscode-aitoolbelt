// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Makes a picture of the user small enough to send. The new picture has only its pixels: no place and no
 * other data of the camera.
 */

import { MAX_IMAGE_BYTES } from '../../remote/types';

const MAX_PNG_BYTES = 1024 * 1024;

/**
 * Longest side and JPEG quality, until the picture is small enough. The first one is nearly always enough.
 * Known limit: small text in a very long screenshot is hard to read after it.
 */
const TRIES = [
  { side: 2000, quality: 0.85 },
  { side: 2000, quality: 0.6 },
  { side: 1400, quality: 0.6 },
  { side: 1000, quality: 0.5 },
];

/** Never larger than it was. */
export function sizeFor(
  width: number,
  height: number,
  side: number,
): { width: number; height: number } {
  const scale = Math.min(1, side / Math.max(width, height));
  const fit = (length: number): number => Math.max(1, Math.round(length * scale));
  return { width: fit(width), height: fit(height) };
}

function load(image: HTMLImageElement, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    image.onload = () => {
      resolve();
    };
    image.onerror = () => {
      reject(new Error('The browser cannot read this picture.'));
    };
    image.src = url;
  });
}

function encode(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('The browser cannot write this picture.'));
        }
      },
      type,
      quality,
    );
  });
}

/** Fails when the browser cannot read the file. */
export async function shrinkPicture(file: Blob): Promise<Blob> {
  const url = URL.createObjectURL(file);
  // An image element turns a photo as its EXIF data says, in all browsers.
  const image = new Image();
  const canvas = document.createElement('canvas');
  try {
    await load(image, url);
    const { naturalWidth, naturalHeight } = image;
    const context = canvas.getContext('2d');
    if (!context || naturalWidth === 0 || naturalHeight === 0) {
      throw new Error('There is nothing to draw.');
    }
    for (const { side, quality } of TRIES) {
      // Directly at the small size: iOS has no canvas for all pixels of a photo.
      const { width, height } = sizeFor(naturalWidth, naturalHeight, side);
      canvas.width = width; // Also clears it and all settings.
      canvas.height = height;
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, width, height);
      if (file.type === 'image/png') {
        const png = await encode(canvas, 'image/png');
        if (png.size <= MAX_PNG_BYTES) {
          return png;
        }
      }
      // A JPEG has no transparent parts. They would be black.
      context.globalCompositeOperation = 'destination-over';
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, height);
      const jpeg = await encode(canvas, 'image/jpeg', quality);
      if (jpeg.size <= MAX_IMAGE_BYTES) {
        return jpeg;
      }
    }
    throw new Error('The picture is too large.');
  } finally {
    // Now, not some time later: a photo needs up to 200 MB, and the next one comes directly after it.
    canvas.width = 0;
    canvas.height = 0;
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

export function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = reader.result as string; // `readAsDataURL` always gives a text.
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => {
      reject(new Error('The picture cannot be read.'));
    };
    reader.readAsDataURL(blob);
  });
}
