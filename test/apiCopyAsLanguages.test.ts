// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { COPY_FORMATS, COPY_GROUPS, copyAs, type CopyFormat } from '../src/api/copyAs';
import { csharpText } from '../src/api/copyAs/csharp';
import { dartText } from '../src/api/copyAs/dart';
import { goText } from '../src/api/copyAs/go';
import { javaText } from '../src/api/copyAs/java';
import { kotlinText } from '../src/api/copyAs/kotlin';
import { phpText } from '../src/api/copyAs/php';
import { rubyText } from '../src/api/copyAs/ruby';
import { swiftText } from '../src/api/copyAs/swift';

const LANGUAGES = ['csharp', 'dart', 'go', 'java', 'kotlin', 'php', 'ruby', 'swift'] as const;
type Language = (typeof LANGUAGES)[number];

function codeOf(format: CopyFormat, text: string, values: Record<string, string> = {}): string {
  const result = copyAs(format, text, values, undefined);
  if (!result.ok) {
    throw new Error(JSON.stringify(result.problems));
  }
  return result.code;
}

const inBody = (format: CopyFormat, body: string): string =>
  codeOf(format, 'POST https://a.b/\nContent-Type: text/plain\n\n${b}', { b: body });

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

const EXPECTED: Record<Language, string> = {
  csharp: [
    'using System;',
    'using System.Net.Http;',
    'using System.Text;',
    '',
    'using var client = new HttpClient();',
    'using var request = new HttpRequestMessage(HttpMethod.Post, "https://a.b/carts/1?q=a%20b%26c");',
    'request.Headers.TryAddWithoutValidation("Accept", "application/json");',
    'request.Headers.TryAddWithoutValidation("Authorization", "Bearer " + Environment.GetEnvironmentVariable("token"));',
    'request.Content = new ByteArrayContent(Encoding.UTF8.GetBytes("{\\"text\\": \\"it\'s \\\\\\"O\'Neil \\\\\\"x\\\\\\"\\\\\\" $HOME `id` 100% \\\\\\\\\\",\\n \\"x\\": \\"ü€\\"}"));',
    'request.Content.Headers.TryAddWithoutValidation("Content-Type", "application/json");',
    'using var response = await client.SendAsync(request);',
    'Console.WriteLine((int)response.StatusCode);',
    'Console.WriteLine(await response.Content.ReadAsStringAsync());',
    '',
  ].join('\n'),

  dart: [
    "import 'dart:convert';",
    '',
    "import 'package:http/http.dart' as http;",
    '',
    "const token = ''; // Fill in",
    '',
    'Future<void> main() async {',
    "  final request = http.Request('POST', Uri.parse('https://a.b/carts/1?q=a%20b%26c'))",
    '    ..headers.addAll({',
    "      'Accept': 'application/json',",
    "      'Authorization': 'Bearer ' + token,",
    "      'Content-Type': 'application/json',",
    '    })',
    '    ..bodyBytes = utf8.encode(\'{"text": "it\\\'s \\\\"O\\\'Neil \\\\"x\\\\"\\\\" \\$HOME `id` 100% \\\\\\\\",\\n "x": "ü€"}\');',
    '  final response = await http.Response.fromStream(await request.send());',
    '  print(response.statusCode);',
    '  print(response.body);',
    '}',
    '',
  ].join('\n'),

  go: [
    'package main',
    '',
    'import (',
    '\t"fmt"',
    '\t"io"',
    '\t"net/http"',
    '\t"os"',
    '\t"strings"',
    ')',
    '',
    'func main() {',
    '\treq, err := http.NewRequest("POST", "https://a.b/carts/1?q=a%20b%26c", strings.NewReader("{\\"text\\": \\"it\'s \\\\\\"O\'Neil \\\\\\"x\\\\\\"\\\\\\" $HOME `id` 100% \\\\\\\\\\",\\n \\"x\\": \\"ü€\\"}"))',
    '\tif err != nil {',
    '\t\tpanic(err)',
    '\t}',
    '\treq.Header.Set("Accept", "application/json")',
    '\treq.Header.Set("Authorization", "Bearer " + os.Getenv("token"))',
    '\treq.Header.Set("Content-Type", "application/json")',
    '\tres, err := http.DefaultClient.Do(req)',
    '\tif err != nil {',
    '\t\tpanic(err)',
    '\t}',
    '\tdefer res.Body.Close()',
    '\tdata, err := io.ReadAll(res.Body)',
    '\tif err != nil {',
    '\t\tpanic(err)',
    '\t}',
    '\tfmt.Println(res.StatusCode, string(data))',
    '}',
    '',
  ].join('\n'),

  java: [
    '// A secret in a header must be ASCII. HttpClient sends a question mark for other characters.',
    'import java.net.URI;',
    'import java.net.http.HttpClient;',
    'import java.net.http.HttpRequest;',
    'import java.net.http.HttpResponse;',
    '',
    'public class Main {',
    '    public static void main(String[] args) throws Exception {',
    '        HttpRequest request = HttpRequest.newBuilder(URI.create("https://a.b/carts/1?q=a%20b%26c"))',
    '            .method("POST", HttpRequest.BodyPublishers.ofString("{\\"text\\": \\"it\'s \\\\\\"O\'Neil \\\\\\"x\\\\\\"\\\\\\" $HOME `id` 100% \\\\\\\\\\",\\n \\"x\\": \\"ü€\\"}"))',
    '            .header("Accept", "application/json")',
    '            .header("Authorization", "Bearer " + System.getenv("token"))',
    '            .header("Content-Type", "application/json")',
    '            .build();',
    '        HttpResponse<String> response = HttpClient.newHttpClient()',
    '            .send(request, HttpResponse.BodyHandlers.ofString());',
    '        System.out.println(response.statusCode());',
    '        System.out.println(response.body());',
    '    }',
    '}',
    '',
  ].join('\n'),

  kotlin: [
    'import okhttp3.OkHttpClient',
    'import okhttp3.Request',
    'import okhttp3.RequestBody.Companion.toRequestBody',
    '',
    'val token = "" // Fill in',
    '',
    'fun main() {',
    '    val request = Request.Builder()',
    '        .url("https://a.b/carts/1?q=a%20b%26c")',
    '        .method("POST", "{\\"text\\": \\"it\'s \\\\\\"O\'Neil \\\\\\"x\\\\\\"\\\\\\" \\$HOME `id` 100% \\\\\\\\\\",\\n \\"x\\": \\"ü€\\"}".toByteArray().toRequestBody())',
    '        .header("Accept", "application/json")',
    '        .header("Authorization", "Bearer " + token)',
    '        .header("Content-Type", "application/json")',
    '        .build()',
    '    OkHttpClient().newCall(request).execute().use { response ->',
    '        println(response.code)',
    '        println(response.body.string())',
    '    }',
    '}',
    '',
  ].join('\n'),

  php: [
    '<?php',
    '',
    "$curl = curl_init('https://a.b/carts/1?q=a%20b%26c');",
    'curl_setopt_array($curl, [',
    "    CURLOPT_CUSTOMREQUEST => 'POST',",
    '    CURLOPT_HTTPHEADER => [',
    "        'Accept: application/json',",
    "        'Authorization: Bearer ' . getenv('token'),",
    "        'Content-Type: application/json',",
    '    ],',
    '    CURLOPT_POSTFIELDS => "{\\"text\\": \\"it\'s \\\\\\"O\'Neil \\\\\\"x\\\\\\"\\\\\\" \\$HOME `id` 100% \\\\\\\\\\",\\n \\"x\\": \\"ü€\\"}",',
    '    CURLOPT_RETURNTRANSFER => true,',
    ']);',
    '$response = curl_exec($curl);',
    'if ($response === false) {',
    '    throw new Exception(curl_error($curl));',
    '}',
    'echo curl_getinfo($curl, CURLINFO_RESPONSE_CODE), "\\n", $response, "\\n";',
    '',
  ].join('\n'),

  ruby: [
    "require 'net/http'",
    '',
    "uri = URI('https://a.b/carts/1?q=a%20b%26c')",
    'request = Net::HTTP::Post.new(uri)',
    "request['Accept'] = 'application/json'",
    "request['Authorization'] = 'Bearer ' + ENV.fetch('token')",
    "request['Content-Type'] = 'application/json'",
    'request.body = "{\\"text\\": \\"it\'s \\\\\\"O\'Neil \\\\\\"x\\\\\\"\\\\\\" $HOME `id` 100% \\\\\\\\\\",\\n \\"x\\": \\"ü€\\"}"',
    "response = Net::HTTP.start(uri.hostname, uri.port, use_ssl: uri.scheme == 'https') do |http|",
    '  http.request(request)',
    'end',
    'puts response.code, response.body',
    '',
  ].join('\n'),

  swift: [
    'import Foundation',
    '#if canImport(FoundationNetworking)',
    'import FoundationNetworking',
    '#endif',
    '',
    'let token = "" // Fill in',
    '',
    'var request = URLRequest(url: URL(string: "https://a.b/carts/1?q=a%20b%26c")!)',
    'request.httpMethod = "POST"',
    'request.setValue("application/json", forHTTPHeaderField: "Accept")',
    'request.setValue("Bearer \\(token)", forHTTPHeaderField: "Authorization")',
    'request.setValue("application/json", forHTTPHeaderField: "Content-Type")',
    'request.httpBody = Data("{\\"text\\": \\"it\'s \\\\\\"O\'Neil \\\\\\"x\\\\\\"\\\\\\" $HOME `id` 100% \\\\\\\\\\",\\n \\"x\\": \\"ü€\\"}".utf8)',
    'let (data, response) = try await URLSession.shared.data(for: request)',
    'print((response as? HTTPURLResponse)?.statusCode ?? 0)',
    'print(String(decoding: data, as: UTF8.self))',
    '',
  ].join('\n'),
};

