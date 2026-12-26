// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createContext, use } from 'react';

import type { CardFields, Place, problemsOf } from '../../boards/cardDraft';
import type { BoardState, Dialog, DialogActions } from './dialogState';

/** What all parts of the dialog need. */
export interface DialogView {
  state: BoardState;
  dialog: Dialog;
  actions: DialogActions;
  /** What the board has now. */
  place: Place;
  /** With the changes of the user. */
  values: CardFields;
  problems: ReturnType<typeof problemsOf>;
  /** Why nothing can be changed now. */
  readOnly: string | undefined;
  images: ReadonlyMap<string, string>;
  onLink: (href: string) => void;
  onImage: (src: string) => void;
}

export const DialogContext = createContext<DialogView | undefined>(undefined);

export function useDialog(): DialogView {
  const view = use(DialogContext);
  if (!view) {
    throw new Error('This part is only for the dialog.');
  }
  return view;
}
