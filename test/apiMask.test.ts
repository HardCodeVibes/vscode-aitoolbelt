// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { buildRequest } from '../src/api/build';
import { isBodyReplaced } from '../src/api/entryView';
import { findValue, SearchedText } from '../src/api/findValue';
import { maskResponse, maskText } from '../src/api/mask';
import { responseText } from '../src/api/responseView';
import type { ApiResponse, HiddenValue } from '../src/api/types';

/** The start of an escaped character in JSON. */
const U = '\\u';

const hide = (value: string, placeholder = '${token:secret}'): HiddenValue => ({
  placeholder,
  value,
});

const bytes = (text: string, encoding: BufferEncoding = 'utf8'): Uint8Array =>
  new Uint8Array(Buffer.from(text, encoding));

function response(
  contentType: string | undefined,
  body: Uint8Array,
  more: Partial<ApiResponse> = {},
): ApiResponse {
  return {
    httpVersion: '1.1',
    status: 200,
    statusText: 'OK',
    headers: contentType === undefined ? [] : [['Content-Type', contentType]],
    body,
    durationMs: 5,
    url: 'https://a.test/',
    redirects: 0,
    ...more,
  };
}

const maskBody = (
  contentType: string | undefined,
  body: Uint8Array,
  ...hidden: HiddenValue[]
): Buffer => Buffer.from(maskResponse(response(contentType, body), hidden).body);