describe('a request with everything', () => {
  it.each(LANGUAGES)('%s', (format) => {
    expect(codeOf(format, EVERYTHING, EVERYTHING_VALUES)).toBe(EXPECTED[format]);
  });
});

describe('the groups of the menu', () => {
  it('have every format exactly once', () => {
    const all = COPY_GROUPS.flatMap(({ formats }) => formats);
    expect(all.toSorted()).toEqual([...COPY_FORMATS].toSorted());
    expect(new Set(all).size).toBe(all.length);
  });

  it('are in the order of the spec', () => {
    expect(COPY_GROUPS).toEqual([
      { id: 'shell', formats: ['curl', 'curlPowerShell', 'powershell', 'wget'] },
      { id: 'javascript', formats: ['fetch', 'xhr', 'nodeHttp'] },
      {
        id: 'other',
        formats: ['csharp', 'dart', 'go', 'java', 'kotlin', 'php', 'python', 'ruby', 'swift'],
      },
    ]);
  });
});

describe('texts', () => {
  const WRITERS: Record<Language, (text: string) => string> = {
    csharp: csharpText,
    dart: dartText,
    go: goText,
    java: javaText,
    kotlin: kotlinText,
    php: phpText,
    ruby: rubyText,
    swift: swiftText,
  };

  it.each([
    ['csharp', '"\'\\"\\\\"'],
    ['dart', "'\\'\"\\\\'"],
    ['go', '"\'\\"\\\\"'],
    ['java', '"\'\\"\\\\"'],
    ['kotlin', '"\'\\"\\\\"'],
    ['php', "'\\'\"\\\\'"],
    ['ruby', "'\\'\"\\\\'"],
    ['swift', '"\'\\"\\\\"'],
  ] as const)('%s writes quotes and "\\"', (format, expected) => {
    expect(WRITERS[format]('\'"\\')).toBe(expected);
  });

  it('the signs for code in a text have no meaning', () => {
    const text = '$a ${b} #{c} \\(d) {e} %s';
    expect(csharpText(text)).toBe('"$a ${b} #{c} \\\\(d) {e} %s"');
    expect(goText(text)).toBe('"$a ${b} #{c} \\\\(d) {e} %s"');
    expect(javaText(text)).toBe('"$a ${b} #{c} \\\\(d) {e} %s"');
    expect(swiftText(text)).toBe('"$a ${b} #{c} \\\\(d) {e} %s"');
    expect(dartText(text)).toBe("'\\$a \\${b} #{c} \\\\(d) {e} %s'");
    expect(kotlinText(text)).toBe('"\\$a \\${b} #{c} \\\\(d) {e} %s"');
    expect(phpText(text)).toBe("'$a ${b} #{c} \\\\(d) {e} %s'");
    expect(rubyText(text)).toBe("'$a ${b} #{c} \\\\(d) {e} %s'");
    // Double quotes are needed for the line break.
    expect(phpText('{$a} ${b}\n')).toBe('"{\\$a} \\${b}\\n"');
    expect(rubyText('#{a} #$b #@c\n')).toBe('"\\#{a} \\#$b \\#@c\\n"');
  });

  it('line breaks and control characters are escapes', () => {
    const text = '\n\r\t\0\x1b\x7f\x85\u{2028}\u{202e}\u{feff}1';
    const four = '\\n\\r\\t\\u0000\\u001b\\u007f\\u0085\\u2028\\u202e\\ufeff1';
    const braces = '\\n\\r\\t\\u{0}\\u{1b}\\u{7f}\\u{85}\\u{2028}\\u{202e}\\u{feff}1';
    expect(csharpText(text)).toBe('"' + four + '"');
    expect(goText(text)).toBe('"' + four + '"');
    expect(kotlinText(text)).toBe('"' + four + '"');
    expect(rubyText(text)).toBe('"' + four + '"');
    expect(dartText(text)).toBe("'" + braces + "'");
    expect(phpText(text)).toBe('"' + braces + '"');
    expect(swiftText(text)).toBe('"' + braces + '"');
    // Java reads an escape with "u" before it looks for quotes and line breaks.
    expect(javaText(text)).toBe('"\\n\\r\\t\\000\\033\\177\\205\\u2028\\u202e\\ufeff1"');
  });

  it.each(LANGUAGES)('%s keeps other characters as they are', (format) => {
    const text = 'ü€😀\u{2018}\u{2019}\u{201c}\u{10ffff}';
    expect(WRITERS[format](text).slice(1, -1)).toBe(text);
    expect(WRITERS[format]('')).toMatch(/^(?:''|"")$/);
  });

  it.each(LANGUAGES)('%s never has a line break or a quote of the request in a text', (format) => {
    const parts = ["'", '"', '\\', '\n', '\r', '$', '#', '{', '(', '\u{2028}', '\u{2019}', 'a'];
    for (const a of parts) {
      for (const b of parts) {
        for (const c of parts) {
          const code = WRITERS[format](a + b + c);
          const quote = code.charAt(0);
          const inner = code.slice(1, -1);
          expect(code.at(-1)).toBe(quote);
          expect(inner).not.toMatch(/[\n\r\u{2028}]/u);
          expect(inner.replace(/\\[^]/g, '')).not.toContain(quote);
          expect(inner.replace(/\\[^]/g, '')).not.toContain('\\');
          if (format === 'dart' || format === 'kotlin' || (format === 'php' && quote === '"')) {
            expect(inner.replace(/\\[^]/g, '')).not.toContain('$');
          }
          if (format === 'ruby' && quote === '"') {
            expect(inner.replace(/\\[^]/g, '')).not.toContain('#');
          }
        }
      }
    }
  });

  it('Java gets a long text in pieces, because a constant has a limit', () => {
    expect(javaText('x'.repeat(10_000))).toBe('"' + 'x'.repeat(10_000) + '"');
    expect(javaText('😀'.repeat(10_001))).toBe(
      'String.join("", "' + '😀'.repeat(10_000) + '", "😀")',
    );
  });

  it.each(LANGUAGES)('%s writes methods and names of headers as texts', (format) => {
    const code = codeOf(format, "A'`$ https://a.b/\nX'`$: 1");
    expect(code).toContain(WRITERS[format]("A'`$"));
    expect(code).toContain(WRITERS[format](format === 'php' ? "X'`$: 1" : "X'`$"));
  });
});

