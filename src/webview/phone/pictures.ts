// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The pictures of one Markdown file. */

import { LIMITS } from '../../boards/types';

/**
 * An `<img>` cannot send the key of the session, so the page loads each picture itself and gives it a
 * "blob:" address. An agent can write thousands of pictures into a file, so there are limits.
 */
export class Pictures {
  private readonly answers = new Map<string, Promise<string | undefined>>();
  private readonly loaded = new Set<string>();
  private urls: string[] = [];
  private bytes = 0;
  private isFull = false;
  private last: Promise<unknown> = Promise.resolve();
  /** Another one after `retry` and `dispose`: older answers do not count any more. */
  private life = Symbol();

  constructor(private readonly load: (src: string) => Promise<Blob>) {}

  /** One after the other. undefined: there is no picture to show. */
  get(src: string): Promise<string | undefined> {
    const known = this.answers.get(src);
    if (known) {
      return known;
    }
    if (this.answers.size >= LIMITS.images) {
      return Promise.resolve(undefined);
    }
    const { life } = this;
    const answer = this.last.then(() => this.loadNow(src, life));
    this.last = answer;
    this.answers.set(src, answer);
    return answer;
  }

  /**
   * After it, `get` loads all pictures again that are not there. Also the running one: its request can be
   * dead, for example after the phone was in the pocket, and all others wait for it.
   */
  retry(): void {
    this.life = Symbol();
    this.last = Promise.resolve();
    for (const src of [...this.answers.keys()]) {
      if (!this.loaded.has(src)) {
        this.answers.delete(src);
      }
    }
  }

  /** Works again after it. */
  dispose(): void {
    this.life = Symbol();
    for (const url of this.urls) {
      URL.revokeObjectURL(url);
    }
    this.urls = [];
    this.answers.clear();
    this.loaded.clear();
    this.last = Promise.resolve();
    this.bytes = 0;
    this.isFull = false;
  }

  private async loadNow(src: string, life: symbol): Promise<string | undefined> {
    if (this.life !== life || this.isFull) {
      return undefined;
    }
    let blob: Blob;
    try {
      blob = await this.load(src);
    } catch {
      return undefined;
    }
    if (this.life !== life) {
      return undefined;
    }
    if (this.bytes + blob.size > LIMITS.imagesBytes) {
      this.isFull = true;
      return undefined;
    }
    this.bytes += blob.size;
    const url = URL.createObjectURL(blob);
    this.urls.push(url);
    this.loaded.add(src);
    return url;
  }
}
