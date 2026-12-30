// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { ApiString } from '../api/protocol';
import type { AppRuntimeString } from '../apps/protocol';
import type { ReviewString } from '../apps/reviewProtocol';
import type { ArchiveString } from '../archives/protocol';
import type { BoardString } from '../boards/protocol';
import type { ChangelogString } from '../changelog/protocol';
import type { HandoverString } from '../handovers/protocol';
import type { MockupString } from '../mockups/protocol';
import type { ProgressString } from '../progress/protocol';
import type { PromptString } from '../prompts/protocol';
import type { RemoteString } from '../remote/protocol';
import type { WebviewString } from '../sessions/protocol';
import type { TableString } from '../tables/protocol';
import type { WorkflowString } from '../workflows/protocol';
import type { WorkflowReviewString } from '../workflows/reviewProtocol';

let translations: Partial<Record<string, string>> | undefined;

function load(): Partial<Record<string, string>> {
  if (translations === undefined) {
    translations = {};
    const raw = document.getElementById('root')?.dataset['strings'];
    if (raw) {
      try {
        translations = JSON.parse(raw) as Record<string, string>;
      } catch {
        // keep English
      }
    }
  }
  return translations;
}

/** Returns the translated text (from the extension), else the English text. */
export function t(
  text:
    | WebviewString
    | ApiString
    | ChangelogString
    | PromptString
    | ReviewString
    | AppRuntimeString
    | MockupString
    | ArchiveString
    | TableString
    | ProgressString
    | HandoverString
    | BoardString
    | WorkflowString
    | WorkflowReviewString
    | RemoteString,
  ...args: (string | number)[]
): string {
  const value = load()[text] ?? text;
  return value.replace(/\{(\d+)\}/g, (match, index: string) => {
    const arg = args[Number(index)];
    return arg === undefined ? match : String(arg);
  });
}
