// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Reads the timing file of `script` (`--logging-format advanced`):
 *
 *     H 0.000000 COLUMNS 120              values from the start (and from the end)
 *     O 0.200367 8                        8 bytes of output
 *     S 0.900000 SIGWINCH ROWS=50 COLS=90 a new size
 *
 * All places count the bytes of the program, so without the first line of `out`.
 */

/** No real terminal is bigger. It also protects the memory of the emulator. */
export const MAX_CELLS = 1000;

/** The phone gets at most so many lines above the visible part. */
export const MAX_SCROLLBACK = 5000;

export interface TerminalSize {
  cols: number;
  rows: number;
}

/** A terminal without a size has 0 or -1 here. */
export function isSize(cols: unknown, rows: unknown): boolean {
  return [cols, rows].every(
    (value) => Number.isInteger(value) && Number(value) > 0 && Number(value) <= MAX_CELLS,
  );
}

export class Timing {
  /** So many bytes the program has written. */
  total = 0;
  /** The start of a line whose end is not there yet. */
  private rest = '';
  private readonly values = new Map<string, string>();
  private readonly sizes: (TerminalSize & { at: number })[] = [];

  /** Takes the next part of the file. Read it as `latin1`: then one character is one byte. */
  add(text: string): void {
    const lines = (this.rest + text).split('\n');
    this.rest = lines.pop() ?? '';
    for (const line of lines) {
      this.addLine(line);
    }
  }

  /** The size when the program wrote the byte at `offset`. */
  sizeAt(offset: number): TerminalSize | undefined {
    const size = this.sizes.findLast(({ at }) => at <= offset);
    return size && { cols: size.cols, rows: size.rows };
  }

  /** The place of the next new size, or `Infinity`. */
  nextSizeAfter(offset: number): number {
    return this.sizes.find(({ at }) => at > offset)?.at ?? Infinity;
  }

  /**
   * Length of the line "Script started on ..." in `out`, in bytes. After a cut, nobody can
   * read this line any more, but it has the same values as the timing file.
   */
  firstLineLength(): number {
    const value = (name: string) => this.values.get(name) ?? '';
    const terminal = ['TERM', 'TTY', 'COLUMNS', 'LINES']
      .filter((name) => value(name) !== '(null)')
      .map((name) => ` ${name}="${value(name)}"`)
      .join('');
    return `Script started on ${value('START_TIME')} [COMMAND="${value('COMMAND')}"${terminal}]\n`
      .length;
  }

  private addLine(line: string): void {
    const [, kind, text = ''] = /^([HOS]) \S+ (.*)$/.exec(line) ?? [];
    if (kind === 'O') {
      this.total += Number(text);
    } else if (kind === 'H') {
      const [, name = '', value = ''] = /^(\S+) ?(.*)$/.exec(text) ?? [];
      this.values.set(name, value);
      if (name === 'LINES') {
        this.addSize(this.values.get('COLUMNS'), value);
      }
    } else if (kind === 'S') {
      const [, rows, cols] = /^SIGWINCH ROWS=(\d+) COLS=(\d+)/.exec(text) ?? [];
      this.addSize(cols, rows);
    }
  }

  private addSize(cols: string | undefined, rows: string | undefined): void {
    const size = { at: this.total, cols: Number(cols), rows: Number(rows) };
    if (isSize(size.cols, size.rows)) {
      this.sizes.push(size);
    }
  }
}
