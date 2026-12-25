// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { moveFormula } from '../src/tables/read/sharedFormula';

describe('moveFormula', () => {
  it.each([
    ['A1*2', 'B3*2'],
    ['$A$1+$A1+A$1', '$A$1+$A3+B$1'],
    ['SUM(A1:B2)', 'SUM(B3:C4)'],
    ['SUM(A:A,$B:C)', 'SUM(B:B,$B:D)'],
    ['SUM(1:1,$2:3)', 'SUM(3:3,$2:5)'],
    ["Sheet1!A1+'A1 B2'!A1", "Sheet1!B3+'A1 B2'!B3"],
    ['"A1"&A1', '"A1"&B3'],
    ['LOG10(A1)', 'LOG10(B3)'],
    ['Größe1+TAXES2026+XYZ1+A1_x', 'Größe1+TAXES2026+XYZ1+A1_x'],
    ['Table1[A1]', 'Table1[A1]'],
    ['XFD1', '#REF!'],
    ['Z1', 'AA3'],
  ])('moves %s to %s', (formula, moved) => {
    expect(moveFormula(formula, 2, 1)).toBe(moved);
  });

  it('gives #REF! above the first row', () => {
    expect(moveFormula('A2', -2, 0)).toBe('#REF!');
  });
});
