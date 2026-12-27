// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useRef, useState } from 'react';

/** Time to wait after the last key before the value goes to the extension. */
const INPUT_DEBOUNCE_MS = 300;

/** The text of a field that the extension can change too. The typing of the user wins. */
export function useTypedValue(
  value: string,
  onValue: (value: string) => void,
): { text: string; change: (text: string) => void; onFocus: () => void; onBlur: () => void } {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Take the incoming value only when the field is not in use or when it matches what the user typed.
  useEffect(() => {
    if (!focused.current || value === text) {
      setText(value);
    }
    // "text" is left out on purpose: only a new value from the extension may change the text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  return {
    text,
    change: (next) => {
      setText(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = undefined;
        onValue(next);
      }, INPUT_DEBOUNCE_MS);
    },
    onFocus: () => {
      focused.current = true;
    },
    onBlur: () => {
      focused.current = false;
      if (timer.current !== undefined) {
        clearTimeout(timer.current);
        timer.current = undefined;
        onValue(text);
      }
    },
  };
}
