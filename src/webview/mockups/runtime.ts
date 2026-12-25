// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Runs first inside the sandboxed frame of a mockup: links, and the start of an export. It is small,
// because it is in every mockup. The export library comes later, with the first export.

import { MOCKUP_SOURCE, type FrameFormat, type FromFrame, type ToFrame } from './frame';

type ExportFunction = (win: Window, format: FrameFormat) => Promise<string>;

function removeFrames(root: ParentNode): void {
  root.querySelectorAll('iframe, frame, object, embed').forEach((element) => {
    element.remove();
  });
}

/** Returns a function that removes the listeners (for tests). */
export function installRuntime(win: Window): () => void {
  const post = (message: FromFrame): void => {
    // The origin of the panel is not known here. The data is only about the mockup itself.
    win.parent.postMessage(message, '*');
  };

  // A CSP does not stop WebRTC. Best effort: remove it before the mockup runs.
  Reflect.deleteProperty(win, 'RTCPeerConnection');
  Reflect.deleteProperty(win, 'webkitRTCPeerConnection');

  // A nested frame would have WebRTC again.
  const watcher = new MutationObserver(() => {
    for (const root of roots) {
      removeFrames(root);
    }
  });
  const roots: ParentNode[] = [];
  const watch = (root: Document | ShadowRoot): void => {
    roots.push(root);
    watcher.observe(root, { childList: true, subtree: true });
  };
  watch(win.document);
  const attachShadow = Reflect.get(Element.prototype, 'attachShadow');
  Element.prototype.attachShadow = function (this: Element, init: ShadowRootInit): ShadowRoot {
    const root = attachShadow.call(this, init);
    watch(root);
    return root;
  };

  const onLoad = (): void => {
    post({ source: MOCKUP_SOURCE, type: 'ready' });
  };

  // On window in the bubble phase: the mockup can handle its own clicks first.
  const onClick = (event: Event): void => {
    const target = event.composedPath()[0];
    const link =
      event.defaultPrevented || !(target instanceof Element) ? null : target.closest('a[href]');
    const href = link?.getAttribute('href')?.trim();
    if (href === undefined || /^javascript:/i.test(href)) {
      return;
    }
    // In a srcdoc frame, even "#x" would leave the mockup: it is relative to the panel.
    event.preventDefault();
    if (href.startsWith('#')) {
      win.location.hash = href;
    } else {
      post({ source: MOCKUP_SOURCE, type: 'linkBlocked' });
    }
  };

  const onMessage = (event: MessageEvent<unknown>): void => {
    if (event.source !== win.parent) {
      return;
    }
    const message = event.data as ToFrame | null;
    if (message?.source !== MOCKUP_SOURCE) {
      return;
    }
    if (message.type === 'library') {
      const script = win.document.createElement('script');
      script.textContent = message.code;
      win.document.head.append(script);
      script.remove();
      return;
    }
    void runExport(message.requestId, message.format);
  };

  const runExport = async (requestId: string, format: FrameFormat): Promise<void> => {
    try {
      const run = (globalThis as { __aitoolbeltExport?: ExportFunction }).__aitoolbeltExport;
      if (run === undefined) {
        throw new Error('The export library is missing.');
      }
      const data = await run(win, format);
      post({ source: MOCKUP_SOURCE, type: 'result', requestId, ok: true, data });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      post({ source: MOCKUP_SOURCE, type: 'result', requestId, ok: false, error: text });
    }
  };

  win.addEventListener('load', onLoad);
  win.addEventListener('click', onClick);
  win.addEventListener('message', onMessage);
  return () => {
    watcher.disconnect();
    Element.prototype.attachShadow = attachShadow;
    win.removeEventListener('load', onLoad);
    win.removeEventListener('click', onClick);
    win.removeEventListener('message', onMessage);
  };
}
