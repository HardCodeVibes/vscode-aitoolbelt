// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: finds a value in a text where each character can be written in several ways, for example as "%2F" or
// "\/". The search reads the text once. At each place it follows every way to read the next character,
// so the result does not depend on a guess.

/** Places in a text, in their order. They do not overlap. */
export interface Areas {
  starts: number[];
  ends: number[];
}

/** Writes a character into the text. undefined: the charset does not have it. */
export type Encode = (char: string) => string | undefined;

/** A text that is searched for several values. */
export class SearchedText {
  private readonly found = new Map<string, boolean>();

  constructor(readonly text: string) {}

  has(part: string): boolean {
    const isThere = this.found.get(part) ?? this.text.includes(part);
    this.found.set(part, isThere);
    return isThere;
  }
}

/** One way to read the text at a place. */
interface Reading {
  /** What the text means there, written with "encode". */
  meant: string;
  /** How many characters of the text it takes. */
  length: number;
}

/** The end of a text that can be the start of the value. */
interface Path {
  /** So many characters of the value are there. */
  matched: number;
  /** Characters of the value since the start of this path. */
  count: number;
  /** The readings of this path that are longer than what they mean, the last one first. */
  longer?: Longer | undefined;
  longerSize: number;
  /** "count" at the last match. */
  hit: number;
}

interface Longer {
  count: number;
  extra: number;
  before?: Longer | undefined;
}

/** What is known about a later place in the text. */
interface Arrivals {
  /** By how much of the value is there. */
  paths: Map<number, Path>;
  /** The starts of the matches that end there. */
  starts: number[];
}

/** Texts that somebody made to need much time stop the search. */
export class TooMuchWorkError extends Error {}

/** The steps that are left for one text, for all of its values together. */
export interface Work {
  left: number;
}

const NEW_PATH: Path = { matched: 0, count: 0, longerSize: 0, hit: -1 };
/** More than the longest reading: two characters in JSON, with a "\" that is encoded in HTML. */
const PLACES = 64;
/** "\" is written with 8 characters when JSON is inside of JSON three times. */
const MAX_BACKSLASHES = 8;
const BACKSLASH = '\\';
/** So many characters of the value must be there before the slow part starts. */
const CHECKED_CHARS = 8;
/** The letters after a "\" in JSON. */
const SHORT = new Map([
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['b', '\b'],
  ['f', '\f'],
  ['"', '"'],
  ["'", "'"],
  ['/', '/'],
]);
const HTML_NAMES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);
const MAX_AMPERSANDS = 2;
const HTML = /#(\d{1,7});|#x([\da-f]{1,6});|(amp|lt|gt|quot|apos);/iy;

/** Matches that share characters are one area. "encode" must know all characters of the value. */
export function findValue(
  searched: SearchedText,
  value: string,
  encode: Encode,
  work: Work,
): Areas {
  const written = Array.from(value, (char) => encode(char) ?? '').join('');
  if (written === '') {
    return { starts: [], ends: [] };
  }
  const search = startPattern(value, encode, searched);
  // Most texts do not have the value.
  return search.test(searched.text)
    ? new ValueSearch(searched.text, written, encode, work, search).run()
    : { starts: [], ends: [] };
}

class ValueSearch {
  private readonly areas: Areas = { starts: [], ends: [] };
  private readonly shorter: Int32Array;
  private readonly firstCode: number;
  private readonly chars: ReadonlySet<string>;
  /** 1 for the characters that start another way to write a character. */
  private readonly special = new Uint8Array(65_536);
  /** The next places, at their position modulo the length of the list. */
  private readonly ahead = Array.from({ length: PLACES }, (): Arrivals => ({
    paths: new Map(),
    starts: [],
  }));
  /** The last place that has something in "ahead". */
  private farthest = 0;
  private pos = 0;

