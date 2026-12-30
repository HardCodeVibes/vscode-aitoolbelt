// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect } from 'react';

import { takeCode } from './client';

/** A QR code can be opened in a tab that has this page already. Then the page does not load again. */
export function useNewCode(onCode: (code: string) => void): void {
  useEffect(() => {
    const onHash = (): void => {
      const code = takeCode();
      if (code !== undefined) {
        onCode(code);
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
    };
  }, [onCode]);
}