describe('secrets', () => {
  const BEARER = 'GET https://a.b/\nAuthorization: Bearer ${class:secret}';

  it('come from the environment, or are empty constants', () => {
    expect(codeOf('csharp', BEARER)).toContain('Environment.GetEnvironmentVariable("class")');
    expect(codeOf('go', BEARER)).toContain('os.Getenv("class")');
    expect(codeOf('java', BEARER)).toContain('System.getenv("class")');
    expect(codeOf('php', BEARER)).toContain("getenv('class')");
    expect(codeOf('ruby', BEARER)).toContain("ENV.fetch('class')");
    // "class" is a word of these languages.
    expect(codeOf('dart', BEARER)).toContain("\nconst class_2 = ''; // Fill in\n");
    expect(codeOf('kotlin', BEARER)).toContain('\nval class_2 = "" // Fill in\n');
    expect(codeOf('swift', BEARER)).toContain('\nlet class_2 = "" // Fill in\n');
    expect(codeOf('swift', BEARER)).toContain('"Bearer \\(class_2)"');
  });

  it('constants never differ only in capital letters, because Kotlin cannot compile them', () => {
    const code = codeOf(
      'kotlin',
      'GET https://a.b/\nX-A: ${Request:secret}\nX-B: ${request:secret}',
    );
    expect(code).toContain('val Request_2_2 = "" // Fill in\nval request_2 = "" // Fill in\n');
  });
});

