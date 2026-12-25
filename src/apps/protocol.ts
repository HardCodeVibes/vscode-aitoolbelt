// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the messages between the extension and the WebView of an AI app.

export type ToAppMessage =
  | { type: 'app'; data: unknown }
  | { type: 'error'; text: string }
  /** Hot reload: unmount, load the new bundle (WebView URIs) with the nonce, mount again. */
  | { type: 'reload'; js: string; css?: string }
  /** An app that an agent can write changed on disk: show "Review and Reload". */
  | { type: 'changed' }
  /** Too many reloads in a short time: hot reload is paused, show "Resume". */
  | { type: 'paused' };

export type FromAppMessage =
  | { type: 'app'; data: unknown }
  | { type: 'ready' }
  | { type: 'reviewAndReload' }
  | { type: 'resumeReload' };

/** All texts of the app runtime (translated by the extension, see panelHtml.ts). */
export const APP_RUNTIME_STRINGS = [
  'The app was changed on disk.',
  'Review and Reload',
  'Hot reload is paused: the app changed too often.',
  'Resume',
  'view.tsx must export a React component: use "export default function App() {...}".',
  'view.tsx exports several functions ({0}) and no default. Use "export default" for the main component.',
] as const;

export type AppRuntimeString = (typeof APP_RUNTIME_STRINGS)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Checks a message that the extension got from the WebView of an app. */
export function isFromAppMessage(value: unknown): value is FromAppMessage {
  return (
    isRecord(value) &&
    (value.type === 'app' ||
      value.type === 'ready' ||
      value.type === 'reviewAndReload' ||
      value.type === 'resumeReload')
  );
}

/** Checks a message that the WebView of an app got from the extension. */
export function isToAppMessage(value: unknown): value is ToAppMessage {
  if (!isRecord(value)) {
    return false;
  }
  switch (value.type) {
    case 'app':
    case 'changed':
    case 'paused':
      return true;
    case 'error':
      return typeof value.text === 'string';
    case 'reload':
      return (
        typeof value.js === 'string' && (value.css === undefined || typeof value.css === 'string')
      );
    default:
      return false;
  }
}
