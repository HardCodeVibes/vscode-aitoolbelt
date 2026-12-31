// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The screen of a terminal as numbered lines with styles. It has no `vscode` import.
 * It only reads: answers of the emulator to a program go nowhere.
 */

import { randomBytes } from 'node:crypto';

import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal, type IBuffer, type IBufferCell, type IMarker } from '@xterm/headless';

import type { ScreenPart, ScreenUpdate } from '../remote/types';
import { MAX_SCROLLBACK } from './timing';

interface Line {
  parts: ScreenPart[];
  /** The parts as text, to compare them. */
  key: string;
  /** Number of the version that changed this line. */
  changedAt: number;
}

/** What `update` saw the last time. */
interface Look {
  type: IBuffer['type'];
  /** Number of the first line. */
  first: number;
  lines: Line[];
  /** So many lines at the start are above the visible part. No program can change them. */
  settled: number;
  /** At the last settled line: it moves when old lines go away, but no code erases it. */
  marker?: { place: IMarker; line: number };
}

function colorOf(isRgb: boolean, isPalette: boolean, value: number): number | string | undefined {
  if (isRgb) {
    return `#${value.toString(16).padStart(6, '0')}`;
  }
  return isPalette ? value : undefined;
}

function partOf(cell: IBufferCell): ScreenPart {
  const fg = colorOf(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor());
  const bg = colorOf(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor());
  const style =
    (cell.isBold() ? 'b' : '') +
    (cell.isDim() ? 'd' : '') +
    (cell.isItalic() ? 'i' : '') +
    (cell.isUnderline() ? 'u' : '') +
    (cell.isInverse() ? 'v' : '');
  // Hidden text is often a password. An empty cell has no characters.
  const chars = cell.isInvisible() ? '' : cell.getChars();
  return {
    text: chars === '' ? ' '.repeat(cell.getWidth()) : chars,
    ...(fg === undefined ? {} : { fg }),
    ...(bg === undefined ? {} : { bg }),
    ...(style === '' ? {} : { style }),
  };
}

/** Removes the spaces at the end that nobody can see. */
function cutEnd(parts: ScreenPart[]): void {
  for (let last = parts.at(-1); last !== undefined; last = parts.at(-1)) {
    if (last.bg !== undefined || last.style?.includes('v') === true) {
      return;
    }
    let end = last.text.length;
    while (last.text[end - 1] === ' ') {
      end--;
    }
    if (end > 0) {
      last.text = last.text.slice(0, end);
      return;
    }
    parts.pop();
  }
}

/** `cell` is used again for every cell, because a screen has very many. */
function readParts(buffer: IBuffer, y: number, cell: IBufferCell): ScreenPart[] {
  const parts: ScreenPart[] = [];
  const line = buffer.getLine(y);
  for (let x = 0; x < (line?.length ?? 0); x++) {
    // The second half of a wide character has no width.
    if (line?.getCell(x, cell) === undefined || cell.getWidth() === 0) {
      continue;
    }
    const part = partOf(cell);
    const last = parts.at(-1);
    if (last?.fg === part.fg && last?.bg === part.bg && last?.style === part.style && last) {
      last.text += part.text;
    } else {
      parts.push(part);
    }
  }
  cutEnd(parts);
  return parts;
}

export class TerminalScreen {
  private readonly id = randomBytes(8).toString('hex');
  private terminal: Terminal;
  private look: Look | undefined;
  private number = 0;
  /** Older versions get the whole screen. */
  private wholeSince = 0;
  private hasMoved = false;
  /** The cursor went to the first cell. When an erase follows, it was only a clear of the screen. */
  private isAtTop = false;
  /** Ends the promises of data that still waits. */
  private readonly waiting = new Set<() => void>();
  private isDisposed = false;

  constructor(
    cols: number,
    rows: number,
    /** Lines above the visible part. Tests take fewer. */
    private readonly scrollback = MAX_SCROLLBACK,
  ) {
    this.terminal = this.open(cols, rows);
  }

