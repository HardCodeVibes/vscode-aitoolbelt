// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';
import { getEventListeners, once } from 'node:events';
import http, { type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import { buffer, text } from 'node:stream/consumers';
import tls from 'node:tls';
import { Worker } from 'node:worker_threads';
import zlib from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ApiRequest, buildRequest } from '../src/api/build';
import { SendError, type SendOptions, sendRequest } from '../src/api/send';
import { TEST_ONLY_CERTIFICATE, TEST_ONLY_KEY } from './fixtures/api/testServerCertificate';

const MB = 1024 * 1024;
/** Only the timers of the sender have this time. No test waits for it. */
const LONG_MS = 123_456;

interface Seen {
  method: string;
  url: string;
  rawHeaders: string[];
  headers: http.IncomingHttpHeaders;
  body: string;
}

const servers: net.Server[] = [];
const workers: Worker[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  https.globalAgent.options.ca = undefined;
  await Promise.all(workers.splice(0).map((worker) => worker.terminate()));
  await Promise.all(
    servers.splice(0).map((server) => {
      const closed = once(server, 'close');
      server.close();
      if (server instanceof http.Server || server instanceof https.Server) {
        server.closeAllConnections();
      }
      return closed;
    }),
  );
});

async function listen(server: net.Server): Promise<number> {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/** A server that remembers all requests. */
async function serve(answer: (seen: Seen, response: ServerResponse) => void, isSecure = false) {
  const requests: Seen[] = [];
  const listener: RequestListener = (request: IncomingMessage, response) => {
    void text(request).then(
      (body) => {
        const { method = '', url = '', rawHeaders, headers } = request;
        const seen = { method, url, rawHeaders, headers, body };
        requests.push(seen);
        answer(seen, response);
      },
      () => undefined,
    );
  };
  const server = isSecure
    ? https.createServer({ key: TEST_ONLY_KEY, cert: TEST_ONLY_CERTIFICATE }, listener)
    : http.createServer(listener);
  const port = await listen(server);
  const url = (isSecure ? 'https' : 'http') + '://127.0.0.1:' + String(port);
  return { server, port, url, requests };
}

/** A server that writes these bytes after the first data, and then does "after". */
async function serveRaw(answer: string, after: (socket: net.Socket) => void = () => undefined) {
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', () => {
      socket.write(answer, 'latin1', () => {
        after(socket);
      });
    });
  });
  return { server, url: 'http://127.0.0.1:' + String(await listen(server)) };
}

/**
 * A server that writes the answer at the first bytes, reads no more and closes while the client still
 * writes. It has its own thread: in the thread of the client, it could only close between two writes.
 */
async function serveEarlyEnd(isSecure: boolean, answer: string): Promise<number> {
  const code = `
    const { parentPort, workerData } = require('node:worker_threads');
    const { isSecure, answer, key, cert } = workerData;
    const accept = (socket) => {
      socket.on('error', () => undefined);
      socket.once('data', () => {
        socket.pause();
        socket.write(answer, () => socket.destroy());
      });
    };
    const server = isSecure
      ? require('node:tls').createServer({ key, cert }, accept)
      : require('node:net').createServer(accept);
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `;
  const workerData = { isSecure, answer, key: TEST_ONLY_KEY, cert: TEST_ONLY_CERTIFICATE };
  const worker = new Worker(code, { eval: true, workerData });
  workers.push(worker);
  const [port] = (await once(worker, 'message')) as [number];
  return port;
}

function requestTo(url: string, more: Partial<ApiRequest> & { text?: string } = {}): ApiRequest {
  const { text: body = '', ...rest } = more;
  return {
    method: 'GET',
    url,
    headers: [],
    body: new TextEncoder().encode(body),
    secretHeaders: [],
    secretInBody: false,
    secretNames: [],
    hiddenValues: [],
    secretTexts: [],
    ...rest,
  };
}

function send(request: ApiRequest, options: Partial<SendOptions> = {}) {
  return sendRequest(request, {
    signal: new AbortController().signal,
    idleMs: LONG_MS,
    ...options,
  });
}

async function errorOf(promise: Promise<unknown>): Promise<SendError> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SendError);
  return error as SendError;
}

async function expectNoSockets(server: net.Server): Promise<void> {
  await vi.waitFor(async () => {
    const count = await new Promise((resolve) => {
      server.getConnections((_error, open) => {
        resolve(open);
      });
    });
    expect(count).toBe(0);
  });
}

const bodyText = (response: { body: Uint8Array }) => new TextDecoder().decode(response.body);

