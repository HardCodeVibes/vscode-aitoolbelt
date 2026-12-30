// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { RemoteString } from '../../remote/protocol';
import { t as translate } from '../strings';

/** Only texts that the host sends to this page. Others would stay English. */
export const t: (text: RemoteString, ...args: (string | number)[]) => string = translate;