  constructor(
    private readonly text: string,
    private readonly value: string,
    private readonly encode: Encode,
    private readonly work: Work,
    private readonly search: RegExp,
  ) {
    this.shorter = shorterStarts(value);
    this.firstCode = value.charCodeAt(0);
    this.chars = new Set(value.split(''));
    // A "+" is a space only in a form.
    for (const char of value.includes(' ') ? ['%', '&', BACKSLASH, '+'] : ['%', '&', BACKSLASH]) {
      this.special[char.charCodeAt(0)] = 1;
    }
  }

  run(): Areas {
    const { text, search } = this;
    let paths: Path[] = [NEW_PATH];
    while (this.pos < text.length) {
      const [only = NEW_PATH] = paths;
      if (paths.length === 1 && this.farthest <= this.pos) {
        if (only.matched === 0) {
          search.lastIndex = this.pos;
          const found = search.exec(text);
          if (!found) {
            break;
          }
          this.pos = found.index;
        }
        const path = this.followNormal(only.matched === 0 ? NEW_PATH : only);
        paths = [path];
        if (this.pos >= text.length || this.special[text.charCodeAt(this.pos)] !== 1) {
          continue;
        }
      }
      paths = this.followAll(paths);
    }
    return this.areas;
  }

  /** The fast part: goes on as long as there is only one way to read the text. */
  private followNormal(path: Path): Path {
    const { text, value, shorter, special } = this;
    const current = { ...path };
    let code = text.charCodeAt(this.pos);
    while (this.pos < text.length) {
      let length = 1;
      if (special[code] === 1) {
        const reading = current.matched === 0 ? undefined : this.onlyReading();
        if (!reading) {
          return current;
        }
        code = reading.meant.charCodeAt(0);
        ({ length } = reading);
      }
      let { matched } = current;
      while (matched > 0 && value.charCodeAt(matched) !== code) {
        matched = shorter[matched] ?? 0;
      }
      if (value.charCodeAt(matched) === code) {
        matched++;
      }
      current.matched = matched;
      current.count++;
      this.pos += length;
      if (length > 1) {
        this.addLonger(current, length - 1);
      }
      if (matched === value.length) {
        addArea(this.areas, this.finish(current, this.pos), this.pos);
      }
      if (current.matched === 0) {
        return NEW_PATH;
      }
      code = text.charCodeAt(this.pos);
    }
    return current;
  }

  /** undefined: the value can go on in several ways, or it can start inside of the reading. */
  private onlyReading(): Reading | undefined {
    const { text, pos, chars } = this;
    if (chars.has(text.charAt(pos))) {
      return undefined;
    }
    const [reading, second] = readingsAt(text, pos, this.encode).filter(({ meant }) =>
      chars.has(meant.charAt(0)),
    );
    if (!reading || second || reading.meant.length !== 1) {
      return undefined;
    }
    // The end of "\\\n" means the same as all of it. Other escapes inside can mean something else.
    const canSkipBackslash = reading.meant.charCodeAt(0) !== this.firstCode;
    for (let place = pos + 1; place < pos + reading.length; place++) {
      const code = text.charCodeAt(place);
      if (
        code === this.firstCode ||
        (this.special[code] === 1 &&
          !(canSkipBackslash && text.charAt(place) === BACKSLASH) &&
          readingsAt(text, place, this.encode).some(
            ({ meant }) => meant.charCodeAt(0) === this.firstCode,
          ))
      ) {
        return undefined;
      }
    }
    return reading;
  }

  /** Follows all ways to read the character at this place, and returns the paths at the next place. */
  private followAll(paths: readonly Path[]): Path[] {
    const { text, pos } = this;
    const char = text.charAt(pos);
    const readings =
      this.special[text.charCodeAt(pos)] === 1 ? readingsAt(text, pos, this.encode) : [];
    for (const path of paths) {
      this.follow(path, char, 1);
      for (const { meant, length } of readings) {
        this.follow(path, meant, length);
      }
    }
    this.pos++;
    const arrivals = this.arrivalsAt(this.pos);
    const next = arrivals.paths.size === 0 ? [NEW_PATH] : this.longestPaths(arrivals.paths);
    for (const start of arrivals.starts) {
      addArea(this.areas, start, this.pos);
    }
    arrivals.paths = new Map();
    arrivals.starts = [];
    return next;
  }

