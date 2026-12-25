// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { MAX_EXPORT_BYTES, type ExportFailure } from '../../mockups/protocol';
import { MOCKUP_SOURCE, isFromFrame, type FrameFormat, type ToFrame } from './frame';

/** Time limit of one export. */
export const EXPORT_TIMEOUT_MS = 30_000;

export class ExportError extends Error {
  constructor(readonly reason: ExportFailure) {
    super(reason);
  }
}

interface Request {
  format: FrameFormat;
  resolve: (data: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Talks to the runtime in one mockup frame. Create it before the frame gets its content. The frame
 * runs code of an agent: only messages of this frame, for an open request, count.
 */
export class FrameClient {
  private readonly requests = new Map<string, Request>();
  private readonly whenReady: Promise<void>;
  private setReady: () => void = () => undefined;
  private library: Promise<void> | undefined;
  private count = 0;

  constructor(
    private readonly frame: HTMLIFrameElement,
    private readonly getLibrary: () => Promise<string>,
  ) {
    this.whenReady = new Promise((resolve) => {
      this.setReady = resolve;
    });
    window.addEventListener('message', this.onMessage);
  }

  /** The export in the current state of the mockup. PNG data is base64. */
  export(format: FrameFormat): Promise<string> {
    const requestId = String(++this.count);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.take(requestId)?.reject(new ExportError('timeout'));
      }, EXPORT_TIMEOUT_MS);
      this.requests.set(requestId, { format, resolve, reject, timer });
      this.start(requestId, format).catch((error: unknown) => {
        this.take(requestId)?.reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  dispose(): void {
    window.removeEventListener('message', this.onMessage);
    for (const requestId of [...this.requests.keys()]) {
      this.take(requestId)?.reject(new ExportError('failed'));
    }
  }

  private async start(requestId: string, format: FrameFormat): Promise<void> {
    await this.whenReady;
    this.library ??= this.sendLibrary();
    await this.library;
    if (this.requests.has(requestId)) {
      this.post({ source: MOCKUP_SOURCE, type: 'export', requestId, format });
    }
  }

  private async sendLibrary(): Promise<void> {
    try {
      this.post({ source: MOCKUP_SOURCE, type: 'library', code: await this.getLibrary() });
    } catch (error) {
      this.library = undefined;
      throw error;
    }
  }

  private post(message: ToFrame): void {
    // The sandboxed frame has no origin that could be named here.
    this.frame.contentWindow?.postMessage(message, '*');
  }

  private take(requestId: string): Request | undefined {
    const request = this.requests.get(requestId);
    if (request) {
      clearTimeout(request.timer);
      this.requests.delete(requestId);
    }
    return request;
  }

  private readonly onMessage = (event: MessageEvent<unknown>): void => {
    if (event.source === null || event.source !== this.frame.contentWindow) {
      return;
    }
    const message = event.data;
    if (!isFromFrame(message)) {
      return;
    }
    if (message.type === 'ready') {
      // A new page in the frame does not have the library.
      this.library = undefined;
      this.setReady();
      return;
    }
    const request = message.type === 'result' ? this.take(message.requestId) : undefined;
    if (request === undefined || message.type !== 'result') {
      return;
    }
    if (!message.ok) {
      // The text can come from the mockup, so the user never sees it in a message.
      // eslint-disable-next-line no-console -- the only place where a developer finds the cause
      console.warn('AI ToolBelt: the export failed in the mockup:', message.error);
      request.reject(new ExportError('failed'));
      return;
    }
    // Base64 needs 4 characters for 3 bytes.
    const isPng = request.format === 'pngScreen' || request.format === 'pngFull';
    if (message.data.length > (isPng ? Math.ceil(MAX_EXPORT_BYTES / 3) * 4 : MAX_EXPORT_BYTES)) {
      request.reject(new ExportError('tooBig'));
      return;
    }
    request.resolve(message.data);
  };
}