  /** A chunk can end in the middle of a character or a code. */
  write(data: string | Uint8Array): Promise<void> {
    if (this.isDisposed) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = () => {
        this.waiting.delete(done);
        resolve();
      };
      this.waiting.add(done);
      this.terminal.write(data, done);
    });
  }

  resize(cols: number, rows: number): void {
    if (this.isDisposed || (cols === this.terminal.cols && rows === this.terminal.rows)) {
      return;
    }
    this.terminal.resize(cols, rows);
    // Long lines break at other places now.
    this.forgetLook();
  }

  /** All lines, or only the changes when `since` is a version that this screen still knows. */
  update(since?: string): ScreenUpdate {
    const look = this.isDisposed && this.look ? this.look : this.takeLook();
    const known = this.knownNumber(since);
    const lines: ScreenUpdate['lines'] = [];
    for (const [index, line] of look.lines.entries()) {
      if (known === undefined || line.changedAt > known) {
        lines.push({ index: look.first + index, parts: line.parts });
      }
    }
    return {
      version: `${this.id}-${String(this.number)}`,
      cols: this.terminal.cols,
      first: look.first,
      end: look.first + look.lines.length,
      lines,
      isWhole: known === undefined,
    };
  }

  /** The program wants other codes for the arrow keys. */
  get usesCursorKeys(): boolean {
    return this.terminal.modes.applicationCursorKeysMode;
  }

  /** The program wants marks around pasted text. */
  get usesPaste(): boolean {
    return this.terminal.modes.bracketedPasteMode;
  }

  /** The program draws over older lines, or uses the whole screen. */
  get movesCursor(): boolean {
    return this.hasMoved || this.isAtTop;
  }

  /** Another program draws from now on. The lines stay. */
  forgetMoves(): void {
    this.hasMoved = false;
    this.isAtTop = false;
  }

  /** An empty screen of the same size. Data that still waits is lost. */
  reset(): void {
    if (this.isDisposed) {
      return;
    }
    // The reset of the emulator keeps waiting data and half codes, so a new one is safer.
    const { cols, rows } = this.terminal;
    this.terminal.dispose();
    this.terminal = this.open(cols, rows);
    this.hasMoved = false;
    this.isAtTop = false;
    this.endWaiting();
    this.forgetLook();
  }

  /** The last picture stays readable. */
  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    // After its end, the emulator still writes the text of waiting data, but without its codes.
    this.look = this.takeLook();
    this.isDisposed = true;
    this.terminal.dispose();
    this.endWaiting();
  }

  /** Nobody must wait for an emulator that is gone. */
  private endWaiting(): void {
    for (const done of [...this.waiting]) {
      done();
    }
  }

  private open(cols: number, rows: number): Terminal {
    const terminal = new Terminal({
      cols,
      rows,
      scrollback: this.scrollback,
      // For `buffer`, `parser` and `registerMarker`.
      allowProposedApi: true,
      // Output must never be in a log.
      logLevel: 'off',
    });
    // The same widths as the terminals of VS Code. Programs draw for them.
    terminal.loadAddon(new Unicode11Addon());
    terminal.unicode.activeVersion = '11';
    this.watchMoves(terminal);
    // The program asks for a full reset: the emulator makes new, empty buffers.
    terminal.parser.registerEscHandler({ final: 'c' }, () => {
      if (terminal === this.terminal) {
        this.forgetLook();
      }
      return false;
    });
    return terminal;
  }

  /** The handlers run before the emulator does the work of a code. */
  private watchMoves(terminal: Terminal): void {
    // An emulator before a reset can still work on old data.
    const moved = () => {
      this.hasMoved ||= terminal === this.terminal;
      return false;
    };
    terminal.parser.registerCsiHandler({ final: 'A' }, moved);
    terminal.parser.registerCsiHandler({ final: 'F' }, moved);
    terminal.parser.registerEscHandler({ final: 'M' }, moved);
    terminal.buffer.onBufferChange((buffer) => {
      if (buffer.type === 'alternate') {
        moved();
      }
    });

    // `clear` goes to the first cell and erases, or does it the other way round. That draws over
    // nothing. `top` also starts there, but writes its lines.
    let clearedAt = '';
    const place = () => {
      const { baseY, cursorX, cursorY } = terminal.buffer.active;
      return `${String(cursorX)};${String(baseY + cursorY)}`;
    };
    const goTo = (params: (number | number[])[]) => {
      const isTop = params.every((param) => param === 0 || param === 1);
      if (!isTop || this.isAtTop) {
        moved();
      } else if (terminal === this.terminal) {
        this.isAtTop = place() !== clearedAt;
      }
      clearedAt = '';
      return false;
    };
    terminal.parser.registerCsiHandler({ final: 'H' }, goTo);
    terminal.parser.registerCsiHandler({ final: 'f' }, goTo);
    terminal.parser.registerCsiHandler({ final: 'd' }, moved);
    terminal.parser.registerCsiHandler({ final: 'J' }, ([kind]) => {
      const { cursorX, cursorY } = terminal.buffer.active;
      if (terminal === this.terminal && (kind === 0 || kind === 2)) {
        if (cursorX === 0 && cursorY === 0) {
          this.isAtTop = false;
        }
        clearedAt = kind === 2 ? place() : '';
      } else if (kind === 3 && clearedAt === place()) {
        // `tsc --watch` erases the lines above before it goes to the first cell: `baseY` gets 0.
        clearedAt = `${String(cursorX)};${String(cursorY)}`;
      }
      return false;
    });
  }

  private forgetLook(): void {
    this.look?.marker?.place.dispose();
    this.look = undefined;
  }

  private knownNumber(since: string | undefined): number | undefined {
    const match = /^([0-9a-f]+)-(\d{1,15})$/.exec(since ?? '');
    const number = Number(match?.[2]);
    const isKnown = match?.[1] === this.id && number >= this.wholeSince && number <= this.number;
    return isKnown ? number : undefined;
  }

  /** How many old lines went away since the last look. `undefined`: the place is lost. */
  private goneLines(old: Look, buffer: IBuffer): number | undefined {
    if (old.type !== buffer.type) {
      return undefined;
    }
    if (old.marker) {
      const { place, line } = old.marker;
      return place.isDisposed ? undefined : line - place.line;
    }
    // Without a line above the visible part, nothing can go away before the buffer is full.
    return buffer.length < this.scrollback + this.terminal.rows ? 0 : undefined;
  }

  /** Compares each line with the last look. Only a change makes a new version. */
  private takeLook(): Look {
    const buffer = this.terminal.buffer.active;
    const gone = this.look && this.goneLines(this.look, buffer);
    const old = gone === undefined ? undefined : this.look;
    const next = this.number + 1;

    const lines: Line[] = [];
    let end = buffer.baseY + buffer.cursorY + 1;
    const cell = buffer.getNullCell();
    for (let y = 0; y < buffer.length; y++) {
      const oldIndex = y + (gone ?? 0);
      const oldLine = old?.lines[oldIndex];
      if (old && oldLine && oldIndex < old.settled) {
        lines.push(oldLine);
      } else {
        const parts = readParts(buffer, y, cell);
        const key = JSON.stringify(parts);
        lines.push(oldLine?.key === key ? oldLine : { parts, key, changedAt: next });
      }
      if (lines[y]?.parts.length !== 0) {
        end = Math.max(end, y + 1);
      }
    }
    lines.length = Math.min(end, lines.length);

    const isChanged =
      gone !== 0 ||
      lines.length !== old?.lines.length ||
      lines.some((line) => line.changedAt === next);
    if (isChanged) {
      this.number = next;
    }
    if (!old) {
      this.wholeSince = this.number;
    }

    this.look?.marker?.place.dispose();
    this.look = {
      type: buffer.type,
      first: (old?.first ?? 0) + (gone ?? 0),
      lines,
      settled: buffer.baseY,
    };
    const place = buffer.baseY > 0 ? this.terminal.registerMarker(-1 - buffer.cursorY) : undefined;
    if (place) {
      this.look.marker = { place, line: place.line };
    }
    return this.look;
  }
}