  /** Leaves out each path that is also the end of a longer one, if it does not start earlier in the text. */
  private longestPaths(paths: Map<number, Path>): Path[] {
    if (paths.size > 1) {
      paths.delete(0);
      const least = Math.min(...paths.keys());
      for (const matched of [...paths.keys()].sort((a, b) => b - a)) {
        const path = paths.get(matched);
        if (path) {
          for (let end = this.shorter[matched] ?? 0; end >= least; end = this.shorter[end] ?? 0) {
            this.work.left--;
            const short = paths.get(end);
            if (short && this.sizeOf(short, end) <= this.sizeOf(path, end)) {
              paths.delete(end);
            }
          }
        }
      }
    }
    return [...paths.values()];
  }

  /** How many characters of the text the last "count" characters of the path take. */
  private sizeOf(path: Path, count: number): number {
    const first = path.count - count;
    if (path.hit > first) {
      // It shares characters with the match before, which is hidden too.
      return Infinity;
    }
    // It is much faster than a step of the search.
    this.work.left -= path.longerSize / 64;
    return count + extraSince(path.longer, first);
  }

  private arrivalsAt(pos: number): Arrivals {
    // The list is never empty at an index under its length.
    return this.ahead[pos % PLACES] as Arrivals;
  }

  private follow(path: Path, meant: string, length: number): void {
    if (path.matched === 0 && meant.charCodeAt(0) !== this.firstCode && meant.length === 1) {
      return;
    }
    if (--this.work.left < 0) {
      throw new TooMuchWorkError('The text needs too much time');
    }
    const { value, shorter } = this;
    const next = { ...path };
    let isHit = false;
    for (let index = 0; index < meant.length; index++) {
      const code = meant.charCodeAt(index);
      while (next.matched > 0 && value.charCodeAt(next.matched) !== code) {
        this.work.left--;
        next.matched = shorter[next.matched] ?? 0;
      }
      if (value.charCodeAt(next.matched) === code) {
        next.matched++;
      }
      next.count++;
      isHit ||= next.matched === value.length;
    }
    const end = this.pos + length;
    if (length > meant.length) {
      this.addLonger(next, length - meant.length);
    }
    const arrivals = this.arrivalsAt(end);
    if (isHit) {
      arrivals.starts.push(this.finish(next, end));
    }
    if (isHit || next.matched > 0) {
      this.farthest = Math.max(this.farthest, end);
      // Of two with the same length, the one that starts earlier stays.
      const other = arrivals.paths.get(next.matched);
      if (!other || this.sizeOf(next, next.matched) > this.sizeOf(other, next.matched)) {
        arrivals.paths.set(next.matched, next);
      }
    }
  }

  private addLonger(path: Path, extra: number): void {
    path.longer = { count: path.count, extra, before: path.longer };
    path.longerSize++;
    if (path.longerSize > 2 * this.value.length + 16) {
      shorten(path, this.value.length);
    }
  }

  /** The whole value is there. Returns its start, and goes on with the longest start that is left. */
  private finish(path: Path, end: number): number {
    let start = startOf(path, end, this.value.length);
    if (this.value.startsWith(BACKSLASH)) {
      // A "\" that is left before the area would escape the start of the placeholder.
      const first = Math.max(0, start - MAX_BACKSLASHES);
      while (start > first && this.text.charAt(start - 1) === BACKSLASH) {
        start--;
      }
    }
    path.hit = path.count;
    path.longer = undefined;
    path.longerSize = 0;
    path.matched = this.shorter[this.value.length] ?? 0;
    return start;
  }
}

/** For each length of a start of the value: the longest shorter start that it ends with. */
function shorterStarts(value: string): Int32Array {
  const result = new Int32Array(value.length + 1);
  let length = 0;
  for (let index = 1; index < value.length; index++) {
    while (length > 0 && value.charCodeAt(index) !== value.charCodeAt(length)) {
      length = result[length] ?? 0;
    }
    if (value.charCodeAt(index) === value.charCodeAt(length)) {
      length++;
    }
    result[index + 1] = length;
  }
  return result;
}

