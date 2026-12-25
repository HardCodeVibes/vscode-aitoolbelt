// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Loads the editor.ts of an app. No `vscode` import here: the caller gives the values in.

import { loadScriptModule, ScriptError, type ScriptHost } from '../prompts/scriptRunner';

/** The id of the virtual module that an editor.ts imports to get the app values. */
export const NODE_MODULE_ID = '@vscode-aitoolbelt/node';
export interface AppEditor {
  /** Called for each message of the view. `postMessage` resolves with the WebView result. */
  onMessageReceive(data: unknown, postMessage: (data: unknown) => Promise<boolean>): Promise<void>;
  /** Called when the panel closes. Does nothing when the editor has no onClose. */
  onClose(): Promise<void>;
}

export interface AppEditorNodeModule {
  __FILENAME__: string;
  __DIRNAME__: string;
  APP: unknown;
  storageUri: unknown;
}

// ENOENT is the Node.js code; 'FileNotFound' is the code of vscode.FileSystemError.
function isMissing(cause: unknown): boolean {
  const code = (cause as { code?: unknown } | null | undefined)?.code;
  return code === 'ENOENT' || code === 'FileNotFound';
}

/**
 * Loads editor.ts. Returns undefined when the file does not exist (the app has no editor). Other read errors throw.
 * Throws a ScriptError when the file is broken or has no exported onMessageReceive.
 */
export async function loadAppEditor(
  file: string,
  host: ScriptHost,
  nodeModule: AppEditorNodeModule,
): Promise<AppEditor | undefined> {
  let exported: Record<string, unknown>;
  try {
    exported = await loadScriptModule(file, {
      ...host,
      virtualModules: { ...host.virtualModules, [NODE_MODULE_ID]: nodeModule },
    });
  } catch (error) {
    if (
      error instanceof ScriptError &&
      error.messageId === 'cannotReadScript' &&
      isMissing(error.cause)
    ) {
      return undefined;
    }
    throw error;
  }
  const { onMessageReceive, onClose } = exported;
  if (typeof onMessageReceive !== 'function') {
    throw new ScriptError('editor.ts must export a function onMessageReceive(e).', {
      file,
    });
  }
  if (onClose !== undefined && typeof onClose !== 'function') {
    throw new ScriptError('The export onClose of editor.ts must be a function.', { file });
  }
  return {
    // Internal wrapper is (data, postMessage); the app-facing export gets one object e = { data, postMessage }.
    onMessageReceive: async (data, postMessage) => {
      // The app gets ONE object: const { data, postMessage } = e.
      await Reflect.apply(onMessageReceive, exported, [{ data, postMessage }]);
    },
    onClose: async () => {
      if (typeof onClose === 'function') {
        await Reflect.apply(onClose, exported, []);
      }
    },
  };
}
