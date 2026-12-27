// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { t } from '../strings';

/** An English detail of a broken file, below a translated line. */
export function Detail({ message, line }: { message: string; line?: number }) {
  return (
    <p className="detail">{line === undefined ? message : t('Line {0}: {1}', line, message)}</p>
  );
}
