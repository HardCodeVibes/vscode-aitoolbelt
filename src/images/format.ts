// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Types, names and limits of the pictures for coding agents. Pure: the page of the phone uses it too. */

export type ImageType = 'png' | 'jpeg';

/** Pictures of one message from the phone. */
export const MAX_IMAGES = 4;
/** One picture from the phone, after the page made it smaller. */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
/** All pictures of one message: as Base64, they must fit into the 16 MB that a dev tunnel takes. */
export const MAX_ALL_IMAGES_BYTES = 11 * 1024 * 1024;
/** The picture of the clipboard, as PNG. */
export const MAX_CLIPBOARD_IMAGE_BYTES = 10 * 1024 * 1024;
/** `workspace/.aitools/images` of the environment. */
export const IMAGES_CONTAINER_FOLDER = '/workspace/.aitools/images';

const FIRST_BYTES: Record<ImageType, readonly number[]> = {
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  jpeg: [0xff, 0xd8, 0xff],
};

/** From the bytes only. Never SVG: it can hold scripts. */
export function imageTypeOf(data: Uint8Array): ImageType | undefined {
  const isType = (type: ImageType): boolean =>
    FIRST_BYTES[type].every((byte, index) => data[index] === byte);
  return isType('png') ? 'png' : isType('jpeg') ? 'jpeg' : undefined;
}

/** For example `20261230-235959-1a2b3c4d.jpg`. `random` has 8 hex digits. */
export function imageName(now: Date, type: ImageType, random: string): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`;
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  return `${day}-${time}-${random}.${type === 'png' ? 'png' : 'jpg'}`;
}

export const isImageName = (name: string): boolean =>
  /^\d{8}-\d{6}-[0-9a-f]{8}\.(?:png|jpg)$/.test(name);
