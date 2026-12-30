// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { ReactNode } from 'react';

/** Why there is nothing to see, or nothing new, and what the user can do. */
export function Problem(props: {
  text: string;
  action?: { name: string; run: () => void };
  /** Something is shown above it. */
  isBar?: boolean;
}) {
  const { text, action, isBar = false } = props;
  return (
    <div className={isBar ? 'notice is-bar' : 'notice'} role="alert">
      <p>{text}</p>
      {action && (
        <button className="notice-button" onClick={action.run}>
          {action.name}
        </button>
      )}
    </div>
  );
}

export function Pending({ children }: { children: ReactNode }) {
  return (
    <div className="notice" role="status">
      <p>{children}</p>
    </div>
  );
}
