// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Problems of modules without vscode. `errorText.ts` has their texts for the user. Pure. */

export type RemoteProblemCode =
  /** Values: the first and the last port that was tried. */
  | 'ports-taken'
  /** Values: the first and the last port that is allowed. */
  | 'wrong-port'
  | 'wrong-address'
  /** Another window changes the list of devices. */
  | 'devices-locked';

/** The message has only the code: it is for developers. */
export class RemoteProblem extends Error {
  readonly values: readonly number[];

  constructor(
    readonly code: RemoteProblemCode,
    ...values: number[]
  ) {
    super([code, ...values].join(' '));
    this.name = 'RemoteProblem';
    this.values = values;
  }
}
