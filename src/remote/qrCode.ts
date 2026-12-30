// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The picture of a QR code. Pure. */

import { encode } from 'uqr';

import { QR_SIZE } from './protocol';

/** Many scanners need this white border. */
const BORDER = 4;

/** The dark parts as the path of an SVG with the size QR_SIZE. */
export function qrPath(text: string): string {
  const { size, data } = encode(text, { ecc: 'M', border: BORDER });
  const at = (index: number): string => String(+((index * QR_SIZE) / size).toFixed(3));
  const parts: string[] = [];
  data.forEach((row, y) => {
    for (let x = 0; x < size; x++) {
      if (row[x] === true) {
        const start = x;
        while (row[x + 1] === true) {
          x++;
        }
        parts.push(`M${at(start)} ${at(y)}H${at(x + 1)}V${at(y + 1)}H${at(start)}z`);
      }
    }
  });
  return parts.join('');
}
