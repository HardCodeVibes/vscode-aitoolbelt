// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ScreenPart, ScreenUpdate } from '../src/remote/types';
import { TerminalScreen } from '../src/terminals/screen';

const screens: TerminalScreen[] = [];

function newScreen(cols = 80, rows = 24, scrollback?: number): TerminalScreen {
  const screen = new TerminalScreen(cols, rows, scrollback);
  screens.push(screen);
  return screen;
}

function partsOf(update: ScreenUpdate): ScreenPart[][] {
  return update.lines.map((line) => line.parts);
}

function textOf(update: ScreenUpdate): string[] {
  return partsOf(update).map((parts) => parts.map((part) => part.text).join(''));
}

function numberedLines(from: number, to: number): string {
  let text = '';
  for (let i = from; i < to; i++) {
    text += `line ${String(i)}\r\n`;
  }
  return text;
}

afterEach(() => {
  for (const screen of screens.splice(0)) {
    screen.dispose();
  }
  vi.restoreAllMocks();
});

describe('TerminalScreen', () => {
  it('gives text with colors and styles', async () => {
    const screen = newScreen();
    await screen.write('\x1b[1;31mred\x1b[0m ok\r\n');
    await screen.write('\x1b[38;2;1;2;3mrgb\x1b[0m\x1b[48;5;200mback\x1b[0m\x1b[94mbright\r\n');
    await screen.write('\x1b[0;1;2;3;4;7mall');

    expect(partsOf(screen.update())).toEqual([
      [{ text: 'red', fg: 1, style: 'b' }, { text: ' ok' }],
      [
        { text: 'rgb', fg: '#010203' },
        { text: 'back', bg: 200 },
        { text: 'bright', fg: 12 },
      ],
      [{ text: 'all', style: 'bdiuv' }],
    ]);
  });

  it('keeps wide characters and emojis once', async () => {
    const screen = newScreen();
    await screen.write('日本 👍 ü');

    expect(textOf(screen.update())).toEqual(['日本 👍 ü']);
  });

  it('gives wide emojis two cells, also after a reset', async () => {
    const screen = newScreen();
    for (let round = 0; round < 2; round++) {
      await screen.write('│👍│\x1b[4GX');
      expect(textOf(screen.update())).toEqual(['│👍X']);
      screen.reset();
    }

    // A frame, then a program that draws only the cells that changed.
    await screen.write('╭──────╮\r\n│👍 ok │\r\n│🚀 go │\r\n╰──────╯');
    await screen.write('\x1b[2;5Hno\x1b[3;2H✅\x1b[3;8H┃');
    expect(textOf(screen.update())).toEqual(['╭──────╮', '│👍 no │', '│✅ go ┃', '╰──────╯']);
  });

  it('joins characters that are cut between two chunks', async () => {
    const screen = newScreen();
    for (const byte of Buffer.from('日本 👍 ü')) {
      await screen.write(Uint8Array.of(byte));
    }

    expect(textOf(screen.update())).toEqual(['日本 👍 ü']);
  });

  it('does not show hidden text', async () => {
    const screen = newScreen();
    await screen.write('a\x1b[8msecret\x1b[0mb');

    expect(textOf(screen.update())).toEqual(['a      b']);
  });

  it('gives only changed lines', async () => {
    const screen = newScreen();
    await screen.write('a\r\nb');
    const first = screen.update();
    expect(first).toMatchObject({ cols: 80, first: 0, end: 2, isWhole: true });

    expect(screen.update(first.version)).toEqual({ ...first, lines: [], isWhole: false });

    await screen.write('c');
    const second = screen.update(first.version);
    expect(second).toMatchObject({ first: 0, end: 2, isWhole: false });
    expect(second.version).not.toBe(first.version);
    expect(second.lines).toEqual([{ index: 1, parts: [{ text: 'bc' }] }]);
  });

  it('gives each device the changes since its own version', async () => {
    const screen = newScreen();
    await screen.write('a\r\nb\r\nc');
    const old = screen.update();
    await screen.write('\x1b[1;1HA');
    const middle = screen.update(old.version);
    await screen.write('\x1b[3;1HC');

    expect(screen.update(middle.version).lines.map((line) => line.index)).toEqual([2]);
    expect(screen.update(old.version).lines.map((line) => line.index)).toEqual([0, 2]);
  });

  it('keeps the numbers when old lines go', async () => {
    const screen = newScreen();
    await screen.write(numberedLines(0, 4900));
    const early = screen.update();
    await screen.write(numberedLines(4900, 5500));
    const before = screen.update(early.version);
    expect(before.isWhole).toBe(false);
    expect(before.first).toBeGreaterThan(0);
    expect(before.end - before.first).toBeLessThanOrEqual(5024);
    expect(before.lines.find((line) => line.index === 5200)?.parts).toEqual([
      { text: 'line 5200' },
    ]);

    await screen.write('one more\r\n');
    const after = screen.update(before.version);
    expect(after).toMatchObject({
      isWhole: false,
      first: before.first + 1,
      end: before.end + 1,
    });
    expect(after.lines.length).toBeLessThanOrEqual(3);
  });

  it('keeps 5,000 lines above the visible part', async () => {
    const screen = newScreen();
    await screen.write(numberedLines(0, 6000));
    const update = screen.update();
    // The last of the 24 rows has only the cursor.
    expect(update.end - update.first).toBe(5024);
    expect(textOf(update)[0]).toBe(`line ${String(6000 - 5023)}`);
  });

  it('stays small when a program draws its last lines again', async () => {
    const screen = newScreen();
    await screen.write(numberedLines(0, 5500) + 'status 1\r\n> ');
    const before = screen.update();
    await screen.write('\x1b[2K\x1b[1A\x1b[2K\x1b[Gnew text\r\nstatus 2\r\n> ');
    const after = screen.update(before.version);

    expect(after.isWhole).toBe(false);
    expect(after.lines.length).toBeLessThanOrEqual(3);
  });

  it('gives all for an unknown version', async () => {
    const screen = newScreen();
    await screen.write('a\r\nb');
    const { version } = screen.update();
    const id = version.slice(0, version.lastIndexOf('-') + 1);
    for (const unknown of ['x', '', id, `${id}99`, `${id}-1`, `y${version}`]) {
      expect(screen.update(unknown)).toMatchObject({ isWhole: true, first: 0, end: 2 });
    }

    await screen.write('\x1b[?1049h\x1b[Hother');
    const other = screen.update(version);
    expect(other.isWhole).toBe(true);
    expect(textOf(other)).toEqual(['other']);

    await screen.write('\x1b[?1049l');
    const back = screen.update(other.version);
    expect(back.isWhole).toBe(true);
    expect(textOf(back)).toEqual(['a', 'b']);

    screen.reset();
    expect(screen.update(back.version)).toMatchObject({ isWhole: true, first: 0, end: 1 });
  });

  it('gives all after a new size, a lost place and a reset by the program', async () => {
    const screen = newScreen(20, 5);
    await screen.write(numberedLines(0, 50));
    let { version } = screen.update();

    screen.resize(20, 5);
    expect(screen.update(version).isWhole).toBe(false);
    screen.resize(10, 6);
    const resized = screen.update(version);
    expect(resized).toMatchObject({ isWhole: true, cols: 10 });

    await screen.write(numberedLines(0, 8000));
    const lost = screen.update(resized.version);
    expect(lost.isWhole).toBe(true);
    version = lost.version;

    await screen.write('\x1bcnew');
    const again = screen.update(version);
    expect(again).toMatchObject({ isWhole: true, first: 0, end: 1 });
    expect(textOf(again)).toEqual(['new']);
  });

  it('knows the modes', async () => {
    const screen = newScreen();
    const modes = () => [screen.usesCursorKeys, screen.usesPaste, screen.movesCursor];
    expect(modes()).toEqual([false, false, false]);

    await screen.write('\x1b[?1h');
    expect(modes()).toEqual([true, false, false]);
    await screen.write('\x1b[?2004h');
    expect(modes()).toEqual([true, true, false]);
    await screen.write('a\r\nb\r\nc\x1b[2AX');
    expect(modes()).toEqual([true, true, true]);
    // The code still does its work.
    expect(textOf(screen.update())[0]).toBe('aX');

    await screen.write('\x1b[?1l\x1b[?2004l');
    expect(modes()).toEqual([false, false, true]);
    screen.reset();
    expect(modes()).toEqual([false, false, false]);

    await screen.write('\x1b[?1049h');
    expect(screen.movesCursor).toBe(true);
  });

  it.each([
    ['top draws again', 'a\r\n\x1b[Hb\x1b[K\r\n\x1b[J', true],
    ['top clears first', '\x1b[H\x1b[2Ja\r\nb\x1b[Hc', true],
    ['top draws, then clear', 'a\r\n\x1b[Hb\r\n\x1b[H\x1b[2J', true],
    ['a row and a column', 'a\x1b[3;4Hb', true],
    ['the other form of it', 'a\x1b[3;4fb', true],
    ['a row', 'a\x1b[3db', true],
    ['clear', 'a\r\nb\x1b[H\x1b[2J\x1b[3J$ ', false],
    ['clear to the end', 'a\r\nb\x1b[H\x1b[J$ ', false],
    ['clear before the move', 'a\r\nb\x1b[2J\x1b[H$ ', false],
    ['clear two times', 'a\x1b[H\x1b[2Jb\r\n\x1b[H\x1b[2J', false],
    ['a column', 'a\x1b[5Gb', false],
    ['clear of tsc --watch', `${numberedLines(0, 5)}\x1b[2J\x1b[3J\x1b[Hx`, false],
    ['the same with old lines', `${numberedLines(0, 50)}\x1b[2J\x1b[3J\x1b[Hx`, false],
    [
      'the same again and again',
      `${numberedLines(0, 50)}\x1b[2J\x1b[3J\x1b[Hx\r\n`.repeat(4),
      false,
    ],
    ['clear again and again', `${numberedLines(0, 50)}\x1b[H\x1b[2J\x1b[3J`.repeat(4), false],
    [
      'lines after the clear, then top',
      `${numberedLines(0, 50)}\x1b[2J\x1b[3J${numberedLines(0, 3)}\x1b[Hx`,
      true,
    ],
  ])('knows if absolute positions draw over lines: %s', async (_name, output, expected) => {
    const screen = newScreen();
    await screen.write(output);
    expect(screen.movesCursor).toBe(expected);
    screen.reset();
    expect(screen.movesCursor).toBe(false);
  });

  it('forgets moves and keeps its lines', async () => {
    const screen = newScreen();
    await screen.write('a\r\n\x1b[1Ab\r\n');
    const before = screen.update();
    screen.forgetMoves();
    expect(screen.movesCursor).toBe(false);
    expect(screen.update()).toEqual(before);
    // Only at the first cell: not known yet if it is a clear.
    await screen.write('\x1b[H');
    expect(screen.movesCursor).toBe(true);
    screen.forgetMoves();
    expect(screen.movesCursor).toBe(false);
    await screen.write('\x1b[1A');
    expect(screen.movesCursor).toBe(true);
  });

  it('cuts empty ends', async () => {
    const screen = newScreen();
    await screen.write(
      'a   \r\n\x1b[44mb  \x1b[0m   \r\n\x1b[7m \x1b[0m  \r\n   \r\nlast\x1b[2;1H',
    );
    expect(partsOf(screen.update())).toEqual([
      [{ text: 'a' }],
      [{ text: 'b  ', bg: 4 }],
      [{ text: ' ', style: 'v' }],
      [],
      [{ text: 'last' }],
    ]);

    await screen.write('\x1b[J');
    expect(screen.update()).toMatchObject({ first: 0, end: 2 });
  });

  it('never answers a program', async () => {
    const output = [
      vi.spyOn(process.stdout, 'write'),
      vi.spyOn(process.stderr, 'write'),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
        vi.spyOn(console, name),
      ),
    ];
    const screen = newScreen();
    const before = screen.update();
    await screen.write('\x1b[c\x1b[6n\x1b[>c\x1b]11;?\x07');

    expect(screen.update(before.version)).toEqual({ ...before, lines: [], isWhole: false });
    for (const spy of output) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('forgets half codes and waiting data with a reset', async () => {
    const screen = newScreen();
    await screen.write('\x1b[3');
    await screen.write(Buffer.from('ü').subarray(0, 1));
    const waiting = screen.write('old\x1b[2A');
    screen.reset();
    await Promise.all([waiting, screen.write('1;2 new')]);

    expect(textOf(screen.update())).toEqual(['1;2 new']);
    expect(screen.movesCursor).toBe(false);
  });

  it.each(['reset', 'dispose'] as const)('ends waiting writes at once with %s', async (end) => {
    const screen = newScreen();
    const done: string[] = [];
    const writes = ['a', 'b', 'c'].map((name) =>
      screen.write(numberedLines(0, 5000)).then(() => done.push(name)),
    );
    screen[end]();
    // Only promises run here, no timer: the emulator did not work on the data yet.
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toEqual(['a', 'b', 'c']);
    await Promise.all(writes);

    await screen.write('new');
    if (end === 'reset') {
      expect(textOf(screen.update())).toEqual(['new']);
    }
  });

  it('keeps the last picture when data still waits at dispose', async () => {
    const screen = newScreen();
    await screen.write('one\r\ntwo\r\nthree');
    const last = screen.update();
    void screen.write('\x1b[2K\x1b[1A\x1b[2K\x1b[Gnew\r\nlines');
    screen.dispose();
    const atOnce = screen.update();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(atOnce).toEqual(last);
    expect(screen.update()).toEqual(last);
    expect(screen.update(last.version)).toEqual({ ...last, lines: [], isWhole: false });
  });

  it('is safe after dispose', async () => {
    const screen = newScreen();
    await screen.write(numberedLines(0, 100));
    const waiting = screen.write('waiting');
    screen.dispose();
    screen.dispose();
    // It must not wait for ever.
    await waiting;
    const last = screen.update();

    await screen.write('more');
    screen.resize(10, 10);
    screen.reset();
    const update = screen.update(last.version);
    expect(update).toEqual({ ...last, lines: [], isWhole: false });
    expect([screen.usesCursorKeys, screen.usesPaste, screen.movesCursor]).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe('joined updates', () => {
  /** The lines of a device, as the page for phones keeps them. */
  interface Device {
    version?: string;
    lines: Map<number, ScreenPart[]>;
  }

  function join(device: Device, update: ScreenUpdate): void {
    if (update.isWhole) {
      device.lines.clear();
    }
    for (const line of update.lines) {
      device.lines.set(line.index, line.parts);
    }
    for (const index of device.lines.keys()) {
      if (index < update.first || index >= update.end) {
        device.lines.delete(index);
      }
    }
    device.version = update.version;
  }

  /** Mulberry32: random numbers with a fixed seed. */
  function randomNumbers(seed: number): (max: number) => number {
    let state = seed;
    return (max) => {
      state = (state + 0x6d2b79f5) | 0;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) % max;
    };
  }

  function randomOutput(random: (max: number) => number, step: number): string {
    const count = String(1 + random(6));
    switch (random(20)) {
      case 0:
        return `\x1b[${String(1 + random(12))};${String(1 + random(30))}H`;
      case 1:
        return `\x1b[${count}${'ABCDEFG'.charAt(random(7))}`;
      case 2:
        return `\x1b[${String(random(3))}${random(2) === 0 ? 'J' : 'K'}`;
      case 3:
        return `\x1b[${count}${'LMPXST@'.charAt(random(7))}`;
      case 4:
        return `\x1b[${String(1 + random(4))};${String(6 + random(6))}r`;
      case 5:
        return '\x1b[r';
      case 6:
        return '\x1bM';
      case 7:
        return `\x1b[${String(30 + random(8))};${String(40 + random(8))}m`;
      case 8:
        return `\x1b[${String(random(8))}m`;
      case 9:
        return '日本 👍 '.repeat(1 + random(5));
      case 10:
        return random(20) === 0 ? '\x1b[3J' : '\x1b[0m';
      case 11:
        return random(12) === 0 ? '\x1b[?1049h' : '\x1b[?1049l';
      case 12:
        return random(40) === 0 ? '\x1bc' : '\r';
      case 13:
        return numberedLines(step, step + random(60));
      case 14:
        return random(6) === 0 ? numberedLines(step, step + random(1500)) : '\r\n';
      default:
        return `text ${String(step)}${random(2) === 0 ? '\r\n' : ' '}`;
    }
  }

  it.each([1, 2, 3])('are the same as a whole update (seed %i)', async (seed) => {
    const random = randomNumbers(seed);
    // Fewer lines, so that old lines go away often.
    const screen = newScreen(30, 12, 1000);
    const devices: Device[] = [{ lines: new Map() }, { lines: new Map() }, { lines: new Map() }];
    const written: (string | [number, number])[] = [];
    let partUpdates = 0;
    let scrolledPartUpdates = 0;

    for (let step = 0; step < 400; step++) {
      if (random(100) === 0) {
        const size: [number, number] = [20 + random(20), 8 + random(8)];
        screen.resize(...size);
        written.push(size);
      } else {
        const output = Array.from({ length: 1 + random(4) }, () => randomOutput(random, step));
        await screen.write(output.join(''));
        written.push(output.join(''));
      }

      for (const [index, device] of devices.entries()) {
        // The devices ask at different times, so their versions are different.
        if (random(1 + index * 8) !== 0) {
          continue;
        }
        const update = screen.update(device.version);
        partUpdates += update.isWhole ? 0 : 1;
        scrolledPartUpdates += !update.isWhole && update.first > 0 ? 1 : 0;
        join(device, update);

        const whole = screen.update();
        expect(whole.version).toBe(update.version);
        expect(whole.lines.length).toBe(whole.end - whole.first);
        expect(whole.lines.every((line, i) => line.index === whole.first + i)).toBe(true);
        const joined = [...device.lines].sort(([a], [b]) => a - b);
        // As text: this is much faster for 1,000 lines.
        expect(JSON.stringify(joined)).toBe(
          JSON.stringify(whole.lines.map((line) => [line.index, line.parts])),
        );
      }

      if (step % 200 === 199) {
        // A screen that looks for the first time cannot take anything from an older look.
        const fresh = newScreen(30, 12, 1000);
        for (const entry of written) {
          if (typeof entry === 'string') {
            await fresh.write(entry);
          } else {
            fresh.resize(...entry);
          }
        }
        expect(partsOf(screen.update())).toEqual(partsOf(fresh.update()));
        fresh.dispose();
      }
    }
    // The test is only good when it saw both kinds.
    expect(partUpdates).toBeGreaterThan(200);
    expect(scrolledPartUpdates).toBeGreaterThan(50);
  });
});
