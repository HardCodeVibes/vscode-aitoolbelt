// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The results of a save that matter for boards. Pure: no vscode import. */

import type { ProblemCode } from './types';

export { type SaveOutcome, type SaveState, saveOutcome } from '../utils/saveOutcome';

/** After these, the file may have the change or the document is not clean. */
export const UNCERTAIN: readonly ProblemCode[] = ['mixed', 'unclear', 'stillUnsaved'];
