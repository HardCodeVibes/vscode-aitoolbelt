// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The message hub of an AI app WebView. It is the only place that talks to VS Code.
import { isToAppMessage, type FromAppMessage, type ToAppMessage } from '../../apps/protocol';
import { getVsCodeApi } from '../vscodeApi';

type Handler = (data: unknown) => void;
type ErrorListener = (text: string) => void;
/** Messages of the hot reload. They go to the runtime only, never to the app. */
export type ControlMessage = Extract<ToAppMessage, { type: 'reload' | 'changed' | 'paused' }>;
type ControlListener = (message: ControlMessage) => void;

export interface UseVSCode {
  postMessage(data: unknown): void;
  registerOnMessageReceive(fn: Handler): void;
  unregisterOnMessageReceive(fn: Handler): void;
  getState(): unknown;
  setState(state: unknown): void;
}

// A Set: a handler that is registered twice is called once.
const handlers = new Set<Handler>();
const errorListeners = new Set<ErrorListener>();
const controlListeners = new Set<ControlListener>();
let listening = false;

function onWindowMessage(event: MessageEvent): void {
  const message: unknown = event.data;
  if (!isToAppMessage(message)) {
    return;
  }
  if (message.type === 'error') {
    for (const listener of [...errorListeners]) {
      listener(message.text);
    }
    return;
  }
  if (message.type !== 'app') {
    for (const listener of [...controlListeners]) {
      listener(message);
    }
    return;
  }
  for (const handler of [...handlers]) {
    try {
      handler(message.data);
    } catch (error) {
      // One broken handler must not stop the others.
      // eslint-disable-next-line no-console -- the WebView dev tools are the only place for this
      console.error('An onMessageReceive handler of the app threw an error.', error);
    }
  }
}

function ensureListening(): void {
  if (!listening) {
    listening = true;
    window.addEventListener('message', onWindowMessage);
  }
}

const api: UseVSCode = {
  postMessage(data) {
    getVsCodeApi<unknown, unknown>().postMessage({ type: 'app', data });
  },
  registerOnMessageReceive(fn) {
    ensureListening();
    handlers.add(fn);
  },
  unregisterOnMessageReceive(fn) {
    handlers.delete(fn);
  },
  getState() {
    return getVsCodeApi<unknown, unknown>().getState();
  },
  setState(state) {
    getVsCodeApi<unknown, unknown>().setState(state);
  },
};

/** The API that apps use to talk to their editor.ts. The object is always the same. */
export function useVSCode(): UseVSCode {
  ensureListening();
  return api;
}

/** For the runtime only: removes every handler of the app (before a new bundle loads). */
export function clearAppHandlers(): void {
  handlers.clear();
}

/** For the runtime only: error messages of the extension go here, not to the app. */
export function onRuntimeError(listener: ErrorListener): () => void {
  ensureListening();
  errorListeners.add(listener);
  return () => {
    errorListeners.delete(listener);
  };
}

/** For the runtime only: hot reload messages of the extension go here, not to the app. */
export function onRuntimeControl(listener: ControlListener): () => void {
  ensureListening();
  controlListeners.add(listener);
  return () => {
    controlListeners.delete(listener);
  };
}

/** For the runtime only: the buttons of the hot reload banners. */
export function postRuntime(
  message: Extract<FromAppMessage, { type: 'reviewAndReload' | 'resumeReload' }>,
): void {
  getVsCodeApi<unknown, unknown>().postMessage(message);
}

/** For the runtime only: tells the extension that the app is mounted. */
export function postReady(): void {
  getVsCodeApi<unknown, unknown>().postMessage({ type: 'ready' });
}
