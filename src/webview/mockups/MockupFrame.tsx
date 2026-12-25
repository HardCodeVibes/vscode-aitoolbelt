// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useRef } from 'react';

import type { MockupSize } from '../../mockups/devices';
import { FrameClient } from './frameClient';

/** No allow-same-origin: the mockup must not reach the panel or the VS Code API. */
export const SANDBOX = 'allow-scripts allow-forms';

/** The sandboxed frame of the open mockup. A new `key` starts the mockup again. */
export function MockupFrame(props: {
  title: string;
  srcdoc: string;
  size: MockupSize;
  scale: number;
  getLibrary: () => Promise<string>;
  onClient: (client: FrameClient, frame: HTMLIFrameElement) => void;
}) {
  const { title, srcdoc, size, scale, getLibrary, onClient } = props;
  const ref = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) {
      return undefined;
    }
    // The client must listen before the mockup loads: the frame reports "ready" only once.
    const client = new FrameClient(frame, getLibrary);
    onClient(client, frame);
    frame.setAttribute('srcdoc', srcdoc);
    return () => {
      client.dispose();
    };
  }, [srcdoc, getLibrary, onClient]);

  return (
    <div className="device" style={{ width: size.width * scale, height: size.height * scale }}>
      <iframe
        ref={ref}
        title={title}
        sandbox={SANDBOX}
        style={{ width: size.width, height: size.height, transform: `scale(${scale})` }}
      />
    </div>
  );
}