/** Where the match starts that ends at "end". */
function startOf({ count, hit, longer }: Path, end: number, size: number): number {
  if (hit > count - size) {
    // It shares characters with the match before, so it makes that area longer.
    return end - (count - hit) - extraSince(longer, hit) - 1;
  }
  return Math.max(0, end - size - extraSince(longer, count - size));
}

function extraSince(longer: Longer | undefined, count: number): number {
  let extra = 0;
  for (let item = longer; item && item.count > count; item = item.before) {
    extra += item.extra;
  }
  return extra;
}

/** Only the last characters are needed for the start of a match. */
function shorten(path: Path, size: number): void {
  const kept: Longer[] = [];
  for (let item = path.longer; item && item.count > path.count - size; item = item.before) {
    kept.push(item);
  }
  path.longerSize = kept.length;
  path.longer = kept.reduceRight<Longer | undefined>(
    (before, item) => ({ ...item, before }),
    undefined,
  );
}

function addArea({ starts, ends }: Areas, start: number, end: number): void {
  let from = start;
  let to = end;
  for (let last = ends.at(-1); last !== undefined && last > from; last = ends.at(-1)) {
    from = Math.min(from, starts.pop() ?? from);
    to = Math.max(to, ends.pop() ?? to);
  }
  starts.push(from);
  ends.push(to);
}

/** The other ways to read the text at this place, without the character as it is. */
function readingsAt(text: string, pos: number, encode: Encode): Reading[] {
  switch (text.charAt(pos)) {
    case '+':
      return [{ meant: ' ', length: 1 }];
    case '%':
      return withJson(text, pos, percentReadings(text, pos), encode);
    case '&':
      return withJson(text, pos, htmlReadings(text, pos, encode), encode);
    default:
      return backslashReadings(text, pos, encode);
  }
}

/** "%2F", also when its "%" is encoded again: "%252F". The meaning is a byte. */
function percentReadings(text: string, pos: number): Reading[] {
  const readings: Reading[] = [];
  let at = pos + 1;
  for (let level = 0; level <= 2; level++) {
    const code = hexNumber(text, at, 2);
    if (code !== undefined) {
      readings.push({ meant: String.fromCharCode(code), length: at + 2 - pos });
    }
    if (code !== 0x25) {
      break;
    }
    at += 2;
  }
  return readings;
}

/** undefined: not all of the digits are there. */
function hexNumber(text: string, pos: number, digits: number): number | undefined {
  let result = 0;
  for (let index = pos; index < pos + digits; index++) {
    const code = text.charCodeAt(index);
    const small = code | 0x20;
    if (code >= 0x30 && code <= 0x39) {
      result = result * 16 + code - 0x30;
    } else if (small >= 0x61 && small <= 0x66) {
      result = result * 16 + small - 0x57;
    } else {
      return undefined;
    }
  }
  return result;
}

/** "&lt;" and "&#60;", also when its "&" is encoded again: "&amp;lt;". */
function htmlReadings(text: string, pos: number, encode: Encode): Reading[] {
  const readings: Reading[] = [];
  let at = pos + 1;
  for (let level = 0; level <= MAX_AMPERSANDS; level++) {
    HTML.lastIndex = at;
    const match = HTML.exec(text);
    if (!match) {
      break;
    }
    const [all, decimal, hex, name = ''] = match;
    const code = decimal === undefined ? parseInt(hex ?? '', 16) : Number(decimal);
    const char = code <= 0x10ffff ? String.fromCodePoint(code) : HTML_NAMES.get(name.toLowerCase());
    const meant = char === undefined ? undefined : encode(char);
    if (meant !== undefined) {
      readings.push({ meant, length: at + all.length - pos });
    }
    if (all !== 'amp;') {
      break;
    }
    at += all.length;
  }
  return readings;
}