describe('basic login', () => {
  const login = (format: CopyFormat, value: string, values: Record<string, string>): string =>
    codeOf(format, 'GET https://a.b/\nAuthorization: Basic ' + value, values);
  const TWO = '${user}:${password:secret}';

  it('uses the way of the library', () => {
    const values = { user: 'mü' };
    expect(login('go', TWO, values)).toContain('req.SetBasicAuth("mü", os.Getenv("password"))');
    expect(login('kotlin', TWO, values)).toContain(
      'Credentials.basic("mü", password, Charsets.UTF_8)',
    );
    expect(login('php', TWO, values)).toContain("CURLOPT_USERPWD => 'mü:' . getenv('password')");
    expect(login('ruby', TWO, values)).toContain("request.basic_auth('mü', ENV.fetch('password'))");
  });

  it('others write UTF-8 as Base64', () => {
    const values = { user: 'mü' };
    expect(login('csharp', TWO, values)).toContain(
      '"Basic " + Convert.ToBase64String(Encoding.UTF8.GetBytes("mü:" + Environment.GetEnvironmentVariable("password")))',
    );
    expect(login('dart', TWO, values)).toContain(
      "'Basic ' + base64Encode(utf8.encode('mü:' + password))",
    );
    expect(login('java', TWO, values)).toContain(
      '"Basic " + Base64.getEncoder().encodeToString(("mü:" + System.getenv("password")).getBytes(StandardCharsets.UTF_8))',
    );
    expect(login('swift', TWO, values)).toContain(
      '"Basic " + Data("mü:\\(password)".utf8).base64EncodedString()',
    );
  });

  it('a login in one secret', () => {
    const one = '${login:secret}';
    const values = { login: 'a:b' };
    expect(login('go', one, values)).toContain('[]byte(os.Getenv("login"))');
    expect(login('kotlin', one, values)).toContain(
      'Credentials.basic(login.substringBefore(":"), login.substringAfter(":"), Charsets.UTF_8)',
    );
    expect(login('php', one, values)).toContain("CURLOPT_USERPWD => getenv('login')");
    expect(login('ruby', one, values)).toContain(
      "request.basic_auth(*ENV.fetch('login').split(':', 2))",
    );
  });

  it('a login without a secret is finished', () => {
    for (const format of ['csharp', 'dart', 'java', 'swift'] as const) {
      expect(login(format, 'me:p@', {})).toContain('Basic ' + btoa('me:p@'));
    }
  });
});

