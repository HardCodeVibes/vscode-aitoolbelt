// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The API that VS Code gives to a WebView. It can only be acquired once. */
export interface VsCodeApi<TMessage, TState> {
  postMessage(message: TMessage): void;
  getState(): TState | undefined;
  setState(state: TState): void;
}

declare function acquireVsCodeApi<TMessage, TState>(): VsCodeApi<TMessage, TState>;

let api: unknown;

export function getVsCodeApi<TMessage, TState>(): VsCodeApi<TMessage, TState> {
  api ??= acquireVsCodeApi<TMessage, TState>();
  return api as VsCodeApi<TMessage, TState>;
}