function backslashReadings(text: string, pos: number, encode: Encode): Reading[] {
  let count = 1;
  while (count <= MAX_BACKSLASHES && text.charAt(pos + count) === BACKSLASH) {
    count++;
  }
  const readings = [2, 4, 8]
    .filter((length) => length <= count)
    .map((length): Reading => ({ meant: BACKSLASH, length }));
  // How many "\" are right before the letter depends only on how often the JSON is in other JSON.
  return count > MAX_BACKSLASHES
    ? readings
    : [...readings, ...jsonReadings(text, pos, count, encode)];
}

/** Adds the readings of JSON that is percent-encoded or in HTML: "%5C%22". */
function withJson(text: string, pos: number, readings: Reading[], encode: Encode): Reading[] {
  const escape = readings.find(({ meant }) => meant === BACKSLASH);
  return escape ? [...readings, ...jsonReadings(text, pos, escape.length, encode)] : readings;
}

/** What JSON means at "pos". The first "size" characters are the "\". */
function jsonReadings(text: string, pos: number, size: number, encode: Encode): Reading[] {
  const at = pos + size;
  const letter = text.charAt(at);
  if (letter === 'u') {
    return unicodeReadings(text, pos, size + 1, encode);
  }
  const letters: Reading[] = [{ meant: letter, length: 1 }];
  if (letter === '%') {
    letters.push(...percentReadings(text, at));
  } else if (letter === '&') {
    letters.push(...htmlReadings(text, at, encode));
  }
  return letters.flatMap(({ meant, length }) => {
    const char = meant === BACKSLASH ? BACKSLASH : SHORT.get(meant);
    return char === undefined ? [] : [{ meant: char, length: size + length }];
  });
}

/** "\u" and 4 digits, or two of them for one character. The first "size" characters are the "\u". */
function unicodeReadings(text: string, pos: number, size: number, encode: Encode): Reading[] {
  const first = unitAt(text, pos + size);
  if (first === undefined) {
    return [];
  }
  const length = size + 4;
  const next = pos + length;
  const second =
    text.slice(next, next + size) === text.slice(pos, pos + size)
      ? unitAt(text, next + size)
      : undefined;
  const isPair = /^[\u{10000}-\u{10ffff}]$/u.test(first + (second ?? ''));
  const meant = encode(isPair ? first + (second ?? '') : first);
  return meant === undefined ? [] : [{ meant, length: isPair ? 2 * length : length }];
}

/** The character of 4 hexadecimal digits. */
function unitAt(text: string, pos: number): string | undefined {
  const code = hexNumber(text, pos, 4);
  return code === undefined ? undefined : String.fromCharCode(code);
}

/**
 * Finds the places where the value can start. It checks the first characters in all their ways, so a normal
 * text has nearly no such places. It does not look behind a "%", "&" or "\" of the value: there are too many
 * ways to read them.
 */
function startPattern(value: string, encode: Encode, searched: SearchedText): RegExp {
  const chars = Array.from(value);
  const escapes = escapesIn(searched);
  let pattern = '';
  let size = 0;
  while (chars[size] === BACKSLASH) {
    size++;
  }
  if (size > MAX_BACKSLASHES) {
    return new RegExp(escapes.backslash, 'g');
  }
  let next = size;
  if (size > 0) {
    // This also takes the "\" of an escape after it.
    pattern = `${escapes.backslash}{${size},${size * MAX_BACKSLASHES}}`;
    const char = chars[next++];
    if (char === undefined || isMark(char)) {
      return new RegExp(pattern, 'g');
    }
    const ways = [...waysToWrite(char, encode, escapes), ...afterBackslash(char, escapes)];
    pattern += `(?:${ways.join('|')})`;
  }
  for (const char of chars.slice(next, next + CHECKED_CHARS)) {
    pattern += `(?:${waysToWrite(char, encode, escapes).join('|')})`;
    if (isMark(char)) {
      break;
    }
  }
  return new RegExp(pattern, 'g');
}

function isMark(char: string): boolean {
  return char === '%' || char === '&' || char === BACKSLASH;
}

