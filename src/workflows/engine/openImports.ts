// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the functions outside of the WebAssembly file that MicroPython may call while a script runs.

/** An import that is not named here is closed, so a new version of MicroPython opens no hole. */
const OPEN_IMPORTS = new Set([
  '_emscripten_throw_longjmp',
  'emscripten_resize_heap',
  'fd_close',
  'fd_read',
  'fd_seek',
  'fd_sync',
  'fd_write',
  'mp_js_random_u32',
  'mp_js_ticks_ms',
  'mp_js_time_ms',
]);

export function isOpen(name: string): boolean {
  return (
    OPEN_IMPORTS.has(name) ||
    name.startsWith('invoke_') ||
    (name.startsWith('__syscall_') && !name.startsWith('__syscall_poll'))
  );
}
