// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The exports of the panel: gets the data from the frames and hands it to the extension.

import type { MockupSize } from '../../mockups/devices';
import type {
  ExportFormat,
  FrameDesign,
  MockupFromWebview,
  MockupToWebview,
  ZipItem,
} from '../../mockups/protocol';
import { EXPORT_TIMEOUT_MS, ExportError, FrameClient } from './frameClient';
import { SANDBOX } from './MockupFrame';

/** Shorter than an export, so the export reports the error and the next one can ask again. */
const LIBRARY_TIMEOUT_MS = 10_000;

/** Asks the extension for data and waits for the answer. */
export class ExtensionRequests {
  private library: Promise<string> | undefined;
  private onLibrary: ((source: string) => void) | undefined;
  private onDesigns: ((designs: FrameDesign[]) => void) | undefined;

  constructor(private readonly post: (message: MockupFromWebview) => void) {}

  /** The export library. It is loaded once per panel, and again after an error. */
  readonly getLibrary = (): Promise<string> => {
    this.library ??= new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.library = undefined;
        reject(new ExportError('timeout'));
      }, LIBRARY_TIMEOUT_MS);
      this.onLibrary = (source) => {
        clearTimeout(timer);
        resolve(source);
      };
      this.post({ type: 'requestExportLibrary' });
    });
    return this.library;
  };

  zipDesigns(): Promise<FrameDesign[]> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new ExportError('timeout'));
      }, EXPORT_TIMEOUT_MS);
      this.onDesigns = (designs) => {
        clearTimeout(timer);
        resolve(designs);
      };
      this.post({ type: 'requestZipDesigns' });
    });
  }

  handle(message: MockupToWebview): void {
    if (message.type === 'exportLibrary') {
      this.onLibrary?.(message.source);
    } else if (message.type === 'zipDesigns') {
      this.onDesigns?.(message.designs);
    }
  }
}

async function zipItem(
  client: FrameClient,
  id: string,
  size: MockupSize,
  signal: AbortSignal,
): Promise<ZipItem> {
  // One failed file must not stop the ZIP: the extension lists what is missing.
  const make = (format: 'pngFull' | 'svg'): Promise<string | undefined> =>
    untilCancelled(
      client.export(format).catch(() => undefined),
      signal,
    );
  const png = await make('pngFull');
  const svg = await make('svg');
  return {
    id,
    size,
    ...(png === undefined ? {} : { png }),
    ...(svg === undefined ? {} : { svg }),
  };
}

/** Renders another design of the set in its start state. */
async function hiddenZipItem(
  design: FrameDesign,
  getLibrary: () => Promise<string>,
  signal: AbortSignal,
): Promise<ZipItem> {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', SANDBOX);
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  // Inside the view and not "display: none": Chromium slows down frames that nobody can see.
  frame.className = 'hidden-frame';
  frame.style.width = `${design.size.width}px`;
  frame.style.height = `${design.size.height}px`;
  const client = new FrameClient(frame, getLibrary);
  frame.setAttribute('srcdoc', design.srcdoc);
  document.body.append(frame);
  try {
    return await zipItem(client, design.id, design.size, signal);
  } finally {
    client.dispose();
    frame.remove();
  }
}

export interface ExportSource {
  id: string;
  size: MockupSize;
  client: FrameClient;
}

/** Stops waiting for `work` when the user cancels. */
function untilCancelled<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = (): void => {
      reject(new ExportError('failed'));
    };
    if (signal.aborted) {
      cancel();
    }
    signal.addEventListener('abort', cancel, { once: true });
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', cancel);
    });
  });
}

async function makeExport(
  format: ExportFormat,
  source: ExportSource,
  requests: ExtensionRequests,
  signal: AbortSignal,
): Promise<MockupFromWebview> {
  const { client } = source;
  switch (format) {
    case 'html':
      return { type: 'saveHtml' };
    case 'pngScreen':
    case 'pngFull':
    case 'svg':
    case 'figmaHtml':
      return { type: 'save', format, data: await client.export(format) };
    case 'figmaAgent':
      return { type: 'sendToFigma', html: await client.export('figmaHtml') };
    case 'figmaClipboard': {
      // The clipboard allows a write only shortly after a click. So the write starts now, and
      // the data comes later.
      const html = client
        .export('figmaClipboard')
        .then((text) => new Blob([text], { type: 'text/html' }));
      await Promise.all([
        html,
        navigator.clipboard.write([
          new ClipboardItem({
            'text/html': html,
            'text/plain': new Blob([''], { type: 'text/plain' }),
          }),
        ]),
      ]);
      return { type: 'figmaCopied' };
    }
    case 'zip': {
      const items: ZipItem[] = [];
      for (const design of await untilCancelled(requests.zipDesigns(), signal)) {
        items.push(
          design.id === source.id
            ? await zipItem(client, source.id, source.size, signal)
            : await hiddenZipItem(design, requests.getLibrary, signal),
        );
      }
      return { type: 'saveZip', items };
    }
  }
}

/**
 * Runs an export. The result is the message for the extension, also after an error. Only a ZIP can
 * be cancelled (`signal`): it can take minutes. Then there is no message.
 */
export async function exportMockup(
  format: ExportFormat,
  source: ExportSource,
  requests: ExtensionRequests,
  signal: AbortSignal,
): Promise<MockupFromWebview | undefined> {
  try {
    return await makeExport(format, source, requests, signal);
  } catch (error) {
    if (signal.aborted) {
      return undefined;
    }
    const reason = error instanceof ExportError ? error.reason : 'failed';
    return { type: 'exportFailed', format, reason };
  }
}
