// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Removes the types of a script. This file runs inside of QuickJS, never in Node.js: a short script
// can become many megabytes here, and a full JavaScript memory ends the whole extension host.
// scripts/build/scriptWorker.ts puts it with sucrase into the text of 'removeTypes.bundle'.

import { transform } from 'sucrase';

export type WithoutTypes = { code: string } | { message: string; line?: number };

/** The lines stay the same. Gives WithoutTypes as JSON text. */
function removeTypes(script: string, maxCode: number, maxError: number): string {
  let result: WithoutTypes;
  try {
    const { code } = transform(script, {
      transforms: ['typescript', 'imports'],
      disableESTransforms: true,
      // Else an import that is not used goes away without a message.
      keepUnusedImports: true,
    });
    result =
      code.length > maxCode ? { message: 'The script is too big without its types.' } : { code };
  } catch (error) {
    if (error instanceof Error && error.name === 'InternalError') {
      // From QuickJS, for example "out of memory".
      return JSON.stringify({ message: 'The script is too big or too deeply nested.' });
    }
    // "Unexpected token (3:5)"
    const text = error instanceof Error ? error.message : String(error);
    const [, message = text, line] = /^(.*) \((\d+):\d+\)$/s.exec(text) ?? [];
    result = {
      message: `SyntaxError: ${message.slice(0, maxError)}`,
      ...(line === undefined ? {} : { line: Number(line) }),
    };
  }
  return JSON.stringify(result);
}

(globalThis as { removeTypes?: typeof removeTypes }).removeTypes = removeTypes;