/** The escapes that a text has. Without the others, the pattern is small and much faster. */
interface Escapes {
  hasPercent: boolean;
  hasHtml: boolean;
  /** The pattern of one "\" in all its ways. */
  backslash: string;
  /** The pattern of what is before a letter of JSON. undefined: the text has no such thing. */
  json: string | undefined;
  /** Can this letter come after a "\"? */
  hasLetter: (letter: string) => boolean;
}

function escapesIn(searched: SearchedText): Escapes {
  const hasPercent = searched.has('%');
  const hasHtml = searched.has('&');
  const encoded = [
    ...(hasPercent && (searched.has('5C') || searched.has('5c'))
      ? [percentPattern(BACKSLASH)]
      : []),
    ...(hasHtml && searched.has('#') ? [htmlPattern(BACKSLASH)] : []),
  ];
  const raw = literal(BACKSLASH);
  const json = [
    ...(searched.has(BACKSLASH) ? [`${raw}{1,${MAX_BACKSLASHES}}`] : []),
    ...encoded,
  ].join('|');
  return {
    hasPercent,
    hasHtml,
    // The second part is for a "\\" that is written with its number.
    backslash: `(?:(?:${[raw, ...encoded].join('|')})(?:u005[cC])?)`,
    json: json === '' ? undefined : `(?:${json})`,
    hasLetter: (letter) =>
      encoded.length > 0 || [letter, '%', '&'].some((next) => searched.has(BACKSLASH + next)),
  };
}

/** The patterns of all ways to write a character. */
function waysToWrite(char: string, encode: Encode, escapes: Escapes): string[] {
  const { backslash, json } = escapes;
  const ways = [
    ...encodedWays(char, encode(char) ?? char, escapes),
    ...(char === ' ' ? [literal('+')] : []),
  ];
  if (char === BACKSLASH) {
    return [...ways, backslash];
  }
  return json === undefined
    ? ways
    : [...ways, ...afterBackslash(char, escapes).map((letter) => json + letter)];
}

/** Not in JSON. "written" is the character in the charset of the text. */
function encodedWays(char: string, written: string, { hasPercent, hasHtml }: Escapes): string[] {
  const bytes = written.split('').map((byte) => {
    const isByte = byte.charCodeAt(0) <= 0xff;
    return hasPercent && isByte ? `(?:${literal(byte)}|${percentPattern(byte)})` : literal(byte);
  });
  return [bytes.join(''), ...(hasHtml ? [htmlPattern(char)] : [])];
}

/** The patterns of what JSON has after the "\". */
function afterBackslash(char: string, escapes: Escapes): string[] {
  const { json = '', hasLetter } = escapes;
  const units = char
    .split('')
    .map((unit) => 'u' + hexPattern(unit.charCodeAt(0).toString(16).padStart(4, '0')));
  return [
    ...(hasLetter('u') ? [units.join(json)] : []),
    ...[...SHORT]
      .filter(([letter, meant]) => meant === char && hasLetter(letter))
      .flatMap(([letter]) => encodedWays(letter, letter, escapes)),
  ];
}

function percentPattern(byte: string): string {
  return `%(?:25){0,2}${hexPattern(byte.charCodeAt(0).toString(16).padStart(2, '0'))}`;
}

function htmlPattern(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  const names = [...HTML_NAMES]
    .filter(([, meant]) => meant === char)
    .map(([name]) => anyCase(name));
  const numbers = [`#0{0,6}${code}`, `#[xX]0{0,5}${hexPattern(code.toString(16))}`];
  return `&(?:${anyCase('amp')};){0,${MAX_AMPERSANDS}}(?:${[...numbers, ...names].join('|')});`;
}

function hexPattern(digits: string): string {
  return digits.replace(/[a-f]+/g, anyCase);
}

/** Small and capital letters. */
function anyCase(letters: string): string {
  return letters.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
}

function literal(char: string): string {
  return String.raw`\u` + char.charCodeAt(0).toString(16).padStart(4, '0');
}
