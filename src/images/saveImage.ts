// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Saves a picture where an agent in the container can read it. No vscode. */

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { IMAGES_CONTAINER_FOLDER, imageName, imageTypeOf, isImageName } from './format';

const MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/**
 * The container can write into `workspace`, so no part of the path may be a symbolic link. Known
 * limit, as for the bridge: a program that changes a folder in the same moment is not noticed.
 */
async function checkFolder(folder: string): Promise<void> {
  if (!(await fs.lstat(folder)).isDirectory()) {
    throw new Error('A part of the path of the pictures is not a real folder.');
  }
}

const isError = (error: unknown, code: string): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === code;

/** Makes only the last folder: the others belong to each coding environment. */
async function imagesFolder(environment: string): Promise<string> {
  const aitools = path.join(environment, 'workspace', '.aitools');
  await checkFolder(path.dirname(aitools));
  await checkFolder(aitools);
  const images = path.join(aitools, 'images');
  await fs.mkdir(images).catch((error: unknown) => {
    if (!isError(error, 'EEXIST')) {
      throw error;
    }
  });
  await checkFolder(images);
  return images;
}

async function removeOld(folder: string): Promise<void> {
  for (const name of (await fs.readdir(folder)).filter(isImageName)) {
    const file = path.join(folder, name);
    try {
      const stat = await fs.lstat(file);
      if (stat.isFile() && Date.now() - stat.mtimeMs > MAX_AGE_MS) {
        await fs.unlink(file);
      }
    } catch {
      // Another window removed it, or it is in use. The next save tries again.
    }
  }
}

/**
 * Saves a PNG or JPEG in the coding environment with this folder, and gives its path in the
 * container. Rejects for all other files. The name never comes from the sender.
 */
export async function saveImage(
  environment: string,
  data: Uint8Array,
  maxBytes: number,
): Promise<string> {
  const type = imageTypeOf(data);
  if (type === undefined || data.length > maxBytes) {
    throw new Error('This is not a PNG or JPEG picture, or it is too big.');
  }
  const folder = await imagesFolder(environment);
  // The pictures can be private, so they never get into Git. Before the first picture.
  await fs
    .writeFile(path.join(folder, '.gitignore'), '*\n', { flag: 'wx' })
    .catch((error: unknown) => {
      if (!isError(error, 'EEXIST')) {
        throw error;
      }
    });
  await removeOld(folder).catch(() => undefined);
  const name = imageName(new Date(), type, randomBytes(4).toString('hex'));
  // "wx": never an existing file, and never through a link.
  await fs.writeFile(path.join(folder, name), data, { flag: 'wx' });
  return `${IMAGES_CONTAINER_FOLDER}/${name}`;
}