describe('maskText', () => {
  it.each([
    ['as it is', 'a/b +c"d\\é', 'a/b +c"d\\é'],
    ['percent-encoded', 'a/b +c"d\\é', 'a%2Fb%20%2Bc%22d%5C%C3%A9'],
    ['percent-encoded in small letters', 'a/b +c"d\\é', 'a%2fb%20%2bc%22d%5c%c3%a9'],
    ['percent-encoded only in part', 'ab/cd+ef==', 'ab/cd%2Bef%3D%3D'],
    ['percent-encoded twice', 'ab/cd', 'ab%252Fcd'],
    ['encoded as a form', "it's (a) test", 'it%27s+%28a%29+test'],
    ["with ' as %27", "o'neill x", 'o%27neill%20x'],
    ['escaped for JSON', 'a/b +c"d\\é', JSON.stringify('a/b +c"d\\é').slice(1, -1)],
    ['escaped for JSON by PHP', 'ab/cdé', `ab\\/cd${U}00e9`],
    ['escaped for JSON by .NET', 'ab+cd"\'<', `ab${U}002Bcd${U}0022${U}0027${U}003C`],
    ['with a character of two units', 'key-😀', `key-${U}d83d${U}DE00`],
    ['escaped for HTML', 'a&b<c>"\'+', 'a&amp;b&lt;c&gt;&quot;&#39;&#x2B;'],
    ['with many backslashes', 'C:\\\\srv\\"x', 'C:\\\\\\\\srv\\\\\\"x'],
    ['with a line break', 'line1\nline2', 'line1\\nline2'],
  ])('hides a value %s', (_, value, sent) => {
    expect(maskText(`<${sent}> ${sent}`, [hide(value)])).toBe('<${token:secret}> ${token:secret}');
  });

  it('hides the longest value first', () => {
    const hidden = [hide('abcd', '${short:secret}'), hide('abcdef', '${long:secret}')];
    expect(maskText('abcdef abcd', hidden)).toBe('${long:secret} ${short:secret}');
  });

  it('leaves no rest of a value that overlaps with another one', () => {
    const hidden = [hide('1234', '${a:secret}'), hide('34567890', '${b:secret}')];
    expect(maskText('x1234567890y', hidden)).toBe('x${a:secret}${b:secret}y');
    const three = [hide('abcd1', '${a:env}'), hide('1xx1', '${b:env}'), hide('1efgh', '${c:env}')];
    expect(maskText('abcd1xx1efgh', three)).toBe('${a:env}${b:env}${c:env}');
  });

  it('never hides inside of a placeholder', () => {
    const hidden = [hide('secret', '${password:secret}'), hide('password', '${name:env}')];
    const text = 'Basic ${password:secret} secret password ${name:env}';
    const masked = 'Basic ${password:secret} ${password:secret} ${name:env} ${name:env}';
    expect(maskText(text, hidden)).toBe(masked);
    expect(maskText(masked, hidden)).toBe(masked);
    // Placeholders of hidden values can overlap.
    const login = 'x ${user}:${password:secret}/y';
    const overlapping = [
      hide('secret', '${password:secret}'),
      hide('me:secret', '${user}:${password:secret}'),
      hide('secret/y', '${password:secret}/y'),
    ];
    expect(maskText(login, overlapping)).toBe(login);
    // Also when the other value is too short to be hidden.
    expect(maskText('${pin:secret}', [hide('secret'), hide('123', '${pin:secret}')])).toBe(
      '${pin:secret}',
    );
  });

  it('leaves values under 4 characters alone', () => {
    const hidden = [hide('1'), hide(':'), hide('abc'), hide('')];
    expect(maskText('{"a":1,"b":"abc"}', hidden)).toBe('{"a":1,"b":"abc"}');
  });

  it('leaves the start of all addresses alone', () => {
    expect(maskText('https://a.test', [hide('https'), hide('https://'), hide('http')])).toBe(
      'https://a.test',
    );
  });

  it('hides a host name in an error message', () => {
    expect(
      maskText('intern.a.test:443: getaddrinfo ENOTFOUND intern.a.test', [
        hide('intern.a.test', '${host:env}'),
      ]),
    ).toBe('${host:env}:443: getaddrinfo ENOTFOUND ${host:env}');
  });

  it('needs nearly no work for normal texts that only look like the start of the value', () => {
    const json = (value: unknown) => JSON.stringify(value) + ',';
    const nested = (text: string) => JSON.stringify(text).slice(1, -1);
    const ascii = (text: string) =>
      text.replace(/[^\0-\x7f]/g, (char) => U + char.charCodeAt(0).toString(16).padStart(4, '0'));
    const php = json({
      url: 'https://shop.example/products/shoes/123',
      img: 'https://cdn.example/i/2026/12/123.jpg',
      type: 'image/jpeg',
    }).replaceAll('/', '\\/');
    const hook = [
      'https://hooks.example/services/T0123ABCD/B0123ABCD/abcdEFGH12345678',
      '/services/T0123ABCD/B0123ABCD/abcdEFGH12345678',
    ];
    const cases: [string, string[]][] = [
      [php, hook],
      [nested(php), hook],
      [encodeURIComponent(php), hook],
      [nested(json({ file: 'C:\\Users\\dev\\src\\a.ts' })), ['\\\\srv\\share1']],
      [
        ascii(json({ t: 'Привет мир, пароль и слова' })),
        ['пароль-секрет1', 'привет-секрет2', 'слово-секрет3'],
      ],
      [
        encodeURIComponent('The user passes the test and the password is strange. '),
        [' the secret', 'the secret'],
      ],
    ];
    for (const [row, values] of cases) {
      const text = new SearchedText(row.repeat(500));
      for (const value of values) {
        for (const encode of [
          (char: string) => char,
          (char: string) => Buffer.from(char).toString('latin1'),
        ]) {
          const work = { left: 100 };
          expect(findValue(text, value, encode, work)).toEqual({ starts: [], ends: [] });
        }
      }
    }
  });

  it('hides values with many characters that can be read in several ways', () => {
    const json = (text: string) => JSON.stringify(text).slice(1, -1);
    const html = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
    const form = (text: string) => new URLSearchParams([['a', text]]).toString().slice(2);
    const encodings: ((text: string) => string)[] = [
      (text) => text,
      json,
      (text) => json(json(text)),
      (text) => json(json(json(text))),
      encodeURIComponent,
      (text) => encodeURIComponent(encodeURIComponent(text)),
      form,
      html,
      (text) => html(html(text)),
      (text) => encodeURIComponent(json(text)),
      (text) => html(json(text)),
    ];
    const check = (value: string) => {
      for (const encode of encodings) {
        expect(maskText(`<${encode(value)}>`, [hide(value)])).toBe('<${token:secret}>');
      }
    };
    for (const count of [16, 19, 43, 128]) {
      check('a' + '\\'.repeat(count) + 'bcret');
      check('a' + '%25'.repeat(count) + 'bcret');
      check('a' + '&amp;'.repeat(count) + 'bcret');
    }
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * limit);
    };
    for (const parts of [
      ['%', '25'],
      ['&', 'amp;'],
      [' ', '+'],
      ['\\', '"'],
      ['\\', 'n', '\n'],
      ['a', '%', '2', '5'],
    ]) {
      for (let round = 0; round < 60; round++) {
        const size = 4 + random(60);
        check('k' + Array.from({ length: size }, () => parts[random(parts.length)]).join('') + 'z');
      }
    }
  });

  it('hides all characters of a value between the same characters', () => {
    const json = (text: string) => JSON.stringify(text).slice(1, -1);
    const encodings: ((text: string) => string)[] = [
      json,
      (text) => json(json(text)),
      (text) => json(json(json(text))),
      encodeURIComponent,
      (text) => encodeURIComponent(json(text)),
      (text) => text.replaceAll('&', '&amp;'),
      // Each "\\" with its number.
      (text) => json(text).replaceAll('\\\\', U + '005c'),
    ];
    let seed = 11;
    const random = (limit: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * limit);
    };
    const same = (char: string) => char;
    for (const parts of [
      ['\\', 'n', '\n'],
      ['\\', 'u005c', '"'],
      ['\\', '/', 'a'],
      ['&', 'amp;'],
      ['%', '25'],
    ]) {
      const textOf = (size: number) =>
        Array.from({ length: size }, () => parts[random(parts.length)]).join('');
      for (let round = 0; round < 100; round++) {
        const value = textOf(4 + random(30));
        for (const encode of encodings) {
          const start = encode(textOf(random(30)));
          const sent = start + encode(value);
          const text = new SearchedText(sent + encode(textOf(random(30))));
          const { starts, ends } = findValue(text, value, same, { left: 5_000_000 });
          const isHidden = starts.some(
            (from, index) => from <= start.length && (ends[index] ?? 0) >= sent.length,
          );
          expect(isHidden, JSON.stringify([value, text.text, start.length])).toBe(true);
        }
      }
    }
  });

  it('hides a value in JSON that is percent-encoded or in HTML', () => {
    const html = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
    for (const value of ['pa"ss word1', 'line1\nline2', 'do\\main', '"quoted\\', 'pässwörd😀']) {
      const sent = JSON.stringify({ p: value });
      const ascii = sent.replace(
        /[^\0-\x7f]/g,
        (char) => U + char.charCodeAt(0).toString(16).padStart(4, '0'),
      );
      for (const text of [sent, ascii]) {
        const expected =
          encodeURIComponent('{"p":"') + '${token:secret}' + encodeURIComponent('"}');
        expect(maskText('?state=' + encodeURIComponent(text), [hide(value)])).toBe(
          '?state=' + expected,
        );
        expect(
          maskText('?a=' + encodeURIComponent(encodeURIComponent(text)), [hide(value)]),
        ).toContain('${token:secret}%');
        expect(maskText(`<a x="${html(text)}">`, [hide(value)])).toBe(
          '<a x="{&quot;p&quot;:&quot;${token:secret}&quot;}">',
        );
        expect(maskText(html(text).replaceAll('\\', '&#92;'), [hide(value)])).toBe(
          '{&quot;p&quot;:&quot;${token:secret}&quot;}',
        );
      }
    }
  });

  it('hides the whole text when the search takes too long', () => {
    const start = performance.now();
    const attack = '\\'.repeat(5_000_000);
    const value = hide('\\'.repeat(40) + 'T0KEN');
    expect(maskText(attack + 'T0KEN', [value])).toBe('***');
    const after = maskResponse(response('text/plain', bytes(attack)), [value]);
    expect(Buffer.from(after.body).toString()).toBe('***');
    expect(performance.now() - start).toBeLessThan(10_000);
  });

  it('writes special characters of a placeholder as they are', () => {
    expect(maskText('x abcd', [hide('abcd', '${a:secret}$&$1')])).toBe('x ${a:secret}$&$1');
  });

  it('hides very long values', () => {
    const value = Array.from({ length: 50_000 }, (_, index) => `${index}/+"\\`).join('');
    expect(maskText(`<${value}>`, [hide(value)])).toBe('<${token:secret}>');
    expect(maskText(`<${encodeURIComponent(value)}>`, [hide(value)])).toBe('<${token:secret}>');
    expect(maskText(`<${value.slice(0, -1)}>`, [hide(value)])).toBe(`<${value.slice(0, -1)}>`);
  });

  it('hides long values without special characters', () => {
    const word = Array.from({ length: 50_000 }, (_, index) => index.toString(36)).join('');
    for (const value of [word, word + '+/=', 'key ' + word]) {
      expect(maskText(`<${encodeURIComponent(value)}>`, [hide(value)])).toBe('<${token:secret}>');
    }
  });

  it('hides letters that are equal to normal letters without their case', () => {
    // The Kelvin sign and the long s.
    expect(maskText('<ab\u{212a}\u{17f}cd>', [hide('ab\u{212a}\u{17f}cd')])).toBe(
      '<${token:secret}>',
    );
  });

  it('hides long values with texts that look encoded', () => {
    const value = 'x-'.repeat(200) + '%25&amp;%2525"%';
    for (const sent of [value, encodeURIComponent(value)]) {
      expect(maskText(`<${sent}>`, [hide(value)])).toBe('<${token:secret}>');
    }
  });

  it('hides a value in JSON that is a text in other JSON', () => {
    const values = ['pa"ss\\word1', 'line1\nline2\ttab', 'plain/slash', 'pässwörd😀', '\\\\srv\\"'];
    for (const value of values) {
      let sent = value;
      let expected = '${token:secret}';
      for (let level = 1; level <= 3; level++) {
        sent = JSON.stringify({ sent });
        expected = JSON.stringify({ sent: expected });
        expect(maskText(sent, [hide(value)])).toBe(expected);
        // With all non-ASCII characters and slashes escaped.
        const ascii = sent
          .replace(/[^\0-\x7f]/g, (char) => U + char.charCodeAt(0).toString(16).padStart(4, '0'))
          .replaceAll('/', '\\/');
        expect(maskText(ascii, [hide(value)])).toBe(expected);
      }
    }
  });

  it('hides letters and digits that are escaped', () => {
    for (const sent of [
      `${U}0054${U}0030KEN-abc`,
      `\\${U}0054\\${U}0030KEN-abc`,
      '%54%30KEN-abc',
      '&#84;0KEN&#x2d;abc',
    ]) {
      expect(maskText(`<${sent}>`, [hide('T0KEN-abc')])).toBe('<${token:secret}>');
    }
  });

  it('hides values with many parts, in every place and encoding', () => {
    for (let count = 190; count < 210; count++) {
      const value = '-'.repeat(count) + '%25abc';
      expect(maskText(value, [hide(value)])).toBe('${token:secret}');
    }
    // Fixed numbers, so an error can be repeated.
    let seed = 42;
    const random = (limit: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * limit);
    };
    const parts = [
      '%',
      '25',
      '&',
      'amp;',
      '#38;',
      '"',
      '\\',
      '/',
      "'",
      ' ',
      '+',
      'a',
      'u005c',
      'n',
      '\n',
      'é',
      '<',
      '-',
      '😀',
    ];
    const encodings: ((text: string) => string)[] = [
      (text) => text,
      encodeURIComponent,
      (text) => encodeURIComponent(encodeURIComponent(text)),
      (text) => new URLSearchParams([['a', text]]).toString().slice(2),
      (text) => JSON.stringify(text).slice(1, -1),
      (text) => JSON.stringify(JSON.stringify(text)).slice(3, -3),
    ];
    for (let round = 0; round < 300; round++) {
      const count = round % 3 === 0 ? 400 : 8;
      const value = 'k' + Array.from({ length: count }, () => parts[random(parts.length)]).join('');
      for (const encode of encodings) {
        const sent = `<${encode(value)}>`;
        expect(maskText(sent, [hide(value)])).toBe('<${token:secret}>');
        expect(maskBody('text/plain', bytes(sent), hide(value)).toString()).toBe(
          '<${token:secret}>',
        );
      }
    }
  });

  it('hides normal text of a placeholder, also in the text that it inserts', () => {
    const hidden = [
      hide('hunter22', '${pw:secret}'),
      hide('admin1', '${user:env}'),
      hide('admin1:hunter22', '${user:env}:hunter22'),
      hide('YWRtaW4xOmh1bnRlcjIy', '${user:env}:hunter22'),
    ];
    const masked = '${user:env}:${pw:secret}';
    expect(maskText('Basic ${user:env}:hunter22', hidden)).toBe('Basic ' + masked);
    expect(maskText('Basic YWRtaW4xOmh1bnRlcjIy', hidden)).toBe('Basic ' + masked);
    expect(maskText('admin1:hunter22', hidden)).toBe(masked);
    // The text of an own placeholder never comes back.
    expect(maskText('abcd', [hide('abcd', 'abcd${a:env}')])).toBe('${a:env}${a:env}');
  });

  it('hides a value without the spaces at its start and end', () => {
    expect(maskText('<T0KEN abc> < T0KEN abc\n>', [hide(' T0KEN abc\n')])).toBe(
      '<${token:secret}> <${token:secret}>',
    );
    expect(maskText('<abc>', [hide('  abc  ')])).toBe('<abc>');
  });

  it('hides the whole area of a value that overlaps with itself', () => {
    expect(maskText('<abcabcabc>', [hide('abcabc')])).toBe('<${token:secret}>');
    expect(maskText('<aaaaaaa>', [hide('aaaa')])).toBe('<${token:secret}>');
    expect(maskText('<a%62cabca%62c>', [hide('abcabc')])).toBe('<${token:secret}>');
    expect(maskText('<abcdabcd>', [hide('abcd')])).toBe('<${token:secret}${token:secret}>');
  });

  it('is fast for texts that look like the value', () => {
    const start = performance.now();
    maskText('\\'.repeat(200_000), [hide('\\'.repeat(40) + 'x')]);
    maskText('%25'.repeat(200_000) + 'x', [
      hide('%'.repeat(40) + 'xy'),
      hide('%25'.repeat(20) + 'x"'),
    ]);
    maskText('&#0000'.repeat(100_000), [hide('&'.repeat(40) + '#')]);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('maskResponse', () => {
  it('hides in response headers, status text, address and body', () => {
    const before = response('application/json', bytes('{"t":"T0KEN-abc"}'), {
      statusText: 'Hi T0KEN-abc',
      url: 'https://a.test/?t=T0KEN-abc',
      headers: [
        ['Content-Type', 'application/json'],
        ['X-Echo', 'Bearer T0KEN-abc'],
        ['X-T0KEN-abc', '1'],
      ],
    });
    const copy = structuredClone(before);
    const after = maskResponse(before, [hide('T0KEN-abc')]);
    expect(after).toEqual({
      ...before,
      statusText: 'Hi ${token:secret}',
      url: 'https://a.test/?t=${token:secret}',
      headers: [
        ['Content-Type', 'application/json'],
        ['X-Echo', 'Bearer ${token:secret}'],
        ['X-${token:secret}', '1'],
      ],
      body: after.body,
    });
    expect(Buffer.from(after.body).toString()).toBe('{"t":"${token:secret}"}');
    // The user still sees and saves the real response.
    expect(before).toEqual(copy);
  });

  it('hides in a Latin-1 body and leaves the other bytes as they are', () => {
    const type = 'text/plain; charset=iso-8859-1';
    const body = bytes('ä\x80 pässwörd ÿ', 'latin1');
    const expected = Buffer.from('ä\x80 ${token:secret} ÿ', 'latin1');
    expect(maskBody(type, body, hide('pässwörd'))).toEqual(expected);
    // Without a charset, the view reads it as Latin-1 too.
    expect(maskBody('text/plain', body, hide('pässwörd'))).toEqual(expected);
    // ASCII values too.
    expect(maskBody(type, bytes('é abcd é', 'latin1'), hide('abcd'))).toEqual(
      Buffer.from('é ${token:secret} é', 'latin1'),
    );
  });

  it.each(['utf-16', 'utf-16le'])('hides in a %s body', (charset) => {
    const body = bytes('\u{feff}ä pässwörd \u{d800} €', 'utf16le');
    const type = `application/json; charset=${charset}`;
    const expected = Buffer.from('\u{feff}ä ${tökn:secret} \u{d800} €', 'utf16le');
    expect(maskBody(type, body, hide('pässwörd', '${tökn:secret}'))).toEqual(expected);
    // An odd byte at the end stays.
    expect(
      maskBody(type, Buffer.concat([body, Buffer.of(7)]), hide('pässwörd', '${tökn:secret}')),
    ).toEqual(Buffer.concat([expected, Buffer.of(7)]));
  });

  it('hides in a UTF-16 body with the big byte first', () => {
    const big = (text: string) => Buffer.from(text, 'utf16le').swap16();
    expect(maskBody('text/plain', big('\u{feff}ä abcd €'), hide('abcd'))).toEqual(
      big('\u{feff}ä ${token:secret} €'),
    );
    expect(maskBody('text/plain; charset=utf-16be', big('ä abcd'), hide('abcd'))).toEqual(
      big('ä ${token:secret}'),
    );
  });

  it('hides in a body with a wrong or missing UTF-16 charset', () => {
    const value = hide('T0KEN-äbc', '${tökn:secret}');
    const text = '{"t":"T0KEN-äbc"} ';
    const expected = '{"t":"${tökn:secret}"} ';
    for (const type of ['application/json; charset=utf-16', 'application/json; charset=utf-16be']) {
      expect(maskBody(type, bytes(text), value).toString()).toBe(expected);
    }
    for (const type of [
      'text/plain',
      'application/json',
      'text/plain; charset=utf-8',
      'text/xml; charset=utf-16be',
    ]) {
      const little = bytes(text, 'utf16le');
      expect(maskBody(type, little, value).toString('utf16le')).toBe(expected);
      const big = Buffer.from(little).swap16();
      expect(maskBody(type, big, value).swap16().toString('utf16le')).toBe(expected);
    }
    // Both in one body, and not at an even place.
    const mixed = Buffer.concat([
      Buffer.from('abcd \0'),
      Buffer.from('abcd', 'utf16le'),
      Buffer.of(1),
    ]);
    expect(maskBody('text/plain', mixed, hide('abcd', '${a:env}'))).toEqual(
      Buffer.concat([Buffer.from('${a:env} \0'), Buffer.from('${a:env}', 'utf16le'), Buffer.of(1)]),
    );
    const odd = Buffer.concat([Buffer.from('x'), Buffer.from('abcd', 'utf16le')]);
    expect(maskBody('text/plain', odd, hide('abcd', '${a:env}'))).toEqual(
      Buffer.concat([Buffer.from('x'), Buffer.from('${a:env}', 'utf16le')]),
    );
  });

  it('hides in a body with another charset', () => {
    // "€uro" in windows-1252, "пароль" in windows-1251 and "日本語x" in Shift_JIS.
    const cases: [string, string, number[]][] = [
      ['windows-1252', '€uro', [0x80, 0x75, 0x72, 0x6f]],
      ['windows-1251', 'пароль', [0xef, 0xe0, 0xf0, 0xee, 0xeb, 0xfc]],
      ['shift_jis', '日本語x', [0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 0x78]],
    ];
    for (const [charset, value, coded] of cases) {
      expect(
        maskBody(
          `text/plain; charset="${charset}"`,
          Uint8Array.of(0xe4, ...coded, 0xe4),
          hide(value),
        ),
      ).toEqual(Buffer.from('ä${token:secret}ä', 'latin1'));
    }
  });

  it('hides non-ASCII values in UTF-8, also with a placeholder that is not ASCII', () => {
    expect(
      maskBody('application/json', bytes('ä "pässwörd😀" ä'), hide('pässwörd😀', '${tökn:secret}')),
    ).toEqual(Buffer.from('ä "${tökn:secret}" ä'));
  });

  it('hides in a text without a type, and in a text type with a NUL byte', () => {
    expect(maskBody(undefined, bytes('ä abcd'), hide('abcd')).toString()).toBe('ä ${token:secret}');
    expect(maskBody('application/json', bytes('\0abcd'), hide('abcd')).toString()).toBe(
      '\0${token:secret}',
    );
  });

  it.each([
    ['an image', 'image/png', bytes('abcd'), []],
    ['data with a NUL byte', 'application/octet-stream', bytes('\0abcd'), []],
    ['data that is not UTF-8', 'application/pdf', bytes('%PDF ÿ abcd', 'latin1'), []],
    ['a body that is still packed', 'text/plain', bytes('abcd'), [['Content-Encoding', 'zstd']]],
  ] as [string, string, Uint8Array, [string, string][]][])(
    'changes nothing in %s',
    (_, type, body, more) => {
      const before = response(type, body, { headers: [['Content-Type', type], ...more] });
      expect(maskResponse(before, [hide('abcd')]).body).toBe(body);
    },
  );

  it('hides in an SVG image', () => {
    expect(maskBody('image/svg+xml', bytes('<a>abcd</a>'), hide('abcd')).toString()).toBe(
      '<a>${token:secret}</a>',
    );
  });

  it('gives a changed body the right Content-Length', () => {
    const lengths = (body: string, length: string) =>
      maskResponse(response(undefined, bytes(body), { headers: [['content-length', length]] }), [
        hide('abcd'),
      ]).headers;
    expect(lengths('abcd', '4')).toEqual([['content-length', '15']]);
    expect(lengths('none', '4')).toEqual([['content-length', '4']]);
    // The size of the packed body: it never was the size of this one.
    expect(lengths('abcd', '30')).toEqual([['content-length', '30']]);
  });

  it('has one limit for the address, the status text and all headers', () => {
    // Each of them alone is no problem.
    const attack = '\\'.repeat(2000);
    const value = hide('\\'.repeat(40) + 'T0KEN');
    expect(maskText(attack, [value])).toBe(attack);
    const headers = Array.from({ length: 60 }, (): [string, string] => ['X-A', attack]);
    const before = response('text/plain', bytes('ok'), { headers: [...headers, ['X-B', 'ok']] });
    const after = maskResponse(before, [value]).headers;
    expect(after[0]).toEqual(['X-A', attack]);
    expect(after[59]).toEqual(['X-A', '***']);
    expect(after[60]).toEqual(['X-B', 'ok']);
  });

  it.each([
    ['utf-16le', 'text/plain; charset=utf-16'],
    ['utf-16be', 'text/plain; charset=utf-16be'],
    ['utf-8', 'text/plain; charset=utf-8'],
  ])('writes *** in the charset of the body: %s', (charset, type) => {
    const attack = Buffer.from('\\'.repeat(3_000_000), charset === 'utf-8' ? 'utf8' : 'utf16le');
    const body = charset === 'utf-16be' ? attack.swap16() : attack;
    const after = maskResponse(response(type, body), [hide('\\'.repeat(40) + 'T0KEN')]);
    expect(new TextDecoder(charset).decode(after.body)).toBe('***');
    expect(responseText(after.headers, after.body).raw).toBe('***');
    expect(isBodyReplaced(after)).toBe(true);
  });

  it('hides the Base64 text of a login that the response repeats', () => {
    const built = buildRequest(
      'GET https://a.test/\nAuthorization: Basic ${user}:${password:secret}',
      { user: 'Aladdin', password: 'open sesame' },
      undefined,
    );
    if (!built.ok) {
      throw new Error('No request');
    }
    const sent = 'Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==';
    expect(built.request.headers[0]?.[1]).toBe(sent);
    const after = maskResponse(
      response('application/json', bytes(JSON.stringify({ sent })), {
        headers: [['X-Echo', sent]],
      }),
      [hide('open sesame', '${password:secret}'), ...built.request.hiddenValues],
    );
    expect(after.headers).toEqual([['X-Echo', 'Basic ${user}:${password:secret}']]);
    expect(Buffer.from(after.body).toString()).toBe('{"sent":"Basic ${user}:${password:secret}"}');
  });
});
