// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Reads the files of a request right before it is built. No vscode.

import { MAX_BODY_BYTES, UploadError, type UploadFile } from '../prompts/resolver';
import { API_PLACEHOLDER_TYPES, collectFields, parseTemplate } from '../prompts/template';
import type { FileContent } from './requestBody';

/** The "upload" fields of a request text, each once. */
export function uploadNames(text: string): string[] {
  return collectFields(parseTemplate(text, API_PLACEHOLDER_TYPES)).fields.flatMap(
    ({ name, type }) => (type === 'upload' ? [name] : []),
  );
}

/** Names without a file are left out. Reads one after the other. */
export async function readUploads(
  names: readonly string[],
  uploads: ReadonlyMap<string, UploadFile>,
): Promise<
  { ok: true; files: Map<string, FileContent> } | { ok: false; name: string; error: UploadError }
> {
  const chosen = names.flatMap((name) => {
    const upload = uploads.get(name);
    return upload ? [{ name, upload }] : [];
  });
  let size = 0;
  for (const { name, upload } of chosen) {
    size += upload.size;
    if (size > MAX_BODY_BYTES) {
      return { ok: false, name, error: upload.tooBig() };
    }
  }
  const files = new Map<string, FileContent>();
  for (const { name, upload } of chosen) {
    try {
      files.set(name, { fileName: upload.fileName, bytes: await upload.read() });
    } catch (error) {
      if (!(error instanceof UploadError)) {
        throw error;
      }
      return { ok: false, name, error };
    }
  }
  return { ok: true, files };
}
