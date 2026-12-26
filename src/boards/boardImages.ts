// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { fileKey, imageType, resolveLink } from './boardFiles';
import { LIMITS } from './types';

/** See the message "image" in protocol.ts. Empty: the view shows a link. */
export interface ImageAnswer {
  file?: number;
  data?: string;
}

/**
 * The images of one page of a tab, with limits: an agent can write thousands of addresses into a board,
 * also many for the same file. So the real file counts, not the address.
 */
export class BoardImages {
  /** The number of each file that the view has. */
  private readonly sent = new Map<string, number>();
  /** Files that are no image, with their size and time. */
  private readonly refused = new Map<string, string>();
  private bytes = 0;
  private last: Promise<unknown> = Promise.resolve();

  /** The files are read one after the other. */
  read(board: vscode.Uri, src: string): Promise<ImageAnswer> {
    const answer = this.last.then(() => this.readNow(board, src)).catch(() => ({}));
    this.last = answer;
    return answer;
  }

  private async readNow(board: vscode.Uri, src: string): Promise<ImageAnswer> {
    const link = await resolveLink(board, src);
    if (!link.ok) {
      return {};
    }
    const key = await fileKey(link.value);
    const known = this.sent.get(key);
    if (known !== undefined) {
      return { file: known };
    }
    const { size, mtime } = await vscode.workspace.fs.stat(link.value);
    const stamp = `${size} ${mtime}`;
    if (!this.hasRoom(size) || this.refused.get(key) === stamp) {
      return {};
    }
    const bytes = await vscode.workspace.fs.readFile(link.value);
    const type = imageType(bytes);
    if (type === undefined) {
      this.refused.set(key, stamp);
      return {};
    }
    // Again: the file can have grown.
    if (!this.hasRoom(bytes.length)) {
      return {};
    }
    const file = this.sent.size + 1;
    this.sent.set(key, file);
    this.bytes += bytes.length;
    return { file, data: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` };
  }

  private hasRoom(size: number): boolean {
    return (
      size <= LIMITS.imageBytes &&
      this.sent.size < LIMITS.images &&
      this.bytes + size <= LIMITS.imagesBytes
    );
  }
}