describe('headers', () => {
  it('leaves out headers that the library refuses, and names them in a comment', () => {
    const text =
      'GET https://a.b/\nHost: h.example\nContent-Length: 7\nConnection: close\nExpect: x\nReferer: http://r.example/\nX-A: 1';
    const java = codeOf('java', text);
    expect(java).toMatch(
      /^\/\/ HttpClient cannot send these headers\. They are left out: Host, Connection, Expect\n/,
    );
    expect(java).toContain('// Old versions of Java 11 refuse these headers: Referer\n');
    expect(java.match(/\.header\("[^"]+"/g)).toEqual(['.header("Referer"', '.header("X-A"']);
    const swift = codeOf('swift', text);
    expect(swift).toContain('They are left out: Connection\n');
    expect(swift).not.toContain('"Connection"');
    for (const format of LANGUAGES) {
      expect(codeOf(format, text)).not.toMatch(/content-length/i);
    }
  });

  it('Go has its own place for Host', () => {
    const code = codeOf('go', 'GET https://a.b/\nHost: h.example');
    expect(code).toContain('\treq.Host = "h.example"\n');
    expect(code).not.toContain('"Host"');
  });

  it('C# puts Content-Type to the content, and other headers to the request', () => {
    const code = codeOf(
      'csharp',
      'POST https://a.b/\nContent-Type: text/plain\ncontent-language: de\nX-A: 1\nContent-X: 2\n\nx',
    );
    expect(code).toContain('request.Content.Headers.TryAddWithoutValidation("Content-Type", ');
    expect(code).toContain('request.Content.Headers.TryAddWithoutValidation("content-language", ');
    expect(code).toContain('request.Headers.TryAddWithoutValidation("X-A", ');
    expect(code).toContain('request.Headers.TryAddWithoutValidation("Content-X", ');
    expect(codeOf('csharp', 'GET https://a.b/\nContent-Type: text/plain')).toContain(
      'request.Content = new ByteArrayContent(Array.Empty<byte>());',
    );
  });

  it('values that are not ASCII are sent as UTF-8 or left out', () => {
    const text = 'GET https://a.b/\nX-A: 1\nX-U: ü';
    expect(codeOf('csharp', text)).toContain(
      'RequestHeaderEncodingSelector = (_, _) => Encoding.UTF8,',
    );
    expect(codeOf('kotlin', text)).toContain('.addUnsafeNonAscii("X-U", "ü")');
    for (const format of ['dart', 'java'] as const) {
      expect(codeOf(format, text)).toMatch(
        /ASCII characters in headers\. They are left out: X-U\n/,
      );
      expect(codeOf(format, text)).not.toContain('ü');
    }
  });
});

describe('body and address', () => {
  it('sends the body as UTF-8 bytes, so the Content-Type is not changed', () => {
    expect(inBody('dart', 'ü')).toContain("..bodyBytes = utf8.encode('ü')");
    expect(inBody('kotlin', 'ü')).toContain('"ü".toByteArray().toRequestBody()');
    expect(inBody('csharp', 'ü')).toContain('new ByteArrayContent(Encoding.UTF8.GetBytes("ü"))');
    expect(inBody('swift', 'ü')).toContain('Data("ü".utf8)');
  });

  it('no library adds the type of a form', () => {
    const text = 'POST https://a.b/\n\nx';
    expect(codeOf('php', text)).toContain("'Content-Type:',");
    expect(codeOf('ruby', text)).toContain("request['Content-Type'] = ''");
    expect(codeOf('swift', text)).toContain(
      'request.setValue("", forHTTPHeaderField: "Content-Type")',
    );
  });

  it('GET without a body has no body', () => {
    for (const format of LANGUAGES) {
      expect(codeOf(format, 'GET https://a.b/')).not.toMatch(
        /content-type|request\.(?:Content|body|httpBody) =|bodyBytes|NewReader|BodyPublishers|toRequestBody|POSTFIELDS/i,
      );
    }
  });

  it('says when a library cannot send a body', () => {
    const text = (method: string): string =>
      method + ' https://a.b/\nContent-Type: text/plain\n\nhello';
    for (const [format, method] of [
      ['kotlin', 'GET'],
      ['kotlin', 'HEAD'],
      ['swift', 'GET'],
      ['swift', 'HEAD'],
      ['php', 'HEAD'],
    ] as const) {
      const code = codeOf(format, text(method));
      expect(code).toContain('cannot send a body with ' + method + '. The body is left out.\n');
      expect(code).not.toContain('hello');
    }
    for (const format of ['csharp', 'dart', 'go', 'java', 'php', 'ruby'] as const) {
      expect(codeOf(format, text('GET'))).toContain('hello');
    }
  });

  it('OkHttp needs a body for some methods', () => {
    expect(codeOf('kotlin', 'POST https://a.b/')).toContain(
      '.method("POST", ByteArray(0).toRequestBody())',
    );
    expect(codeOf('kotlin', 'DELETE https://a.b/')).toContain('.method("DELETE", null)');
  });

  it('writes escapes in the address for libraries that are strict', () => {
    const text = 'GET https://[::1]/100%/%41/[1]|?x=50%';
    for (const format of ['go', 'java', 'ruby', 'swift'] as const) {
      expect(codeOf(format, text)).toContain('https://[::1]/100%25/%41/%5B1%5D%7C?x=50%25');
    }
  });
});

describe('texts and names that a compiler refuses', () => {
  it('Java gets long texts with a secret between them as arguments', () => {
    const long = '😀'.repeat(7000);
    const body = '{"a":"' + long + '${t:secret}' + long + '"}';
    const text = 'POST https://a.b/\nContent-Type: application/json\n\n' + body;
    // With "+", javac makes one constant from all texts again.
    expect(codeOf('java', text)).toContain(
      'ofString(String.join("", "{\\"a\\":\\"' +
        long +
        '", json(System.getenv("t")), "' +
        long +
        '\\"}"))',
    );
    const login = 'GET https://a.b/\nAuthorization: Basic ' + 'x'.repeat(10_001) + ':${p:secret}';
    expect(codeOf('java', login)).toMatch(
      /encodeToString\(\(?String\.join\("", "x+", "x:", System\.getenv\("p"\)\)\)?\.getBytes/,
    );
    const short = 'GET https://a.b/\nX-A: ' + 'x'.repeat(5000) + '${t:secret}';
    expect(codeOf('java', short)).not.toContain('String.join');
  });

  it('a name without a letter or a digit gets a real name', () => {
    for (const name of ['____', '密码钥匙', '_']) {
      const text = 'GET https://a.b/\nX-A: ${' + name + ':secret}';
      expect(codeOf('kotlin', text)).toContain('\nval value = "" // Fill in\n');
      expect(codeOf('go', text)).toContain('os.Getenv("value")');
      expect(codeOf('curl', text)).toContain('"$value"');
    }
    const both = codeOf('kotlin', 'GET https://a.b/\nX-A: ${____:secret}${value:secret}');
    expect(both).toContain('.header("X-A", value_2 + value)');
  });

  it('constants of the environment never differ only in capital letters', () => {
    const text = 'GET https://a.b/\nX-A: ${token:env}\nX-B: ${Token:env}';
    for (const [format, word] of [
      ['kotlin', 'val'],
      ['swift', 'let'],
      ['dart', 'const'],
    ] as const) {
      const code = codeOf(format, text);
      expect(code).toContain(word + ' token = ');
      expect(code).toContain(word + ' Token_2 = ');
    }
    // They are really two variables.
    expect(codeOf('go', text)).toContain('os.Getenv("Token")');
  });
});

describe('what a library changes without an error', () => {
  it('names headers that Java and Go do not send', () => {
    const text = 'GET https://a.b/\nProxy-Authorization: x\nProxy-Connection: y\nTrailer: X-Y';
    const java = codeOf('java', text);
    expect(java).toContain('They are left out: Proxy-Authorization, Proxy-Connection\n');
    expect(java).toContain('.header("Trailer", "X-Y")');
    const go = codeOf('go', text);
    expect(go).toContain('// net/http cannot send these headers. They are left out: Trailer\n');
    expect(go).toContain('"Proxy-Authorization"');
    expect(go).not.toContain('"Trailer"');
  });

  it('says that Java refuses a host with "_"', () => {
    const note =
      '// HttpClient refuses a host name with an underscore. Use another name or the IP address.\n';
    expect(codeOf('java', 'GET http://my_service:8080/x')).toContain(note);
    expect(codeOf('java', 'GET http://my-service:8080/a_b?c_d')).not.toContain(note);
  });

  it('says that Java only sends ASCII when a header has a secret', () => {
    const note =
      '// A secret in a header must be ASCII. HttpClient sends a question mark for other characters.\n';
    expect(codeOf('java', 'GET https://a.b/\nX-A: ${t:secret}')).toContain(note);
    expect(codeOf('java', 'GET https://a.b/${t:secret}\nX-A: 1')).not.toContain(note);
    // Base64 is ASCII.
    expect(codeOf('java', 'GET https://a.b/\nAuthorization: Basic u:${t:secret}')).not.toContain(
      note,
    );
  });

  it('Python gets an address without a single "%", because "requests" escapes all of them again', () => {
    expect(codeOf('python', 'GET https://a.b/100%/a^b?x=50%&y=%C3%BC')).toContain(
      "'https://a.b/100%25/a%5Eb?x=50%25&y=%C3%BC'",
    );
  });
});
