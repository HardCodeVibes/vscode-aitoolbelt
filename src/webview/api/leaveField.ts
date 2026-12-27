// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** A field sends its value when it loses the focus. The user stays in it. */
export function leaveField(): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest('.fields')) {
    active.blur();
    active.focus();
  }
}