describe('sendRequest: request', () => {
  it('sends method, headers and body as written, and adds Host, Content-Length and Accept-Encoding', async () => {
    const { url, port, requests } = await serve((_seen, response) => response.end('ok'));
    const response = await send(
      requestTo(url + '/a?b=%20c', {
        method: 'PATCH',
        headers: [
          ['X-OnE', '1'],
          ['x-two', 'a, b'],
          ['X-OnE', '2'],
        ],
        text: 'Käse',
      }),
    );
    expect(response).toMatchObject({
      httpVersion: '1.1',
      status: 200,
      statusText: 'OK',
      url: url + '/a?b=%20c',
      redirects: 0,
    });
    expect(response.durationMs).toBeGreaterThanOrEqual(0);
    expect(bodyText(response)).toBe('ok');
    expect(requests).toMatchObject([
      {
        method: 'PATCH',
        url: '/a?b=%20c',
        body: 'Käse',
        headers: {
          host: '127.0.0.1:' + String(port),
          'content-length': '5',
          'accept-encoding': 'gzip, deflate, br',
        },
      },
    ]);
    expect(requests[0]?.rawHeaders.slice(0, 6)).toEqual([
      'X-OnE',
      '1',
      'X-OnE',
      '2',
      'x-two',
      'a, b',
    ]);
  });

  it('keeps an own Host and Content-Type, and sends no Content-Length for a GET without a body', async () => {
    const { url, requests } = await serve((_seen, response) => response.end());
    const headers: [string, string][] = [
      ['Host', 'other.example'],
      ['Content-Type', 'text/x'],
      ['Accept-Encoding', 'br'],
    ];
    await send(requestTo(url, { headers }));
    expect(requests[0]?.rawHeaders.slice(0, 6)).toEqual(headers.flat());
    expect(requests[0]?.headers).not.toHaveProperty('content-length');
    expect(requests[0]?.headers).not.toHaveProperty('transfer-encoding');
  });

  it('writes the real Content-Length, and leaves out Transfer-Encoding and Trailer', async () => {
    const { url, requests } = await serve((_seen, response) => response.end());
    const headers: [string, string][] = [
      ['content-LENGTH', '99'],
      ['Transfer-Encoding', 'chunked'],
      ['Trailer', 'X-T'],
    ];
    await send(requestTo(url, { method: 'POST', headers, text: 'abc' }));
    await send(requestTo(url, { method: 'GET', headers, text: 'abc' }));
    await send(requestTo(url, { method: 'GET', headers }));
    expect(requests.map(({ body }) => body)).toEqual(['abc', 'abc', '']);
    expect(requests.map((seen) => seen.headers['content-length'])).toEqual(['3', '3', undefined]);
    for (const seen of requests) {
      expect(seen.headers).not.toHaveProperty('transfer-encoding');
      expect(seen.headers).not.toHaveProperty('trailer');
    }
  });

  it('sends a big body completely', async () => {
    const { url, requests } = await serve((_seen, response) => response.end());
    const body = 'ä'.repeat(MB);
    await send(requestTo(url, { method: 'POST', text: body }));
    expect(requests[0]?.body === body).toBe(true);
  });

  it('uploads a file without a change', async () => {
    const content = new Uint8Array(3 * MB).map((_byte, index) => index % 256);
    // Not our own parser.
    const listener: RequestListener = (request, response) => {
      const contentType = request.headers['content-type'] ?? '';
      void buffer(request)
        .then((body) =>
          new Request('http://a.test', {
            method: 'POST',
            headers: { 'Content-Type': contentType },
            body,
            // Deprecated only for bodies that are not trusted. This one is our own.
            // eslint-disable-next-line @typescript-eslint/no-deprecated
          }).formData(),
        )
        .then(async (form) => {
          const file = Buffer.from(await (form.get('photo') as File).arrayBuffer());
          response.end(createHash('sha256').update(file).digest('hex'));
        });
    };
    const port = await listen(http.createServer(listener));
    const built = buildRequest(
      'POST http://127.0.0.1:' +
        String(port) +
        '\nContent-Type: multipart/form-data\n\nt=1\nphoto=${p:upload}',
      { p: 'a.png' },
      undefined,
      new Map([['p', { fileName: 'a.png', bytes: content }]]),
    );
    const answer = built.ok ? bodyText(await send(built.request)) : '';
    expect(answer).toBe(createHash('sha256').update(content).digest('hex'));
  });

  it('sends header values as UTF-8, and reads UTF-8 and Latin-1', async () => {
    const { url, requests } = await serve((_seen, response) => response.end());
    await send(requestTo(url, { headers: [['X-Name', 'Käse €']] }));
    const sent = String(requests[0]?.headers['x-name']);
    expect(Buffer.from(sent, 'latin1').toString('utf8')).toBe('Käse €');

    const answer =
      'HTTP/1.1 200 K\xe4se\r\nX-Utf: K\xc3\xa4se\r\nX-Latin: K\xe4se\r\nContent-Length: 0\r\n\r\n';
    const raw = await serveRaw(answer);
    const response = await send(requestTo(raw.url));
    expect(response.statusText).toBe('Käse');
    expect(response.headers.slice(0, 2)).toEqual([
      ['X-Utf', 'Käse'],
      ['X-Latin', 'Käse'],
    ]);
  });

  it('says when a header cannot be sent', async () => {
    const error = await errorOf(
      send(requestTo('http://127.0.0.1:1', { headers: [['X-A', 'a\nb']] })),
    );
    expect(error.id).toBe('network');
  });
});

describe('sendRequest: proxy', () => {
  /** What Node.js has inside of a request. */
  interface OpenRequest extends http.ClientRequest {
    _header: string | null;
    _implicitHeader(): void;
    outputData: { data: string }[];
    onSocket(socket: net.Socket): void;
  }

  /** Does the same as HttpProxyAgent 7, which VS Code uses. */
  class ProxyAgent extends http.Agent {
    constructor(private readonly proxyPort: number) {
      super();
    }

    addRequest(request: OpenRequest): void {
      queueMicrotask(() => {
        request._header = null;
        request.path = 'http://' + String(request.getHeader('host')) + request.path;
        request.setHeader('Proxy-Connection', 'close');
        request._implicitHeader();
        const [first] = request.outputData;
        if (first) {
          const end = first.data.indexOf('\r\n\r\n') + 4;
          first.data = String(request._header) + first.data.slice(end);
        }
        const socket = net.connect(this.proxyPort, '127.0.0.1', () => {
          request.onSocket(socket);
        });
      });
    }
  }

  async function serveProxy() {
    const proxy = await serve((_seen, response) => response.end('ok'));
    const { request } = http;
    vi.spyOn(http, 'request').mockImplementation(((url: URL, options: http.RequestOptions) =>
      request(url, { ...options, agent: new ProxyAgent(proxy.port) })) as typeof http.request);
    return proxy;
  }

  it.each([0, 5, 300_000])(
    'sends a body of %i bytes through the proxy of VS Code',
    async (size) => {
      const { server, requests } = await serveProxy();
      const text = 'x'.repeat(size);
      const headers: [string, string][] = [['X-OnE', 'ä']];
      const response = await send(
        requestTo('http://a.test/b?c=1', { method: 'POST', headers, text }),
      );
      expect(response.status).toBe(200);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        url: 'http://a.test/b?c=1',
        headers: { host: 'a.test', 'content-length': String(size), 'proxy-connection': 'close' },
      });
      expect(requests[0]?.body === text).toBe(true);
      await expectNoSockets(server);
    },
  );

  it.each(['', 'secret'])('never lets an own Host header choose the host: "%s"', async (text) => {
    const { server, requests } = await serveProxy();
    const received = vi.fn();
    server.on('connection', (socket: net.Socket) => socket.on('data', received));
    const headers: [string, string][] = [
      ['Host', 'other.test'],
      ['Authorization', 'Bearer t'],
    ];
    const error = await errorOf(
      send(requestTo('http://a.test/b', { method: 'POST', headers, text })),
    );
    expect(error.id).toBe('network');
    expect(error.message).toContain('Host');
    await expectNoSockets(server);
    expect(requests).toEqual([]);
    expect(received).not.toHaveBeenCalled();
  });
});

