// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { COPY_FORMATS, copyAs, type CopyFormat } from '../src/api/copyAs';

type Values = Record<string, string>;

function codeOf(
  format: CopyFormat,
  text: string,
  values: Values = {},
  server?: string,
  paths?: ReadonlyMap<string, string>,
): string {
  const result = copyAs(format, text, values, server, paths);
  if (!result.ok) {
    throw new Error(JSON.stringify(result.problems));
  }
  return result.code;
}

const SHELLS = ['curl', 'wget'] as const;
const JSON_TYPE = '\nContent-Type: application/json\n\n';

const EVERYTHING = [
  'POST https://a.b/carts/${id}?q=${q}',
  'Accept: application/json',
  'Authorization: Bearer ${token:secret}',
  'Content-Type: application/json',
  '',
  '{"text": "it\'s \\"${name}\\" $HOME `id` 100% \\\\",',
  ' "x": "ü€"}',
].join('\n');
const EVERYTHING_VALUES = { id: '1', q: 'a b&c', name: 'O\'Neil "x"', token: 's3cret' };

/** The other formats are in apiCopyAsLanguages.test.ts. */
const EXPECTED: Partial<Record<CopyFormat, string>> = {
  curl: [
    "curl -X POST 'https://a.b/carts/1?q=a%20b%26c' \\",
    "  -H 'Accept: application/json' \\",
    '  -H \'Authorization: Bearer \'"$token" \\',
    "  -H 'Content-Type: application/json' \\",
    '  --data-raw \'{"text": "it\'\\\'\'s \\"O\'\\\'\'Neil \\"x\\"\\" $HOME `id` 100% \\\\",',
    ' "x": "ü€"}\'',
    '',
  ].join('\n'),

  curlPowerShell: [
    '& {',
    '  $OutputEncoding = [Text.UTF8Encoding]::new($false)',
    "  function Escape($text) { $text -replace '[\"\\\\]', '\\$0' -replace '\\n', '\\n' -replace '\\r', '\\r' }",
    "  '',",
    "  ('header = \"Authorization: Bearer ' + (Escape $env:token) + '\"'),",
    '  \'data-raw = "{\\"text\\": \\"it\'\'s \\\\\\"O\'\'Neil \\\\\\"x\\\\\\"\\\\\\" $HOME `id` 100% \\\\\\\\\\",\\n \\"x\\": \\"ü€\\"}"\' |',
    "  curl.exe --config - -X POST 'https://a.b/carts/1?q=a%20b%26c' `",
    "    -H 'Accept: application/json' `",
    "    -H 'Content-Type: application/json'",
    '}',
    '',
  ].join('\n'),

  powershell: [
    '$headers = @{',
    "  'Accept' = 'application/json'",
    "  'Authorization' = 'Bearer ' + $env:token",
    '}',
    '$body = [Text.Encoding]::UTF8.GetBytes(\'{"text": "it\'\'s \\"O\'\'Neil \\"x\\"\\" $HOME `id` 100% \\\\",',
    ' "x": "ü€"}\')',
    "Invoke-WebRequest -UseBasicParsing -Uri 'https://a.b/carts/1?q=a%20b%26c' -Method POST -Headers $headers -ContentType 'application/json' -Body $body",
    '',
  ].join('\n'),

  wget: [
    "wget -O - 'https://a.b/carts/1?q=a%20b%26c' \\",
    '  --method=POST \\',
    "  --header='Accept: application/json' \\",
    '  --header=\'Authorization: Bearer \'"$token" \\',
    "  --header='Content-Type: application/json' \\",
    '  --body-data=\'{"text": "it\'\\\'\'s \\"O\'\\\'\'Neil \\"x\\"\\" $HOME `id` 100% \\\\",',
    ' "x": "ü€"}\'',
    '',
  ].join('\n'),

  fetch: [
    "const response = await fetch('https://a.b/carts/1?q=a%20b%26c', {",
    "  method: 'POST',",
    '  headers: {',
    "    'Accept': 'application/json',",
    "    'Authorization': 'Bearer ' + process.env.token,",
    "    'Content-Type': 'application/json',",
    '  },',
    '  body: \'{"text": "it\\\'s \\\\"O\\\'Neil \\\\"x\\\\"\\\\" $HOME `id` 100% \\\\\\\\",\\n "x": "ü€"}\',',
    '});',
    'console.log(response.status, await response.text());',
    '',
  ].join('\n'),

  xhr: [
    "const token = ''; // Fill in",
    '',
    'const xhr = new XMLHttpRequest();',
    "xhr.open('POST', 'https://a.b/carts/1?q=a%20b%26c');",
    "xhr.setRequestHeader('Accept', 'application/json');",
    "xhr.setRequestHeader('Authorization', 'Bearer ' + token);",
    "xhr.setRequestHeader('Content-Type', 'application/json');",
    'xhr.onload = () => console.log(xhr.status, xhr.responseText);',
    "xhr.onerror = () => console.error('The request failed.');",
    'xhr.send(\'{"text": "it\\\'s \\\\"O\\\'Neil \\\\"x\\\\"\\\\" $HOME `id` 100% \\\\\\\\",\\n "x": "ü€"}\');',
    '',
  ].join('\n'),

  nodeHttp: [
    "import { request } from 'node:https';",
    '',
    "const url = 'https://a.b/carts/1?q=a%20b%26c';",
    'const body = \'{"text": "it\\\'s \\\\"O\\\'Neil \\\\"x\\\\"\\\\" $HOME `id` 100% \\\\\\\\",\\n "x": "ü€"}\';',
    'const options = {',
    "  method: 'POST',",
    '  headers: {',
    "    'Accept': 'application/json',",
    "    'Authorization': 'Bearer ' + process.env.token,",
    "    'Content-Type': 'application/json',",
    "    'Content-Length': Buffer.byteLength(body),",
    '  },',
    '};',
    'const req = request(url, options, (res) => {',
    '  console.log(res.statusCode);',
    '  res.pipe(process.stdout);',
    '});',
    "req.on('error', console.error);",
    'req.end(body);',
    '',
  ].join('\n'),

  python: [
    'import os',
    '',
    'import requests',
    '',
    'response = requests.request(',
    "    'POST',",
    "    'https://a.b/carts/1?q=a%20b%26c',",
    '    headers={',
    "        'Accept': 'application/json',",
    "        'Authorization': 'Bearer ' + os.environ[\"token\"],",
    "        'Content-Type': 'application/json',",
    '    },',
    '    data=\'{"text": "it\\\'s \\\\"O\\\'Neil \\\\"x\\\\"\\\\" $HOME `id` 100% \\\\\\\\",\\n "x": "ü€"}\'.encode(),',
    ')',
    'print(response.status_code, response.text)',
    '',
  ].join('\n'),
};

