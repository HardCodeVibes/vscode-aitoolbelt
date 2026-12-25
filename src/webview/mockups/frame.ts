// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Messages between the panel and the sandboxed frame of a mockup. The frame runs code of an agent,
// so the panel checks every message.

import type { SavedFormat } from '../../mockups/protocol';

export const MOCKUP_SOURCE = 'aitoolbelt-mockup';

export type FrameFormat = SavedFormat | 'figmaClipboard';

export type ToFrame =
  | { source: typeof MOCKUP_SOURCE; type: 'library'; code: string }
  | { source: typeof MOCKUP_SOURCE; type: 'export'; requestId: string; format: FrameFormat };

export type FromFrame =
  | { source: typeof MOCKUP_SOURCE; type: 'ready' }
  | { source: typeof MOCKUP_SOURCE; type: 'linkBlocked' }
  | { source: typeof MOCKUP_SOURCE; type: 'result'; requestId: string; ok: true; data: string }
  | { source: typeof MOCKUP_SOURCE; type: 'result'; requestId: string; ok: false; error: string };

export function isFromFrame(value: unknown): value is FromFrame {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  if (message['source'] !== MOCKUP_SOURCE) {
    return false;
  }
  switch (message['type']) {
    case 'ready':
    case 'linkBlocked':
      return true;
    case 'result':
      return (
        typeof message['requestId'] === 'string' &&
        (message['ok'] === true
          ? typeof message['data'] === 'string'
          : message['ok'] === false && typeof message['error'] === 'string')
      );
    default:
      return false;
  }
}