describe('sendRequest: response', () => {
  it('keeps two Set-Cookie headers apart, in their order', async () => {
    const { url } = await serve((_seen, response) => {
      response.setHeader('Set-Cookie', ['b=2', 'a=1']);
      response.end();
    });
    const { headers } = await send(requestTo(url));
    expect(headers.filter(([name]) => name === 'Set-Cookie')).toEqual([
      ['Set-Cookie', 'b=2'],
      ['Set-Cookie', 'a=1'],
    ]);
  });

  it.each([
    ['gzip', zlib.gzipSync],
    ['x-gzip', zlib.gzipSync],
    ['deflate', zlib.deflateSync],
    ['deflate', zlib.deflateRawSync],
    ['br', zlib.brotliCompressSync],
  ])('unpacks %s', async (coding, pack: (data: string) => Buffer) => {
    const { url } = await serve((_seen, response) => {
      response.setHeader('Content-Encoding', coding);
      response.end(pack('Käse'));
    });
    const response = await send(requestTo(url));
    expect(bodyText(response)).toBe('Käse');
    expect(response.headers).toContainEqual(['Content-Encoding', coding]);
  });

  it('unpacks several layers, but not too many', async () => {
    const { url } = await serve((seen, response) => {
      const count = Number(seen.url.slice(1));
      let body = Buffer.from('Käse');
      for (let index = 0; index < count; index++) {
        body = zlib.gzipSync(body);
      }
      response.setHeader('Content-Encoding', Array<string>(count).fill('gzip').join(', '));
      response.end(body);
    });
    expect(bodyText(await send(requestTo(url + '/3')))).toBe('Käse');
    expect((await errorOf(send(requestTo(url + '/6')))).id).toBe('broken');
  });

  it('keeps the bytes of a compression that it does not know', async () => {
    const { url } = await serve((_seen, response) => {
      response.setHeader('Content-Encoding', 'zstd');
      response.end('packed');
    });
    expect(bodyText(await send(requestTo(url)))).toBe('packed');
  });

  it('does not unpack the missing body of a HEAD request', async () => {
    const { url } = await serve((_seen, response) => {
      response.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': '50' }).end();
    });
    const response = await send(requestTo(url, { method: 'HEAD' }));
    expect(response.body).toHaveLength(0);
    expect(response.headers).toContainEqual(['Content-Length', '50']);
  });

  it('stops an unpacked body that is over the limit', async () => {
    const bomb = zlib.gzipSync(Buffer.alloc(100 * MB));
    // The end is small: only the layer in the middle is too big.
    const members = Buffer.concat(Array<Buffer>(100_000).fill(zlib.gzipSync('')));
    const { url } = await serve((seen, response) => {
      const isBomb = seen.url === '/bomb';
      response.setHeader('Content-Encoding', isBomb ? 'gzip' : 'gzip, gzip');
      response.end(isBomb ? bomb : zlib.gzipSync(members));
    });
    for (const path of ['/bomb', '/members']) {
      const error = await errorOf(send(requestTo(url + path), { maxBytes: MB }));
      expect(error.id).toBe('tooBig');
    }
  });

  it('stops an endless body at the limit, and allows exactly the limit', async () => {
    const { server, url } = await serve((seen, response) => {
      if (seen.url === '/exact') {
        response.end('12345');
        return;
      }
      const write = () => {
        let isReady = true;
        while (isReady && !response.destroyed) {
          isReady = response.write('x'.repeat(1000));
        }
      };
      response.on('drain', write);
      write();
    });
    expect(bodyText(await send(requestTo(url + '/exact'), { maxBytes: 5 }))).toBe('12345');
    expect((await errorOf(send(requestTo(url), { maxBytes: 5000 }))).id).toBe('tooBig');
    await expectNoSockets(server);
  });

  it('says when the compression is broken', async () => {
    const { url } = await serve((seen, response) => {
      response.setHeader('Content-Encoding', 'gzip');
      response.end(seen.url === '/short' ? zlib.gzipSync('Hello').subarray(0, 15) : 'no gzip');
    });
    expect((await errorOf(send(requestTo(url)))).id).toBe('broken');
    expect((await errorOf(send(requestTo(url + '/short')))).id).toBe('broken');
  });

  it.each([
    ['before the answer', '', 'network'],
    ['in the headers', 'HTTP/1.1 200 OK\r\nX-A', 'network'],
    ['in the body', 'HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nabc', 'broken'],
    ['in a chunk', 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nab', 'broken'],
    ['after nonsense', 'nonsense\r\n\r\n', 'broken'],
    [
      'after a wrong chunk',
      'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n',
      'broken',
    ],
  ])('ends when the server closes early: %s', async (_name, answer, id) => {
    const { server, url } = await serveRaw(answer, (socket) => socket.end());
    expect((await errorOf(send(requestTo(url)))).id).toBe(id);
    await expectNoSockets(server);
  });

  it('reads a body that ends with the connection', async () => {
    const { url } = await serveRaw('HTTP/1.1 200 OK\r\n\r\nabc', (socket) => socket.end());
    expect(bodyText(await send(requestTo(url)))).toBe('abc');
  });

  it('gives the answer of a server that does not read the whole body', async () => {
    const answer = 'HTTP/1.1 413 Too Large\r\nContent-Length: 2\r\n\r\nno';
    const { server, url } = await serveRaw(answer);
    const response = await send(requestTo(url, { method: 'POST', text: 'x'.repeat(5 * MB) }));
    expect(response.status).toBe(413);
    expect(bodyText(response)).toBe('no');
    await expectNoSockets(server);
  });

  // Other systems can throw away an answer that was not read when the connection ends.
  it.runIf(process.platform === 'linux').each([
    ['http', '413'],
    ['https', '413'],
    ['http', 'network'],
    ['https', 'network'],
  ])('shows an early 413, and an early end as an error (%s, %s)', async (scheme, expected) => {
    https.globalAgent.options.ca = TEST_ONLY_CERTIFICATE;
    const answer = 'HTTP/1.1 413 Too Large\r\nConnection: close\r\nContent-Length: 2\r\n\r\nno';
    const port = await serveEarlyEnd(scheme === 'https', expected === '413' ? answer : '');
    const url = scheme + '://127.0.0.1:' + String(port);
    const request = requestTo(url, { method: 'POST', body: new Uint8Array(20 * MB) });
    for (let round = 0; round < 20; round++) {
      const { signal } = new AbortController();
      const result = await send(request, { signal }).then(
        (response) => String(response.status) + bodyText(response),
        (error: unknown) => (error as SendError).id,
      );
      expect(result).toBe(expected === '413' ? '413no' : expected);
      expect(getEventListeners(signal, 'abort')).toEqual([]);
    }
    await vi.waitFor(() => {
      expect(process.getActiveResourcesInfo()).not.toContain('TCPSocketWrap');
    });
  });

  it('ends when the server changes the protocol', async () => {
    const answer = 'HTTP/1.1 101 Switching\r\nConnection: upgrade\r\nUpgrade: websocket\r\n\r\n';
    const { server, url } = await serveRaw(answer);
    const headers: [string, string][] = [
      ['Connection', 'Upgrade'],
      ['Upgrade', 'websocket'],
    ];
    expect((await errorOf(send(requestTo(url, { headers })))).id).toBe('network');
    await expectNoSockets(server);
  });
});

describe('sendRequest: redirects', () => {
  const redirect = (response: ServerResponse, status: number, to: string) => {
    response.writeHead(status, { Location: to }).end('moved');
  };

  it.each([
    ['POST', 301, 'GET', ''],
    ['POST', 302, 'GET', ''],
    ['PUT', 302, 'PUT', 'abc'],
    ['PUT', 303, 'GET', ''],
    ['HEAD', 303, 'HEAD', ''],
    ['POST', 307, 'POST', 'abc'],
    ['POST', 308, 'POST', 'abc'],
  ])('follows redirects like a browser: %s and %s', async (method, status, next, body) => {
    const { url, requests } = await serve((seen, response) => {
      if (seen.url === '/v1/a') {
        redirect(response, status, 'b?c=1');
      } else {
        response.end('done');
      }
    });
    const response = await send(
      requestTo(url + '/v1/a', {
        method,
        headers: [
          ['Content-Type', 'text/x'],
          ['Authorization', 'Bearer t'],
          ['X-A', '1'],
        ],
        text: method === 'HEAD' ? '' : 'abc',
      }),
    );
    expect(response).toMatchObject({ status: 200, url: url + '/v1/b?c=1', redirects: 1 });
    expect(requests[1]).toMatchObject({
      method: next,
      body,
      headers: { authorization: 'Bearer t', 'x-a': '1' },
    });
    expect(requests[1]?.headers['content-type']).toBe(next === 'GET' ? undefined : 'text/x');
    expect(requests[1]?.headers['content-length']).toBe(body === '' ? undefined : '3');
  });

  it('drops Authorization, Cookie and secret headers on another host', async () => {
    const other = await serve((seen, response) => {
      if (seen.url === '/back') {
        redirect(response, 302, first.url + '/end');
      } else {
        response.end('done');
      }
    });
    const first = await serve((seen, response) => {
      if (seen.url === '/end') {
        response.end('end');
      } else {
        redirect(response, 302, other.url + seen.url);
      }
    });
    const request = (path: string) =>
      requestTo(first.url + path, {
        headers: [
          ['AUTHORIZATION', 'Bearer t'],
          ['cookie', 'a=1'],
          ['Proxy-Authorization', 'Basic x'],
          ['X-Api-Key', 'secret'],
          ['Host', 'own.example'],
          ['X-A', '1'],
        ],
        secretHeaders: ['x-api-key'],
      });
    const dropped = ['authorization', 'cookie', 'proxy-authorization', 'x-api-key'];
    await send(request('/x'));
    expect(first.requests[0]?.headers).toMatchObject({
      'x-api-key': 'secret',
      host: 'own.example',
    });
    expect(other.requests[0]?.headers).toMatchObject({
      'x-a': '1',
      host: '127.0.0.1:' + String(other.port),
    });

    // They stay away, also when the way leads back.
    expect(await send(request('/back'))).toMatchObject({ redirects: 2, url: first.url + '/end' });
    for (const seen of [...other.requests, first.requests.at(-1)]) {
      expect(Object.keys(seen?.headers ?? {}).filter((name) => dropped.includes(name))).toEqual([]);
    }
  });

  it('checks the host at every step, not only at the first one', async () => {
    const other = await serve((_seen, response) => response.end('done'));
    const first = await serve((seen, response) => {
      redirect(response, 307, seen.url === '/1' ? '/2' : other.url);
    });
    const headers: [string, string][] = [['X-Key', 's']];
    await send(requestTo(first.url + '/1', { headers, secretHeaders: ['x-key'] }));
    expect(first.requests[1]?.headers).toHaveProperty('x-key');
    expect(other.requests[0]?.headers).not.toHaveProperty('x-key');

    const body = { method: 'POST', text: 's', secretInBody: true };
    const response = await send(requestTo(first.url + '/1', body));
    expect(response).toMatchObject({ status: 307, redirects: 1, url: first.url + '/2' });
    expect(other.requests).toHaveLength(1);
  });

  it('does not follow a 307 to another host when the body has a secret', async () => {
    const other = await serve((_seen, response) => response.end('done'));
    const first = await serve((seen, response) => {
      redirect(response, Number(seen.url.slice(1)), other.url);
    });
    const secret = { method: 'POST', text: 's', secretInBody: true };
    const kept = await send(requestTo(first.url + '/307', secret));
    expect(kept).toMatchObject({ status: 307, redirects: 0, url: first.url + '/307' });
    expect(bodyText(kept)).toBe('moved');
    expect(other.requests).toEqual([]);

    // Without the secret, or without the body, there is nothing to protect.
    await send(requestTo(first.url + '/307', { method: 'POST', text: 's' }));
    await send(requestTo(first.url + '/303', secret));
    expect(other.requests).toMatchObject([
      { method: 'POST', body: 's' },
      { method: 'GET', body: '' },
    ]);
  });

  it('takes another scheme on the same host as another host', async () => {
    const plain = await serve((_seen, response) => response.end('done'));
    const secure = await serve((_seen, response) => {
      redirect(response, 302, plain.url);
    }, true);
    https.globalAgent.options.ca = TEST_ONLY_CERTIFICATE;
    const headers: [string, string][] = [['Authorization', 'Bearer t']];
    expect(await send(requestTo(secure.url, { headers }))).toMatchObject({ redirects: 1 });
    expect(secure.requests[0]?.headers).toHaveProperty('authorization');
    expect(plain.requests[0]?.headers).not.toHaveProperty('authorization');
  });

  it('ignores a login in the redirect address', async () => {
    const { url, port, requests } = await serve((seen, response) => {
      if (seen.url === '/end') {
        response.end('done');
      } else {
        redirect(response, 302, 'http://user:pass@127.0.0.1:' + String(port) + '/end');
      }
    });
    expect((await send(requestTo(url))).url).toBe(url + '/end');
    expect(requests[1]?.headers).not.toHaveProperty('authorization');
  });

  it.each(['ftp://a.b/x', 'file:///etc/passwd', 'http://[', undefined])(
    'gives the redirect itself when it cannot follow: %s',
    async (to) => {
      const { url } = await serve((_seen, response) => {
        response.writeHead(302, to === undefined ? {} : { Location: to }).end('moved');
      });
      const response = await send(requestTo(url));
      expect(response).toMatchObject({ status: 302, redirects: 0 });
      expect(bodyText(response)).toBe('moved');
    },
  );

  it('stops after 10 redirects', async () => {
    const { url, requests } = await serve((seen, response) => {
      const left = Number(seen.url.slice(1));
      if (left === 0) {
        response.end('done');
      } else {
        redirect(response, 302, '/' + String(left - 1));
      }
    });
    expect(await send(requestTo(url + '/10'))).toMatchObject({ status: 200, redirects: 10 });
    requests.length = 0;
    expect((await errorOf(send(requestTo(url + '/20')))).id).toBe('tooManyRedirects');
    expect(requests).toHaveLength(11);
  });

  it('asks for the first host and for each redirect, and does not connect to a refused one', async () => {
    const other = await serve((_seen, response) => response.end('done'));
    let connections = 0;
    other.server.on('connection', () => {
      connections++;
    });
    const first = await serve((seen, response) => {
      redirect(response, 302, seen.url === '/1' ? '/2' : other.url + '/x');
    });
    const asked: string[] = [];
    const only = (...allowed: string[]) => ({
      isAllowedHost: (origin: string) => {
        asked.push(origin);
        return allowed.includes(origin);
      },
    });
    const refused = await errorOf(send(requestTo(first.url + '/1'), only(first.url)));
    expect(refused.id).toBe('forbiddenHost');
    expect(refused.message).toContain(other.url);
    expect(asked).toEqual([first.url, first.url, other.url]);
    expect(first.requests).toHaveLength(2);

    expect((await errorOf(send(requestTo(other.url), only(first.url)))).id).toBe('forbiddenHost');
    expect(connections).toBe(0);
    expect(await send(requestTo(first.url + '/1'), only(first.url, other.url))).toMatchObject({
      redirects: 2,
      url: other.url + '/x',
    });
  });

  it('refuses a redirect to a forbidden host also when it would not follow it', async () => {
    const other = await serve((_seen, response) => response.end('done'));
    const first = await serve((seen, response) => {
      const [, status, path = ''] = seen.url.split('/');
      redirect(response, Number(status), other.url + '/' + path);
    });
    const inBody = requestTo(first.url + '/307/x', {
      method: 'POST',
      text: 's',
      secretInBody: true,
    });
    const inAddress = requestTo(first.url + '/302/top-secret', { secretTexts: ['top-secret'] });
    for (const request of [inBody, inAddress]) {
      const only = { isAllowedHost: (origin: string) => origin === first.url };
      const error = await errorOf(send(request, only));
      expect(error.id).toBe('forbiddenHost');
      expect(error.message).toContain(other.url);
      expect(error.message).not.toContain('top-secret');
      // Without the check, and for an allowed host, the redirect itself is the answer.
      for (const options of [{}, { isAllowedHost: () => true }]) {
        const kept = await send(request, options);
        expect(kept).toMatchObject({ redirects: 0, url: request.url });
        expect([302, 307]).toContain(kept.status);
      }
    }
    expect(other.requests).toEqual([]);
  });

  it('does not write a secret in the name of a forbidden host into the error', async () => {
    const { url } = await serve((_seen, response) => {
      redirect(response, 302, 'http://Top-Secret.test/');
    });
    const isAllowedHost = (origin: string) => origin === url;
    const request = requestTo(url, { secretTexts: ['Top-Secret'] });
    const error = await errorOf(send(request, { isAllowedHost }));
    expect(error.id).toBe('forbiddenHost');
    expect(error.message.toLowerCase()).not.toContain('top-secret');
  });

  it('names the placeholder and not a host that comes from one', async () => {
    const built = (address: string, value: string) => {
      const result = buildRequest('GET ' + address, { base: value }, undefined);
      if (!result.ok) {
        throw new Error('The request is broken.');
      }
      return result.request;
    };
    const first = built('${base:dotenv}/a', 'https://api.internal.example/v1');
    expect((await errorOf(send(first, { isAllowedHost: () => false }))).message).toBe(
      'The request may not go to the host of ${base:dotenv}',
    );

    const { url } = await serve((_seen, response) => {
      redirect(response, 302, 'http://localhost:1/x');
    });
    const { host } = new URL(url);
    const isAllowedHost = (origin: string) => origin === url;
    const toOther = await errorOf(send(built('${base:env}/a', url), { isAllowedHost }));
    expect(toOther.id).toBe('forbiddenHost');
    expect(toOther.message).toContain('http://localhost:1');
    expect(toOther.message).toContain('the host of ${base:env}');
    expect(toOther.message).not.toContain(host);

    // The same host with another port.
    const again = await serve((_seen, response) => {
      redirect(response, 302, 'http://127.0.0.1:1/x');
    });
    const own = await errorOf(
      send(built('${base:secret}/a', again.url), {
        isAllowedHost: (origin) => origin === again.url,
      }),
    );
    expect(own.id).toBe('forbiddenHost');
    expect(own.message).not.toContain('127.0.0.1');
  });

  it('names a written host when a secret text is a part of it', async () => {
    const request = requestTo('https://api.shop.test/x', { secretTexts: ['shop'] });
    expect((await errorOf(send(request, { isAllowedHost: () => false }))).message).toBe(
      'The request may not go to https://api.shop.test',
    );
  });

  it('does not name a subdomain of a host that comes from a placeholder', async () => {
    const { url } = await serve((_seen, response) => {
      redirect(response, 302, 'http://www.localhost:1/x');
    });
    const base = url.replace('127.0.0.1', 'localhost');
    const result = buildRequest('GET ${base:dotenv}/a', { base: base + '/v1' }, undefined);
    if (!result.ok) {
      throw new Error('The request is broken.');
    }
    const isAllowedHost = (origin: string) => origin === base;
    const error = await errorOf(send(result.request, { isAllowedHost }));
    expect(error.id).toBe('forbiddenHost');
    expect(error.message).toContain('may not go to the host of ${base:dotenv}');
    expect(error.message).not.toContain('localhost');
  });

  it('does not wait for the body of a redirect that it follows', async () => {
    const { server, url } = await serve((seen, response) => {
      if (seen.url === '/end') {
        response.end('done');
      } else {
        response.writeHead(302, { Location: '/end' }).write('never ends');
      }
    });
    expect(bodyText(await send(requestTo(url)))).toBe('done');
    await expectNoSockets(server);
  });
});

describe('sendRequest: certificates', () => {
  it('refuses a self-signed certificate, also as the target of a redirect', async () => {
    const secure = await serve((_seen, response) => response.end('done'), true);
    const plain = await serve((_seen, response) => {
      response.writeHead(302, { Location: secure.url }).end();
    });
    expect((await errorOf(send(requestTo(secure.url)))).id).toBe('certificate');
    expect((await errorOf(send(requestTo(plain.url)))).id).toBe('certificate');
    expect(secure.requests).toEqual([]);
  });

  it('checks the certificate for the address, not for an own Host header', async () => {
    const secure = await serve((_seen, response) => response.end('done'), true);
    https.globalAgent.options.ca = TEST_ONLY_CERTIFICATE;
    const headers = (host: string): [string, string][] => [['Host', host]];
    expect((await send(requestTo(secure.url, { headers: headers('own.example') }))).status).toBe(
      200,
    );
    const wrongName = secure.url.replace('127.0.0.1', '127.0.0.2');
    const wrong = https.createServer(
      { key: TEST_ONLY_KEY, cert: TEST_ONLY_CERTIFICATE },
      (_request, response) => response.end(),
    );
    servers.push(wrong);
    wrong.listen(secure.port, '127.0.0.2');
    // Only Linux has all addresses of 127.0.0.0/8 without a setup.
    const isListening = await Promise.race([
      once(wrong, 'listening').then(() => true),
      new Promise<boolean>((resolve) => {
        wrong.once('error', () => {
          servers.splice(servers.indexOf(wrong), 1);
          resolve(false);
        });
      }),
    ]);
    if (isListening) {
      const request = requestTo(wrongName, { headers: headers('localhost') });
      expect((await errorOf(send(request))).id).toBe('certificate');
    }
  });
});

describe('sendRequest: redirects and the address', () => {
  const secret = 'pa ss/wörd';
  const texts = [secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')];

  async function follow(location: (other: string) => string, more: Partial<ApiRequest> = {}) {
    const other = await serve((_seen, response) => response.end('done'));
    const first = await serve((seen, response) => {
      if (seen.url === '/start') {
        response.writeHead(302, { Location: location(other.url) }).end('moved');
      } else {
        response.end('same');
      }
    });
    const request = requestTo(first.url + '/start', { secretTexts: texts, ...more });
    return { response: await send(request), other };
  }

  it.each([
    ['in the query', (url: string) => url + '/?key=' + encodeURIComponent(secret)],
    ['in the path', (url: string) => url + '/a/pa%20ss%2fw%c3%b6rd/b'],
    ['with a plus', (url: string) => url + '/?key=pa+ss/w%C3%B6rd'],
    ['with other percent signs', (url: string) => url + '/?key=%70%61%20%73%73%2Fw%C3%B6rd'],
    [
      'encoded twice',
      (url: string) => url + '/?u=' + encodeURIComponent('k=' + encodeURIComponent(secret)),
    ],
    ['as Base64', (url: string) => url + '/?key=' + encodeURIComponent(texts[2] ?? '')],
    ['in the login', (url: string) => url.replace('//', '//u:' + encodeURIComponent(secret) + '@')],
    [
      'after a broken percent sign',
      (url: string) => url + '/%zz?key=' + encodeURIComponent(secret),
    ],
  ])('does not take the text of a secret to another host: %s', async (_name, location) => {
    const { response, other } = await follow(location);
    expect(response).toMatchObject({ status: 302, redirects: 0 });
    expect(bodyText(response)).toBe('moved');
    expect(other.requests).toEqual([]);
  });

  it.each(['k=pass+word%2B9', 'k=pass%20word+9', 'k=pass%2Bword%252B9', 'k=PASS+WORD%2b9'])(
    'finds a secret with a space and a "+": %s',
    async (query) => {
      const more = { secretTexts: ['pass word+9'] };
      const { response, other } = await follow((url) => url + '/?' + query, more);
      expect(response).toMatchObject({ status: 302, redirects: 0 });
      expect(other.requests).toEqual([]);
    },
  );

  /** The request goes to a secret address. The redirect has the same path and the end. */
  async function followPath(type: string, path: string, isSameHostName: boolean) {
    const other = await serve((_seen, response) => response.end('done'));
    const first = await serve((_seen, response) => {
      const to = isSameHostName ? other.url : 'http://b.invalid:' + String(other.port);
      response.writeHead(302, { Location: to + path }).end();
    });
    const built = buildRequest('GET ${u:' + type + '}', { u: first.url + path }, undefined);
    if (!built.ok) {
      throw new Error('The request is broken');
    }
    return { sent: send(built.request), other };
  }

  it.each([
    ['secret', '/s/T0KEN-abcdef'],
    ['secret', '/s/abcdefghij'],
    ['dotenv', '/s/T0KEN-abcdef'],
    ['env', '/s/T0KEN-abcdef'],
  ])('does not take the path of an address to another host: %s, %s', async (type, path) => {
    for (const isSameHostName of [true, false]) {
      const { sent, other } = await followPath(type, path, isSameHostName);
      expect(await sent).toMatchObject({ status: 302, redirects: 0 });
      expect(other.requests).toEqual([]);
    }
  });

  it.each(['/api/products', '/internal/v2'])(
    'follows a base address with a normal path to another port: %s',
    async (path) => {
      const { sent, other } = await followPath('dotenv', path, true);
      expect(await sent).toMatchObject({ status: 200, redirects: 1, url: other.url + path });
    },
  );

  it('follows a base address from http to https', async () => {
    https.globalAgent.options.ca = TEST_ONLY_CERTIFICATE;
    const secure = await serve((_seen, response) => response.end('done'), true);
    const plain = await serve((seen, response) => {
      response.writeHead(301, { Location: secure.url + seen.url }).end();
    });
    const u = plain.url + '/api/products';
    const built = buildRequest('GET ${u:dotenv}', { u }, undefined);
    expect(built.ok && (await send(built.request))).toMatchObject({
      status: 200,
      redirects: 1,
      url: secure.url + '/api/products',
    });
  });

  it('allows the same host name with another port, but not in the rest of the address', async () => {
    const more: Partial<ApiRequest> = {
      headers: [['X-Key', '127.0.0.1']],
      secretHeaders: ['x-key'],
      secretTexts: ['127.0.0.1'],
    };
    const { response, other } = await follow((url) => url + '/next', more);
    expect(response).toMatchObject({ status: 200, redirects: 1 });
    expect(other.requests).toHaveLength(1);
    expect(other.requests[0]?.headers).not.toHaveProperty('x-key');

    for (const end of ['/127.0.0.1', '/?host=127.0.0.1', '/#127%2E0.0.1']) {
      const blocked = await follow((url) => url + end, more);
      expect(blocked.response).toMatchObject({ status: 302, redirects: 0 });
      expect(blocked.other.requests).toEqual([]);
    }
  });

  it('does not go to another host name that is the text of a secret', async () => {
    const more = { secretTexts: ['localhost'] };
    const { response, other } = await follow((url) => url.replace('127.0.0.1', 'LOCALHOST'), more);
    expect(response).toMatchObject({ status: 302, redirects: 0 });
    expect(other.requests).toEqual([]);
  });

  it('follows a redirect to another host without a secret', async () => {
    const { response, other } = await follow((url) => url + '/?key=pass');
    expect(response).toMatchObject({ status: 200, redirects: 1 });
    expect(other.requests).toHaveLength(1);
  });

  it('follows a redirect on the same host as before', async () => {
    const { response } = await follow(() => '/next?key=' + encodeURIComponent(secret));
    expect(response).toMatchObject({ status: 200, redirects: 1 });
    expect(bodyText(response)).toBe('same');
  });
});

describe('sendRequest: address', () => {
  it.each(['no address', '', 'http://', 'ftp://a.b/secret'])(
    'says that it cannot use the address "%s"',
    async (url) => {
      const error = await errorOf(send(requestTo(url)));
      expect(error.id).toBe('network');
      expect(error.message).not.toContain('secret');
    },
  );
});

describe('sendRequest: certificate check that is off for the whole process', () => {
  let before: string | undefined;

  beforeEach(() => {
    before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  });

  afterEach(() => {
    delete https.globalAgent.options.rejectUnauthorized;
    if (before === undefined) {
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    } else {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
    }
  });

  it('still refuses a self-signed certificate with NODE_TLS_REJECT_UNAUTHORIZED=0', async () => {
    const { url, requests } = await serve((_seen, response) => response.end(), true);
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    expect((await errorOf(send(requestTo(url)))).id).toBe('certificate');
    expect(requests).toEqual([]);
  });

  it('sends nothing when the global agent does not check, also after a redirect', async () => {
    const secure = await serve((_seen, response) => response.end(), true);
    const plain = await serve((_seen, response) => {
      response.writeHead(302, { Location: secure.url }).end();
    });
    const connected = vi.fn();
    secure.server.on('connection', connected);
    https.globalAgent.options.rejectUnauthorized = false;
    for (const { url } of [secure, plain]) {
      const error = await errorOf(send(requestTo(url)));
      expect(error.id).toBe('certificate');
      expect(error.message).toContain('rejectUnauthorized');
    }
    expect(connected).not.toHaveBeenCalled();
  });
});

describe('sendRequest: slow and endless heads', () => {
  /** Writes one part every 50 ms, then the end. */
  async function serveSlowly(parts: string[], end: string, isSecure = false) {
    const listener = (socket: net.Socket) => {
      socket.on('error', () => undefined);
      socket.once('data', () => {
        const left = [...parts];
        const timer = setInterval(() => {
          const part = left.shift();
          if (part === undefined) {
            clearInterval(timer);
            socket.end(end);
          } else {
            socket.write(part);
          }
        }, 50);
        socket.on('close', () => {
          clearInterval(timer);
        });
      });
    };
    const server = isSecure
      ? tls.createServer({ key: TEST_ONLY_KEY, cert: TEST_ONLY_CERTIFICATE }, listener)
      : net.createServer(listener);
    const port = await listen(server);
    return { server, url: (isSecure ? 'https' : 'http') + '://127.0.0.1:' + String(port) };
  }

  const END = 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok';

  it('takes 1xx answers and slow headers as data', async () => {
    https.globalAgent.options.ca = TEST_ONLY_CERTIFICATE;
    const processing = Array<string>(14).fill('HTTP/1.1 102 Processing\r\n\r\n');
    const lines = ['HTTP/1.1 200 OK\r\n', ...Array<string>(13).fill('X-A: 1\r\n')];
    const found = await Promise.all([
      serveSlowly(processing, END),
      serveSlowly(lines, 'Content-Length: 2\r\n\r\nok'),
      serveSlowly(lines, 'Content-Length: 2\r\n\r\nok', true),
    ]);
    const answers = await Promise.all(
      found.map(({ url }) => send(requestTo(url), { idleMs: 400 })),
    );
    expect(answers.map(bodyText)).toEqual(['ok', 'ok', 'ok']);
  });

  it('ends a header line that never ends', async () => {
    const { server, url } = await serveRaw('HTTP/1.1 200 OK\r\nX-A: ', (socket) => {
      const write = () => {
        while (!socket.destroyed && socket.write('x'.repeat(1000))) {
          // Until the buffer is full.
        }
      };
      socket.on('drain', write);
      write();
    });
    expect((await errorOf(send(requestTo(url)))).id).toBe('tooBig');
    await expectNoSockets(server);
  });

  it('ends 1xx answers without an end', async () => {
    const { server, url } = await serveRaw('', (socket) => {
      const part = 'HTTP/1.1 102 Processing\r\n\r\n'.repeat(1000);
      const timer = setInterval(() => socket.write(part), 1);
      socket.on('close', () => {
        clearInterval(timer);
      });
    });
    const error = await errorOf(send(requestTo(url), { idleMs: 500, maxBytes: 100_000 }));
    expect(error.id).toBe('tooBig');
    await expectNoSockets(server);
  });
});

describe('sendRequest: end', () => {
  it('ends without data for idleMs, but not a slow stream that sends data', async () => {
    const { server, url } = await serve((seen, response) => {
      if (seen.url === '/silent') {
        return;
      }
      response.write('0');
      if (seen.url === '/stops') {
        return;
      }
      let count = 0;
      const timer = setInterval(() => {
        response.write('x');
        if (++count === 12) {
          clearInterval(timer);
          response.end();
        }
      }, 50);
    });
    const [slow, silent, stops] = await Promise.all([
      send(requestTo(url + '/slow'), { idleMs: 400 }),
      errorOf(send(requestTo(url + '/silent'), { idleMs: 50 })),
      errorOf(send(requestTo(url + '/stops'), { idleMs: 50 })),
    ]);
    expect(slow.body).toHaveLength(13);
    expect(silent.id).toBe('timeout');
    expect(stops.id).toBe('timeout');
    await expectNoSockets(server);
  });

  it.each(['/silent', '/stops'])('cancel ends the request at once: %s', async (path) => {
    const arrived = Promise.withResolvers<ServerResponse>();
    const { server, url } = await serve((seen, response) => {
      if (seen.url === '/stops') {
        response.write('0');
      }
      arrived.resolve(response);
    });
    const controller = new AbortController();
    const result = errorOf(send(requestTo(url + path), { signal: controller.signal }));
    const response = await arrived.promise;
    const closed = once(response, 'close');
    controller.abort();
    expect((await result).id).toBe('cancelled');
    await closed;
    await expectNoSockets(server);
  });

  it('sends nothing when it is cancelled before', async () => {
    const spy = vi.spyOn(http, 'request');
    const error = await errorOf(
      send(requestTo('http://127.0.0.1:1'), { signal: AbortSignal.abort() }),
    );
    expect(error.id).toBe('cancelled');
    expect(spy).not.toHaveBeenCalled();
  });

  it('cancel works before there is a connection', async () => {
    const { server, url, requests } = await serve((_seen, response) => response.end());
    const controller = new AbortController();
    const result = errorOf(send(requestTo(url), { signal: controller.signal }));
    controller.abort();
    expect((await result).id).toBe('cancelled');
    await send(requestTo(url + '/next'));
    expect(requests).toMatchObject([{ url: '/next' }]);
    await expectNoSockets(server);
  });

  it('says when nobody listens on the port', async () => {
    const { server, port, url } = await serve(() => undefined);
    server.close();
    await once(server, 'close');
    servers.splice(servers.indexOf(server), 1);
    const error = await errorOf(send(requestTo(url)));
    expect(error.id).toBe('network');
    expect(error.message).toContain('127.0.0.1:' + String(port));
    // "localhost" can have two addresses. Node.js then gives an error without a text.
    const named = await errorOf(send(requestTo('http://localhost:' + String(port))));
    expect(named.message).toContain('localhost:' + String(port));
    expect(named.message).toContain('ECONNREFUSED');
  });

  it('settles exactly once, and leaves no socket, timer or listener', async () => {
    const started = vi.spyOn(globalThis, 'setInterval');
    const stopped = vi.spyOn(globalThis, 'clearInterval');
    const { server, url } = await serve((seen, response) => {
      if (seen.url === '/redirect') {
        response.writeHead(302, { Location: '/ok' }).end();
      } else if (seen.url === '/early') {
        response.writeHead(200, { 'Content-Length': '9' }).write('abc', () => response.destroy());
      } else if (seen.url !== '/silent') {
        response.end('0123456789');
      }
    });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      for (const path of ['/ok', '/redirect', '/early', '/big', '/silent']) {
        const controller = new AbortController();
        const { signal } = controller;
        const settled = vi.fn();
        const promise = send(requestTo(url + path), { signal, maxBytes: path === '/big' ? 5 : 10 });
        const ended = promise.then(settled, settled);
        if (path === '/silent') {
          controller.abort();
        }
        await ended;
        expect(getEventListeners(signal, 'abort')).toEqual([]);
        controller.abort();
        await expectNoSockets(server);
        expect(settled).toHaveBeenCalledTimes(1);
      }
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    expect(unhandled).not.toHaveBeenCalled();
    const timers = started.mock.calls.flatMap(([, ms], index) =>
      ms === LONG_MS / 10 ? [started.mock.results[index]?.value as unknown] : [],
    );
    expect(timers).toHaveLength(6);
    const cleared = stopped.mock.calls.map(([timer]) => timer as unknown);
    expect(timers.filter((timer) => !cleared.includes(timer))).toEqual([]);
  });
});