describe('a request with everything', () => {
  it.each(COPY_FORMATS.filter((format) => EXPECTED[format] !== undefined))('%s', (format) => {
    expect(codeOf(format, EVERYTHING, EVERYTHING_VALUES)).toBe(EXPECTED[format]);
  });

  it('gives the problems of the text', () => {
    expect(copyAs('curl', 'GET a.b', {}, undefined)).toEqual({
      ok: false,
      problems: [{ line: 1, id: 'badAddress' }],
    });
  });

  it('uses the server', () => {
    expect(codeOf('curl', 'GET /x', {}, 'https://a.b/v1')).toBe("curl 'https://a.b/v1/x'\n");
  });
});

describe('secrets', () => {
  const VALUE = 'hidden:val/ue "ü"';
  const FORMS = [
    'hidden',
    'val/ue',
    encodeURIComponent(VALUE),
    encodeURIComponent('val/ue'),
    ...[VALUE, 'me:' + VALUE, VALUE + ':', 'hidden:', 'Basic ' + VALUE].map((text) =>
      Buffer.from(text).toString('base64').replace(/=+$/, ''),
    ),
  ];

  it.each(COPY_FORMATS)('%s has no value of a secret, dotenv or env placeholder', (format) => {
    for (const type of ['secret', 'dotenv', "env:'V'"]) {
      const v = '${v:' + type + '}';
      for (const text of [
        'PUT https://a.b/' + v + '?q=' + v + '\nX-A: ' + v + '\n\n' + v,
        'PUT https://a.b/' + JSON_TYPE + '{"a b":"' + v + '","c":' + v + '}',
        'PUT https://a.b/\nContent-Type: application/x-www-form-urlencoded\n\na=' + v,
        'GET https://a.b/\nAuthorization: Basic me:' + v,
        'GET https://a.b/\nAuthorization: Basic ' + v + ':',
        'GET https://a.b/\nAuthorization: Basic ' + v,
        'GET https://a.b/\nAuthorization: Bas' + v,
        'GET https://me:' + v + '@a.b/',
      ]) {
        const code = codeOf(format, text, { v: text.includes('Bas$') ? 'ic ' + VALUE : VALUE });
        for (const form of FORMS) {
          expect(code).not.toContain(form);
        }
        expect(code).toMatch(type.startsWith('env') ? /\bV\b/ : /\bv(?:_url|_json)?\b/);
      }
    }
  });

  it.each(COPY_FORMATS)('%s has no part of a base address with a login', (format) => {
    const values = { BASE: 'https://myuser:mypass@host.example/v1/' };
    for (const header of ['', '\nAuthorization: Bearer t']) {
      const code = codeOf(format, 'GET ${BASE:dotenv}/x' + header, values);
      expect(code).not.toMatch(/myuser|mypass|host\.example|v1/);
      expect(code).not.toContain(btoa('myuser:mypass'));
      expect(code).toContain('BASE must hold the address without a slash at its end.');
      const isNative = ['curl', 'curlPowerShell', 'wget', 'python', 'go', 'php'].includes(format);
      expect(code.includes('BASE must hold the address without a login.')).toBe(
        !isNative || header !== '',
      );
    }
  });

  it('names of placeholders become names of variables', () => {
    const names = (text: string): string[] =>
      [...codeOf('curl', text, {}).matchAll(/\$(\w+)/g)].map(([, name = '']) => name);
    const of = (...all: string[]): string[] =>
      names(
        'GET https://a.b\n' +
          all.map((name, i) => 'X-' + String(i) + ': ${' + name + '}').join('\n'),
      );
    expect(of('my-key.v2:secret', 'a.b:secret', 'a-b:secret', '1x:secret')).toEqual([
      'my_key_v2',
      'a_b',
      'a_b_2',
      '_1x',
    ]);
    expect(of('a.b:secret', 'a_b_2:secret', 'a-b:secret', 'a.b:secret')).toEqual([
      'a_b',
      'a_b_2',
      'a_b_3',
      'a_b',
    ]);
    // A name that needs no change comes first.
    expect(of('a-b:secret', 'a_b:secret')).toEqual(['a_b_2', 'a_b']);
    expect(of("x:env:'a-b'", 'a_b:dotenv', "y:env:'c.d'", 'c_d:env')).toEqual([
      'a_b_2',
      'a_b',
      'c_d_2',
      'c_d',
    ]);
    // Windows does not see a difference.
    expect(of('Token:secret', 'token:secret')).toEqual(['Token', 'token_2']);
    expect(of('_:secret', 'größe:secret')).toEqual(['value', 'gr__e']);
  });

  it('an env placeholder uses the name of its variable', () => {
    const text =
      "GET https://a.b\nX-A: ${API_KEY:secret}\nX-B: ${x:env:'API_KEY'}\nX-C: ${y:env:'API_KEY'}\nX-D: ${HOME:env}";
    const code = codeOf('curl', text);
    // The variable of the environment keeps its name.
    expect(code).toContain('\'X-A: \'"$API_KEY_2"');
    expect(code).toContain('\'X-B: \'"$API_KEY"');
    expect(code).toContain('\'X-C: \'"$API_KEY"');
    expect(code).toContain('\'X-D: \'"$HOME"');
  });

  it('constants of xhr never have a name of the language', () => {
    const code = codeOf('xhr', 'GET https://a.b\nX-A: ${class:secret}\nX-B: ${location:dotenv}');
    expect(code).toContain("const class_2 = ''; // Fill in\nconst location_2 = ''; // Fill in\n");
    expect(code).toContain("xhr.setRequestHeader('X-A', class_2);");
    const base = codeOf('xhr', 'GET ${top:dotenv}/x', { top: 'https://a.b/' });
    expect(base).toContain('// top_2 must hold the address without a slash at its end.\n');
    expect(base).toContain("const top_2 = '';");
  });

  it('a secret in the address or in JSON is encoded by the code', () => {
    const text = 'PUT https://a.b/${k:secret}' + JSON_TYPE + '{"a":"${k:secret}"}';
    const expected: Partial<Record<CopyFormat, string[]>> = {
      fetch: ['encodeURIComponent(process.env.k)', 'JSON.stringify(process.env.k).slice(1, -1)'],
      nodeHttp: ['encodeURIComponent(process.env.k)', 'JSON.stringify(process.env.k).slice(1, -1)'],
      xhr: ['encodeURIComponent(k)', 'JSON.stringify(k).slice(1, -1)'],
      python: [
        'quote(os.environ["k"], safe=\'\')',
        'json.dumps(os.environ["k"], ensure_ascii=False)[1:-1]',
      ],
      powershell: [
        '[uri]::EscapeDataString($env:k)',
        '((ConvertTo-Json ([string]$env:k)) -replace \'^"|"$\')',
      ],
      csharp: [
        'Uri.EscapeDataString(Environment.GetEnvironmentVariable("k"))',
        'JsonEncodedText.Encode(Environment.GetEnvironmentVariable("k")).ToString()',
      ],
      dart: ['Uri.encodeComponent(k)', "jsonEncode(k).replaceAll(RegExp(r'^\"|\"$'), '')"],
      go: [
        'strings.ReplaceAll(url.QueryEscape(os.Getenv("k")), "+", "%20")',
        'jsonText(os.Getenv("k"))',
        '\nfunc jsonText(text string) string {\n',
      ],
      java: [
        'URLEncoder.encode(System.getenv("k"), StandardCharsets.UTF_8).replace("+", "%20")',
        'json(System.getenv("k"))',
        '    static String json(String text) {\n',
      ],
      kotlin: [
        'URLEncoder.encode(k, "UTF-8").replace("+", "%20")',
        'json(k)',
        '\nfun json(text: String) =\n',
      ],
      php: ["rawurlencode(getenv('k'))", "substr(json_encode(getenv('k')), 1, -1)"],
      ruby: ["ERB::Util.url_encode(ENV.fetch('k'))", "JSON.generate(ENV.fetch('k'))[1..-2]"],
      swift: [
        '\\(urlEncode(k))',
        '\\(json(k))',
        'func urlEncode(_ text: String) -> String {\n',
        'func json(_ text: String) throws -> String {\n',
      ],
    };
    for (const format of COPY_FORMATS) {
      const code = codeOf(format, text, { k: 'x' });
      for (const part of expected[format] ?? []) {
        expect(code).toContain(part);
      }
      expect(code.includes(' must hold ')).toBe(expected[format] === undefined);
    }
  });

  it('Bash, wget and cURL for PowerShell say when the variable must hold an encoded value', () => {
    for (const format of ['curl', 'wget', 'curlPowerShell'] as const) {
      const one = codeOf(format, 'GET https://a.b/${k:secret}', { k: 'x' });
      expect(one).toMatch(/^# k must hold the value with percent encoding\.\n/);
      const two = codeOf(
        format,
        'PUT https://a.b/${k:secret}' + JSON_TYPE + '"${k:secret}"\n${k:secret}',
        {
          k: '1',
        },
      );
      expect(two).toContain('# k_url must hold the value of k with percent encoding.\n');
      expect(two).toContain('# k_json must hold the value of k with the escapes of a JSON text.\n');
    }
  });
});

describe('basic login', () => {
  const text = 'GET https://a.b/\nAuthorization: Basic ${user}:${password:secret}';

  it('uses the option of the tool', () => {
    const both = text.replace('user', 'user:secret');
    expect(codeOf('curl', both)).toContain('-u "$user:$password"');
    expect(codeOf('curl', text, { user: "o'x" })).toContain("-u 'o'\\''x:'\"$password\"");
    expect(codeOf('wget', both)).toContain(
      '--user="$user" \\\n  --password="$password" \\\n  --auth-no-challenge',
    );
    expect(codeOf('python', text, { user: 'me' })).toContain(
      'auth=(\'me\', os.environ["password"].encode()),',
    );
    expect(codeOf('python', text, { user: 'mü' })).toContain("auth=('mü'.encode(), ");
  });

  it('others write UTF-8 as Base64', () => {
    const value = (format: CopyFormat): string => codeOf(format, text, { user: 'mü' });
    const buffer = "'Basic ' + Buffer.from('mü:' + process.env.password).toString('base64')";
    expect(value('fetch')).toContain(buffer);
    expect(value('nodeHttp')).toContain(buffer);
    expect(value('xhr')).toContain(
      "'Basic ' + btoa(String.fromCharCode(...new TextEncoder().encode('mü:' + password)))",
    );
    expect(value('powershell')).toContain(
      "'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('mü:' + $env:password))",
    );
  });

  it('a login without a secret is finished', () => {
    expect(codeOf('fetch', 'GET https://me:p%40@a.b/')).toContain(
      "'Authorization': 'Basic " + btoa('me:p@') + "'",
    );
  });

  it('a login in one secret', () => {
    const one = 'GET https://a.b/\nAuthorization: Basic ${login:secret}';
    const values = { login: 'a:b' };
    expect(codeOf('curl', one, values)).toContain('-u "$login"');
    expect(codeOf('python', one, values)).toContain(
      'auth=tuple(os.environ["login"].encode().split(b\':\', 1)),',
    );
    expect(codeOf('wget', one, values)).toContain(
      "--header='Authorization: Basic '\"$(printf '%s' \"$login\" | base64 | tr -d '\\n')\"",
    );
  });

  it('says what to do when the word Basic is in the secret', () => {
    const one = 'GET https://a.b/\nAuthorization: ${auth:secret}';
    expect(codeOf('curl', one, { auth: 'Basic a:b' })).toBe(
      '# The header Authorization must hold the word Basic and the login as Base64.\n' +
        "curl 'https://a.b/' \\\n  -H 'Authorization: '\"$auth\"\n",
    );
  });
});

describe('texts of the request never end their quotes', () => {
  const inBody = (format: CopyFormat, body: string): string =>
    codeOf(format, 'POST https://a.b/\nContent-Type: text/plain\n\n${b}', { b: body });

  it('Bash and wget', () => {
    for (const [format, option] of [
      ['curl', '--data-raw '],
      ['wget', '--body-data='],
    ] as const) {
      const last = (body: string): string => inBody(format, body).split(option)[1] ?? '';
      expect(last("'; touch x; '")).toBe("''\\''; touch x; '\\'''\n");
      expect(last('`x` $(x) "; | & \\\nx')).toBe("'`x` $(x) \"; | & \\\nx'\n");
      expect(last('-o x')).toBe("'-o x'\n");
      expect(last('@/etc/passwd')).toBe("'@/etc/passwd'\n");
    }
    expect(inBody('curl', 'x')).not.toContain('--data-binary');
  });

  it('Bash gets control characters, and "!" after a line break, as escapes', () => {
    expect(inBody('curl', "a\x1b[201~'\\\n\r\t\x85!")).toContain(
      "--data-raw $'a\\x1b[201~\\x27\\\\\\n\\x0d\\x09\\xc2\\x85\\x21'\n",
    );
    expect(inBody('curl', 'a\n!x')).toContain("$'a\\n\\x21x'");
    expect(inBody('curl', 'a!x')).toContain("'a!x'");
    const nul = inBody('curl', 'a\0b');
    expect(nul).toContain('# A command cannot have a NUL character. It is left out.\n');
    expect(nul).toContain("'ab'");
  });

  it('comments of Bash and wget are harmless in zsh, where "#" is no comment', () => {
    const text =
      'GET ${B:dotenv}/${`x`;$(y):secret}?${a|b:secret}\nX-`id`: ${`x`;$(y):secret}\nX-B: ${a|b:secret}';
    for (const format of SHELLS) {
      const lines = codeOf(format, text, { B: 'https://u:p@a.b/' }).split('\n');
      const comments = lines.filter((line) => line.startsWith('#'));
      expect(comments.length).toBeGreaterThan(0);
      for (const comment of comments) {
        expect(comment).toMatch(/^# [\w .]+$/);
      }
    }
  });

  it('PowerShell doubles all single quotes', () => {
    expect(
      inBody('powershell', "a'b\u{2018}c\u{2019}d\u{201a}e\u{201b}f\u{201c}$(x)`\nx"),
    ).toContain(
      "GetBytes('a''b\u{2018}\u{2018}c\u{2019}\u{2019}d\u{201a}\u{201a}e\u{201b}\u{201b}f\u{201c}$(x)`\nx')\n",
    );
    expect(inBody('powershell', '\x1ba\r\t')).toContain(
      "GetBytes('' + [char]27 + 'a' + [char]13 + [char]9)\n",
    );
  });

  it('cURL for PowerShell writes quotes for all versions', () => {
    // Windows PowerShell puts quotes around it: there is a space outside of the quotes.
    expect(inBody('curlPowerShell', '{"a": "b\\"c"}')).toBe(
      "& {\n  $PSNativeCommandArgumentPassing = 'Legacy'\n" +
        "  curl.exe -X POST 'https://a.b/' `\n    -H 'Content-Type: text/plain' `\n" +
        '    --data-raw \'{\\"a\\": \\"b\\\\\\"c\\"}\'\n}\n',
    );
  });

  it.each(['{"a b":1}', 'a b\\', '{"x":" -o file "}'])(
    'cURL for PowerShell gets by the pipe what Windows PowerShell would split: %s',
    (body) => {
      expect(inBody('curlPowerShell', body)).toBe(
        '& {\n  $OutputEncoding = [Text.UTF8Encoding]::new($false)\n' +
          "  '',\n  'data-raw = \"" +
          body.replace(/["\\]/g, '\\$&') +
          "\"' |\n  curl.exe --config - -X POST 'https://a.b/' `\n    -H 'Content-Type: text/plain'\n}\n",
      );
    },
  );

  it('cURL for PowerShell gets variables by the pipe, with escapes', () => {
    const code = codeOf('curlPowerShell', 'GET https://a.b/\nX-A: ${t:secret}');
    expect(code).toContain("  ('header = \"X-A: ' + (Escape $env:t) + '\"') |\n");
    expect(code).toContain(
      "  function Escape($text) { $text -replace '[\"\\\\]', '\\$0' -replace '\\n', '\\n' -replace '\\r', '\\r' }\n",
    );
  });

  it('JavaScript and Python', () => {
    const body = "a'\\\n\r\t\x1b\u{2028}\u{202e}</script>";
    const text = "'a\\'\\\\\\n\\r\\t\\§001b\\§2028\\§202e".replaceAll('§', 'u');
    for (const format of ['fetch', 'xhr', 'nodeHttp'] as const) {
      expect(inBody(format, body)).toContain(text + "\\x3c/script>'");
    }
    expect(inBody('python', body)).toContain(text + "</script>'.encode()");
  });

  it('a strange method or header name is in quotes', () => {
    const text = "A'`$ https://a.b/\nX'`$: 1";
    expect(codeOf('curl', text)).toBe("curl -X 'A'\\''`$' 'https://a.b/' \\\n  -H 'X'\\''`$: 1'\n");
    expect(codeOf('wget', text)).toContain("--method='A'\\''`$'");
    expect(codeOf('powershell', text)).toContain("-CustomMethod 'A''`$'");
    expect(codeOf('curlPowerShell', text)).toContain("-X 'A''`$'");
    expect(codeOf('fetch', text)).toContain("method: 'A\\'`$'");
    expect(codeOf('python', text)).toContain("    'A\\'`$',\n");
  });
});

describe('texts that a shell or a system changes', () => {
  const inBody = (format: CopyFormat, body: string): string =>
    codeOf(format, 'POST https://a.b/\nContent-Type: text/plain\n\n${b}', { b: body });

  it.each(['^', '~'])('Bash gets a line that starts with %s as escapes', (char) => {
    const body = 'x\n' + char + 'a' + char + 'b\ny';
    for (const format of SHELLS) {
      expect(inBody(format, body)).toContain("$'x\\n" + char + 'a' + char + "b\\ny'");
      expect(inBody(format, char + 'a\nb' + char)).not.toContain("$'");
    }
  });

  it('cURL does not read brackets in a base address as a pattern', () => {
    for (const format of ['curl', 'curlPowerShell'] as const) {
      const flag = / -g(?: |\n)/;
      expect(codeOf(format, 'GET ${B:dotenv}/x', { B: 'http://a.b/{a,b}' })).toMatch(flag);
      expect(codeOf(format, 'GET https://a.b/${x:secret}', { x: '{a,b}' })).not.toMatch(flag);
    }
  });

  it('names for encoded values are not the same on Windows', () => {
    const text =
      'PUT https://a.b/${k:secret}\nX-A: ${k:secret}\nX-B: ${K_URL:secret}\nX-C: ${k_Url_2:env}';
    const code = codeOf('curl', text, { k: 'x' });
    expect(code).toContain('# k_url_3 must hold the value of k with percent encoding.\n');
  });

  it('cURL for PowerShell gets long texts by the pipe', () => {
    const isPiped = (body: string): boolean =>
      inBody('curlPowerShell', body).includes("'data-raw = ");
    expect(isPiped('x'.repeat(29_000))).toBe(false);
    expect(isPiped('x'.repeat(30_000))).toBe(true);
    // Each quote needs two characters.
    expect(isPiped('"'.repeat(16_000))).toBe(true);
    const header = '\nX-A: ' + 'a'.repeat(20_000) + '\nX-B: ' + 'b'.repeat(20_000);
    const code = codeOf('curlPowerShell', 'GET https://a.b/' + header);
    expect(code).toContain("-H 'X-A: a");
    expect(code).toContain('\'header = "X-B: b');
  });

  it('cURL for PowerShell says when a text is too long for the pipe', () => {
    const note =
      '# This text is long. Some versions of cURL refuse a line with more than 100 KB.\n';
    expect(inBody('curlPowerShell', 'x'.repeat(90_000))).not.toContain(note);
    // The escapes count too.
    expect(inBody('curlPowerShell', '"'.repeat(51_000)).startsWith(note)).toBe(true);
    expect(inBody('curlPowerShell', 'ü'.repeat(51_000)).startsWith(note)).toBe(true);
  });

  it('Bash and wget say when a text is too long', () => {
    const note = '# This text is long. Linux refuses an argument with more than 128 KB.\n';
    for (const format of SHELLS) {
      expect(inBody(format, 'x'.repeat(99_000))).not.toContain(note);
      expect(inBody(format, 'ü'.repeat(51_000)).startsWith(note)).toBe(true);
    }
  });

  it('names a variable that needs another name', () => {
    const note = 'must be set. In the request its name';
    for (const format of COPY_FORMATS) {
      const code = codeOf(
        format,
        "GET https://a.b/\nX-A: ${y:env:'a-b'}\nX-B: ${c.d:dotenv}\nX-C: ${z:env:'P(x86)'}\nX-D: ${OK:env}\nX-E: ${s-t:secret}",
      );
      expect(code).toContain('a_b ' + note + ' is a-b.\n');
      expect(code).toContain('c_d ' + note + ' is c.d.\n');
      expect(code).toContain('P_x86_ ' + note + ' has other characters.\n');
      expect(code.split(note)).toHaveLength(4);
    }
  });

  it('cURL for PowerShell gets other characters than ASCII by the pipe', () => {
    expect(inBody('curlPowerShell', 'ü')).toContain('  \'data-raw = "ü"\' |\n');
    expect(inBody('curlPowerShell', 'u')).not.toContain('--config');
  });

  it('the first line of the pipe is empty, because it can get a byte order mark', () => {
    expect(inBody('curlPowerShell', 'ü')).toContain(
      "[Text.UTF8Encoding]::new($false)\n  '',\n  'data-raw",
    );
  });
});

describe('the address', () => {
  it('is written as the URL parser reads it', () => {
    const text = "GET https://bücher.example:443/a/../ü \"'`\\x?q='#frag";
    expect(codeOf('curl', text)).toBe(
      "curl 'https://xn--bcher-kva.example/%C3%BC%20%22'\\''%60/x?q=%27'\n",
    );
  });

  it('also beside a secret', () => {
    const text = "GET https://bücher.example/ü/${x:secret}/ü?q='#frag${y:secret}";
    expect(codeOf('fetch', text, { x: 'a', y: 'b' })).toContain(
      "fetch('https://xn--bcher-kva.example/%C3%BC/' + encodeURIComponent(process.env.x) + '/%C3%BC?q=%27')",
    );
    expect(codeOf('fetch', 'GET ${B:dotenv}?ü "', { B: 'https://a.b/v1' })).toContain(
      "fetch(process.env.B + '?%C3%BC%20%22')",
    );
    expect(codeOf('fetch', 'GET ${B:dotenv}/../ü', { B: 'https://a.b/v1' })).toContain(
      "fetch(process.env.B + '/../%C3%BC')",
    );
  });

  it('cURL does not read brackets as a pattern', () => {
    expect(codeOf('curl', 'GET https://a.b/[1-3]')).toBe("curl -g 'https://a.b/[1-3]'\n");
    expect(codeOf('curlPowerShell', 'GET https://a.b/?{a,b}')).toContain('curl.exe -g ');
  });
});

describe('headers and body', () => {
  it('xhr leaves out forbidden headers and names them in a comment', () => {
    const code = codeOf(
      'xhr',
      'GET https://a.b/\nCookie: a=${c:secret}\nHost: x\nSec-A: 1\nX-A: 1',
    );
    expect(code).toMatch(
      /^\/\/ A browser does not let a script set these headers: Cookie, Host, Sec-A\n/,
    );
    expect(code.match(/setRequestHeader\('[^']+'/g)).toEqual(["setRequestHeader('X-A'"]);
    expect(code).not.toContain('const c =');
  });

  it('fetch names the headers that it or a browser does not send', () => {
    const code = codeOf('fetch', 'GET https://a.b/\nCookie: a=1\nHost: x\nX-A: 1');
    expect(code).toContain('They are left out: Host\n');
    expect(code).toContain('a browser does not: Cookie\n');
    expect(code).not.toContain("'Host'");
    expect(code).toContain("'Cookie': 'a=1'");
  });

  it('GET without a body has no body option', () => {
    for (const format of COPY_FORMATS.filter((one) => EXPECTED[one] !== undefined)) {
      const code = codeOf(format, 'GET https://a.b/');
      expect(code).not.toMatch(/data|body[ :,)]|-Body|-X|--method|Content-/i);
    }
  });

  it('a GET with a body works where the tool can do it', () => {
    const code = (format: CopyFormat): string =>
      codeOf(format, 'GET https://a.b/\nContent-Type: text/plain\n\nhello');
    expect(code('curl')).toMatch(/^curl -X GET .*--data-raw 'hello'\n$/s);
    expect(code('curlPowerShell')).toMatch(/^curl\.exe -X GET .*--data-raw 'hello'\n$/s);
    expect(code('wget')).toMatch(/--method=GET .*--body-data='hello'\n$/s);
    expect(code('nodeHttp')).toContain('req.end(body);');
    expect(code('python')).toContain("data='hello'.encode()");
    expect(code('powershell')).toMatch(/^# A body with GET needs PowerShell 7\.\n/);
    for (const format of ['fetch', 'xhr'] as const) {
      expect(code(format)).toMatch(
        /^\/\/ .* cannot send a body with GET\. The body is left out\.\n/,
      );
      expect(code(format)).not.toContain('hello');
    }
  });

  it('a HEAD request does not wait for a body', () => {
    expect(codeOf('curl', 'HEAD https://a.b/')).toBe("curl -I 'https://a.b/'\n");
    expect(codeOf('curlPowerShell', 'HEAD https://a.b/')).toBe("curl.exe -I 'https://a.b/'\n");
  });

  it('node:http uses node:https for https addresses', () => {
    expect(codeOf('nodeHttp', 'GET https://a.b/')).toContain(
      "import { request } from 'node:https';",
    );
    expect(codeOf('nodeHttp', 'GET http://a.b/')).toContain("import { request } from 'node:http';");
    expect(codeOf('nodeHttp', 'GET ${B:dotenv}/', { B: 'https://a.b' })).toContain(
      "const { request } = url.protocol === 'https:' ? https : http;",
    );
  });

  it('no tool adds the type of a form', () => {
    const code = (format: CopyFormat): string => codeOf(format, 'POST https://a.b/\n\nx');
    expect(code('curl')).toContain("-H 'Content-Type:' ");
    expect(code('curlPowerShell')).toContain("-H 'Content-Type:' ");
    expect(code('wget')).toContain("--header='Content-Type:' ");
    expect(code('powershell')).toContain("-ContentType '' ");
    expect(code('fetch')).toContain("body: new TextEncoder().encode('x')");
    expect(code('xhr')).toContain("xhr.send(new TextEncoder().encode('x'));");
  });

  it('a browser does not change the charset', () => {
    const text = 'POST https://a.b/\nContent-Type: text/plain; charset=iso-8859-1\n\nü';
    expect(codeOf('xhr', text)).toContain("xhr.send(new TextEncoder().encode('ü'));");
  });

  it('writes no length, and one header for each name', () => {
    const text =
      'GET https://a.b/\nContent-Length: 7\nX-A: 1\nx-a: ${t:secret}\nCookie: a=1\ncookie: b=2';
    expect(codeOf('curl', text)).toBe(
      "curl 'https://a.b/' \\\n  -H 'X-A: 1, '\"$t\" \\\n  -H 'Cookie: a=1; b=2'\n",
    );
  });

  it('cURL sends an empty header', () => {
    expect(codeOf('curl', 'GET https://a.b/\nX-A:')).toContain("-H 'X-A;'");
  });

  it('Windows PowerShell does not send cookies', () => {
    expect(codeOf('powershell', 'GET https://a.b/\nCookie: a=1')).toMatch(
      /^# Windows PowerShell 5\.1 does not send the header Cookie\. Use PowerShell 7\.\n/,
    );
  });
});

const FORM = 'POST https://a.b/up\nX-A: 1\nContent-Type: multipart/form-data\n\n';
const FORM_TEXT =
  FORM +
  [
    'title=${title}',
    'key=${key:secret}',
    'meta={"a":1};type=application/json',
    'photo=${photo:upload}',
    'none=${none:upload}',
  ].join('\n');
const FILE_TEXT = 'PUT https://a.b/f\nContent-Type: image/png\n\n${photo:upload}';
const UPLOAD_VALUES = { title: "it's", key: 's3cret', photo: 'cat.png', none: '' };
const PATHS = new Map([['photo', 'img/cat.png']]);
const PATHS_NOTE = 'Paths of files start at the folder of the OpenAPI file.';
const FORM_NOTE = 'This tool has no simple way to send a form with files. Use cURL or Python.';

const uploadCode = (format: CopyFormat, text: string): string =>
  codeOf(format, text, UPLOAD_VALUES, undefined, PATHS);

/** The other formats are in apiCopyAsLanguages.test.ts. */
const EXPECTED_FORM: Partial<Record<CopyFormat, string>> = {
  curl: [
    '# ' + PATHS_NOTE,
    "curl -X POST 'https://a.b/up' \\",
    "  -H 'X-A: 1' \\",
    "  --form-string 'title=it'\\''s' \\",
    '  --form-string \'key=\'"$key" \\',
    '  -F \'meta="{\\"a\\":1}";type=application/json\' \\',
    '  -F \'photo=@"img/cat.png";type=image/png\'',
    '',
  ].join('\n'),

  curlPowerShell: [
    '# ' + PATHS_NOTE,
    '& {',
    '  $OutputEncoding = [Text.UTF8Encoding]::new($false)',
    "  function Escape($text) { $text -replace '[\"\\\\]', '\\$0' -replace '\\n', '\\n' -replace '\\r', '\\r' }",
    "  '',",
    "  'form-string = \"title=it''s\"',",
    "  ('form-string = \"key=' + (Escape $env:key) + '\"'),",
    '  \'form = "meta=\\"{\\\\\\"a\\\\\\":1}\\";type=application/json"\',',
    '  \'form = "photo=@\\"img/cat.png\\";type=image/png"\' |',
    "  curl.exe --config - -X POST 'https://a.b/up' `",
    "    -H 'X-A: 1'",
    '}',
    '',
  ].join('\n'),

  powershell: [
    '# ' + PATHS_NOTE,
    '# Use PowerShell 7.',
    '$headers = @{',
    "  'X-A' = '1'",
    '}',
    '$form = [System.Net.Http.MultipartFormDataContent]::new()',
    "$part = [System.Net.Http.ByteArrayContent]::new([Text.Encoding]::UTF8.GetBytes('it''s'))",
    "[void]$part.Headers.TryAddWithoutValidation('Content-Disposition', 'form-data; name=\"title\"')",
    '$form.Add($part)',
    '$part = [System.Net.Http.ByteArrayContent]::new([Text.Encoding]::UTF8.GetBytes($env:key))',
    "[void]$part.Headers.TryAddWithoutValidation('Content-Disposition', 'form-data; name=\"key\"')",
    '$form.Add($part)',
    '$part = [System.Net.Http.ByteArrayContent]::new([Text.Encoding]::UTF8.GetBytes(\'{"a":1}\'))',
    "[void]$part.Headers.TryAddWithoutValidation('Content-Disposition', 'form-data; name=\"meta\"')",
    "[void]$part.Headers.TryAddWithoutValidation('Content-Type', 'application/json')",
    '$form.Add($part)',
    "$part = [System.Net.Http.StreamContent]::new([IO.File]::OpenRead((Convert-Path -LiteralPath 'img/cat.png')))",
    '[void]$part.Headers.TryAddWithoutValidation(\'Content-Disposition\', \'form-data; name="photo"; filename="cat.png"\')',
    "[void]$part.Headers.TryAddWithoutValidation('Content-Type', 'image/png')",
    '$form.Add($part)',
    "Invoke-WebRequest -UseBasicParsing -Uri 'https://a.b/up' -Method POST -Headers $headers -Body $form",
    '',
  ].join('\n'),

  wget: [
    '# ' + FORM_NOTE,
    "wget -O - 'https://a.b/up' \\",
    '  --method=POST \\',
    "  --header='X-A: 1'",
    '',
  ].join('\n'),

  fetch: [
    '// ' + PATHS_NOTE,
    '// A text with a type is sent as a file with the name blob.',
    "import { openAsBlob } from 'node:fs';",
    '',
    'const form = new FormData();',
    "form.append('title', 'it\\'s');",
    "form.append('key', process.env.key);",
    "form.append('meta', new Blob(['{\"a\":1}'], { type: 'application/json' }));",
    "form.append('photo', await openAsBlob('img/cat.png', { type: 'image/png' }), 'cat.png');",
    "const response = await fetch('https://a.b/up', {",
    "  method: 'POST',",
    '  headers: {',
    "    'X-A': '1',",
    '  },',
    '  body: form,',
    '});',
    'console.log(response.status, await response.text());',
    '',
  ].join('\n'),

  xhr: [
    '// ' + FORM_NOTE,
    'const xhr = new XMLHttpRequest();',
    "xhr.open('POST', 'https://a.b/up');",
    "xhr.setRequestHeader('X-A', '1');",
    'xhr.onload = () => console.log(xhr.status, xhr.responseText);',
    "xhr.onerror = () => console.error('The request failed.');",
    'xhr.send();',
    '',
  ].join('\n'),

  nodeHttp: [
    '// ' + FORM_NOTE,
    "import { request } from 'node:https';",
    '',
    "const url = 'https://a.b/up';",
    'const options = {',
    "  method: 'POST',",
    '  headers: {',
    "    'X-A': '1',",
    '  },',
    '};',
    'const req = request(url, options, (res) => {',
    '  console.log(res.statusCode);',
    '  res.pipe(process.stdout);',
    '});',
    "req.on('error', console.error);",
    'req.end();',
    '',
  ].join('\n'),

  python: [
    '# ' + PATHS_NOTE,
    'import os',
    '',
    'import requests',
    '',
    'response = requests.request(',
    "    'POST',",
    "    'https://a.b/up',",
    '    headers={',
    "        'X-A': '1',",
    '    },',
    '    files=[',
    "        ('title', (None, 'it\\'s')),",
    '        (\'key\', (None, os.environ["key"])),',
    "        ('meta', (None, '{\"a\":1}', 'application/json')),",
    "        ('photo', ('cat.png', open('img/cat.png', 'rb'), 'image/png')),",
    '    ],',
    ')',
    'print(response.status_code, response.text)',
    '',
  ].join('\n'),
};

const EXPECTED_FILE: Partial<Record<CopyFormat, string>> = {
  curl: [
    '# ' + PATHS_NOTE,
    "curl -X PUT 'https://a.b/f' \\",
    "  -H 'Content-Type: image/png' \\",
    "  --data-binary '@img/cat.png'",
    '',
  ].join('\n'),

  curlPowerShell: [
    '# ' + PATHS_NOTE,
    "curl.exe -X PUT 'https://a.b/f' `",
    "  -H 'Content-Type: image/png' `",
    "  --data-binary '@img/cat.png'",
    '',
  ].join('\n'),

  powershell: [
    '# ' + PATHS_NOTE,
    "Invoke-WebRequest -UseBasicParsing -Uri 'https://a.b/f' -Method PUT -ContentType 'image/png' -InFile 'img/cat.png'",
    '',
  ].join('\n'),

  wget: [
    '# ' + PATHS_NOTE,
    "wget -O - 'https://a.b/f' \\",
    '  --method=PUT \\',
    "  --header='Content-Type: image/png' \\",
    "  --body-file='img/cat.png'",
    '',
  ].join('\n'),

  fetch: [
    '// ' + PATHS_NOTE,
    "import { openAsBlob } from 'node:fs';",
    '',
    "const response = await fetch('https://a.b/f', {",
    "  method: 'PUT',",
    '  headers: {',
    "    'Content-Type': 'image/png',",
    '  },',
    "  body: await openAsBlob('img/cat.png'),",
    '});',
    'console.log(response.status, await response.text());',
    '',
  ].join('\n'),

  xhr: [
    '// A browser cannot read a file by its path.',
    'const xhr = new XMLHttpRequest();',
    "xhr.open('PUT', 'https://a.b/f');",
    "xhr.setRequestHeader('Content-Type', 'image/png');",
    'xhr.onload = () => console.log(xhr.status, xhr.responseText);',
    "xhr.onerror = () => console.error('The request failed.');",
    'xhr.send();',
    '',
  ].join('\n'),

  nodeHttp: [
    '// ' + PATHS_NOTE,
    "import { readFileSync } from 'node:fs';",
    "import { request } from 'node:https';",
    '',
    "const url = 'https://a.b/f';",
    "const body = readFileSync('img/cat.png');",
    'const options = {',
    "  method: 'PUT',",
    '  headers: {',
    "    'Content-Type': 'image/png',",
    "    'Content-Length': Buffer.byteLength(body),",
    '  },',
    '};',
    'const req = request(url, options, (res) => {',
    '  console.log(res.statusCode);',
    '  res.pipe(process.stdout);',
    '});',
    "req.on('error', console.error);",
    'req.end(body);',
    '',
  ].join('\n'),

  python: [
    '# ' + PATHS_NOTE,
    'import requests',
    '',
    'response = requests.request(',
    "    'PUT',",
    "    'https://a.b/f',",
    '    headers={',
    "        'Content-Type': 'image/png',",
    '    },',
    "    data=open('img/cat.png', 'rb'),",
    ')',
    'print(response.status_code, response.text)',
    '',
  ].join('\n'),
};

describe('forms and files', () => {
  const formats = COPY_FORMATS.filter((format) => EXPECTED_FORM[format] !== undefined);
  const one = (format: CopyFormat, line: string, values: Values = {}, path = 'a.png'): string =>
    codeOf(
      format,
      FORM + line,
      { f: path.replace(/.*\//s, ''), ...values },
      undefined,
      new Map([['f', path]]),
    );
  const file = (format: CopyFormat, path: string): string =>
    codeOf(
      format,
      'PUT https://a.b/\n\n${f:upload}',
      { f: 'x' },
      undefined,
      new Map([['f', path]]),
    );

  it.each(formats)('%s writes a form', (format) => {
    expect(uploadCode(format, FORM_TEXT)).toBe(EXPECTED_FORM[format]);
  });

  it.each(formats)('%s writes a file as body', (format) => {
    expect(uploadCode(format, FILE_TEXT)).toBe(EXPECTED_FILE[format]);
  });

  it.each(COPY_FORMATS)('%s has no value of a secret in a form', (format) => {
    for (const type of ['secret', 'dotenv', "env:'V'"]) {
      const v = '${v:' + type + '}';
      const text =
        FORM +
        'a=' +
        v +
        '\nb=x' +
        v +
        ';type=text/plain\nc={"d":"' +
        v +
        '"};type=application/json';
      const code = codeOf(format, text, { v: 'hidden "ü' });
      expect(code).not.toContain('hidden');
      expect(code).not.toMatch(/undefined|object Object/);
    }
  });

  it.each(COPY_FORMATS)('%s sends nothing for fields without a file', (format) => {
    const empty = codeOf(format, FORM + 'f=${f:upload}', { f: '' });
    expect(empty).toBe(codeOf(format, FORM.trimEnd()));
    expect(codeOf(format, 'PUT https://a.b/\n\n${f:upload}', { f: '' })).toBe(
      codeOf(format, 'PUT https://a.b/'),
    );
  });

  it('two variables of a form have two names', () => {
    const code = codeOf('curl', FORM + 'a=${a-b:secret}\nb=${a.b:secret}');
    expect(code).toContain('--form-string \'a=\'"$a_b"');
    expect(code).toContain('--form-string \'b=\'"$a_b_2"');
  });

  it('cURL never reads a text value as a file or an option', () => {
    for (const value of ['@/etc/passwd', '<x', '(', '"a";type=text/html', 'a;filename=b,c\\']) {
      expect(one('curl', 'm=${v}', { v: value })).toContain("  --form-string 'm=" + value + "'\n");
      const quoted = value.replace(/["\\]/g, '\\$&');
      expect(one('curl', 'm=${v};type=text/plain', { v: value })).toContain(
        '  -F \'m="' + quoted + '";type=text/plain\'\n',
      );
    }
    // A config file needs its own escapes.
    expect(one('curlPowerShell', 'm=${v};type=text/plain', { v: '@"ü' })).toContain(
      '\'form = "m=\\"@\\\\\\"ü\\";type=text/plain"\' |\n',
    );
    expect(one('curlPowerShell', 'm=${v}', { v: '@ü' })).toContain('\'form-string = "m=@ü"\' |\n');
  });

  /** The names of the parts in the pipe and on the command line of cURL for PowerShell. */
  const places = (code: string): { piped: string[]; args: string[] } => {
    const names = (pattern: RegExp): string[] =>
      [...code.matchAll(pattern)].map(([, name = '']) => name);
    return {
      piped: names(/form(?:-string)? = "(\w+)=/g),
      args: names(/(?:-F|--form-string) '(\w+)=/g),
    };
  };

  it.each([
    ['a file with a space', 'key=1\npolicy=2\nfile=${f:upload}', 'img/my cat.png'],
    ['a secret between two texts', 'key=1\npolicy=${s:secret}\nfile=3', 'a.png'],
    ['a long text', 'key=1\npolicy=${long}\nfile=${f:upload}', 'a.png'],
    ['other characters than ASCII', 'key=1\npolicy=2\nfile=ü', 'a.png'],
  ])('cURL for PowerShell keeps the order of the parts: %s', (_, lines, path) => {
    const code = one('curlPowerShell', lines, { long: 'x'.repeat(30_000) }, path);
    expect(places(code)).toEqual({ piped: ['key', 'policy', 'file'], args: [] });
    // The other options stay on the command line.
    expect(code).toContain("-H 'X-A: 1'\n");
  });

  it('cURL for PowerShell keeps the order of two parts with the same name', () => {
    const code = one('curlPowerShell', 'tag=1\ntag=ü\ntag=3');
    expect([...code.matchAll(/form-string = "tag=(.)"/g)].map(([, value]) => value)).toEqual([
      '1',
      'ü',
      '3',
    ]);
    expect(places(code).args).toEqual([]);
  });

  it('cURL for PowerShell writes a simple form on the command line', () => {
    const code = one('curlPowerShell', 'key=1\nfile=${f:upload}');
    expect(places(code)).toEqual({ piped: [], args: ['key', 'file'] });
  });

  it('fetch says when it changes the line breaks of a text', () => {
    const note = '// fetch sends line breaks in a form as CR LF.\n';
    expect(one('fetch', 'm=${v}', { v: 'a\nb' })).toContain(note);
    expect(one('fetch', 'm=${v}', { v: 'ab' })).not.toContain(note);
    // A Blob keeps them, and the value of a secret is not known.
    expect(one('fetch', 'm=${v};type=text/plain', { v: 'a\nb' })).not.toContain(note);
    expect(one('fetch', 'm=${k:secret}', { k: 'a\nb' })).not.toContain(note);
  });

  it('cURL cannot end the quotes of a value with a secret', () => {
    const line = 'm=x${k:secret}y;type=text/plain';
    expect(one('curl', line)).toContain(
      "  -F 'm=\"x'\"$(printf '%s' \"$k\" | sed 's/[\\\\\"]/\\\\&/g')\"'y\";type=text/plain'\n",
    );
    expect(one('curlPowerShell', line)).toContain(
      "  ('form = \"m=\\\"x' + (Escape ($env:k -replace '[\"\\\\]', '\\$0')) + 'y\\\";type=text/plain\"') |\n",
    );
  });

  it('cURL gets the encoded value of a secret in a JSON part', () => {
    const line = 'm={"a":"${k:secret}"};type=application/json';
    for (const format of ['curl', 'curlPowerShell'] as const) {
      expect(one(format, line)).toContain(
        '# k must hold the value with the escapes of a JSON text.\n',
      );
    }
    expect(one('fetch', line)).toContain('JSON.stringify(process.env.k).slice(1, -1)');
  });

  it('cURL reads a file name with special characters as one file', () => {
    const path = 'a",b;type=x\\\'$(id)`.png';
    expect(one('curl', 'f=${f:upload}', {}, path)).toContain(
      "  -F 'f=@\"a\\\",b;type=x\\\\'\\''$(id)`.png\";type=image/png'\n",
    );
    expect(file('curl', path)).toContain("  --data-binary '@a\",b;type=x\\'\\''$(id)`.png'\n");
    expect(file('wget', path)).toContain("  --body-file='a\",b;type=x\\'\\''$(id)`.png'\n");
  });

  it('a path is never the standard input, an option or another address', () => {
    const expected = {
      '-': './-',
      '-o x': './-o x',
      '~/x': './~/x',
      '@x': './@x',
      '|id': './|id',
      'data:,x': './data:,x',
      'a:b/x': './a:b/x',
      'ü.png': 'ü.png',
      '../a.png': '../a.png',
      '/a:b/x': '/a:b/x',
      'D:/x.png': 'D:/x.png',
    };
    for (const [path, written] of Object.entries(expected)) {
      expect(file('curl', path)).toContain("--data-binary '@" + written + "'\n");
      expect(one('curl', 'f=${f:upload}', {}, path)).toContain('=@"' + written + '";');
      expect(file('php', path)).toContain("file_get_contents('" + written + "')");
      expect(file('ruby', path)).toContain("File.binread('" + written + "')");
    }
  });

  it('PowerShell reads no pattern in a path', () => {
    expect(file('powershell', 'a[1].png')).toContain(
      "-ContentType '' -Body ([IO.File]::ReadAllBytes((Convert-Path -LiteralPath 'a[1].png')))\n",
    );
    expect(one('powershell', 'f=${f:upload}', {}, 'a[1].png')).toContain(
      "(Convert-Path -LiteralPath 'a[1].png')",
    );
  });

  it('PowerShell writes other characters than ASCII in a name as UTF-8', () => {
    expect(one('powershell', 'ü=1')).toContain(
      '[Text.Encoding]::GetEncoding(28591).GetString([Text.Encoding]::UTF8.GetBytes(\'form-data; name="ü"\'))',
    );
  });

  it('a name cannot end its quotes', () => {
    const line = 'a"\'$(id)`;@<=1';
    expect(one('curl', line)).toContain("--form-string 'a\"'\\''$(id)`;@<=1'\n");
    expect(one('powershell', line)).toContain("'form-data; name=\"a%22''$(id)`;@<\"'");
    expect(one('fetch', line)).toContain("form.append('a\"\\'$(id)`;@<', '1');");
    expect(one('python', line)).toContain("('a\"\\'$(id)`;@<', (None, '1')),");
    expect(one('curl', 'a\x1b\0b=1')).toContain("--form-string $'a\\x1bb=1'\n");
  });

  it('a value with line breaks stays in its quotes', () => {
    const values = { v: "a'\n;id" };
    expect(one('curl', 'm=${v}', values)).toContain("--form-string 'm=a'\\''\n;id'\n");
    expect(one('fetch', 'm=${v}', values)).toContain("form.append('m', 'a\\'\\n;id');");
    expect(one('python', 'm=${v}', values)).toContain("(None, 'a\\'\\n;id')");
  });

  it('cURL sends no type of a form with a file as body', () => {
    expect(file('curl', 'a')).toContain("-H 'Content-Type:' ");
    expect(file('curlPowerShell', 'a')).toContain("-H 'Content-Type:' ");
    expect(file('wget', 'a')).toContain("--header='Content-Type:' ");
    expect(one('curl', 'a=1')).not.toContain('Content-Type');
  });

  it.each(['', ' \n', 'f=${none:upload}'])(
    'keeps the written type for the empty form %j',
    (body) => {
      for (const format of ['curl', 'fetch', 'python'] as const) {
        expect(uploadCode(format, FORM + body)).toContain('multipart/form-data');
      }
    },
  );

  it('fetch leaves out a form with GET', () => {
    const code = codeOf('fetch', FORM.replace('POST', 'GET') + 'f=${f:upload}', { f: 'a.png' });
    expect(code).toMatch(
      /^\/\/ fetch cannot send a body with GET\. The body is left out\.\nconst r/,
    );
    expect(code).not.toContain('a.png');
  });
});
