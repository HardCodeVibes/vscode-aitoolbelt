// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import * as tls from 'node:tls';

import * as esbuild from 'esbuild';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { bundledPackages, thirdPartyNotices } from '../scripts/build/notices';
import {
  fingerprint,
  makeCertificate,
  needsNewCertificate,
  validUntil,
  type Certificate,
} from '../src/remote/certificate';
import { listenPublic, type Listener } from '../src/remote/listener';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Plays the network address. macOS has only 127.0.0.1 on its loopback interface. */
const NETWORK = '127.0.0.2';
const hasNetwork = process.platform !== 'darwin';

let certificate: Certificate;
const cleanups: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
  certificate = await makeCertificate({ address: NETWORK }, new Date());
});

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

/** A server that takes a port; undefined = the port is already taken by somebody else. */
async function block(port: number, address = '127.0.0.1'): Promise<number | undefined> {
  const server = net.createServer();
  const taken = await new Promise<number | undefined>((resolve) => {
    server.once('error', () => {
      resolve(undefined);
    });
    server.listen(port, address, () => {
      resolve((server.address() as net.AddressInfo).port);
    });
  });
  if (taken !== undefined) {
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    );
  }
  return taken;
}

const answer: http.RequestListener = (req, res) => {
  res.end(`hello ${req.url ?? ''}`);
};

/** An event stream: the answer starts and never ends. */
const stream: http.RequestListener = (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: one\n\n');
};

async function start(options: Partial<Parameters<typeof listenPublic>[0]> = {}): Promise<Listener> {
  const listener = await listenPublic({ port: 21071, tries: 50, handler: answer, ...options });
  cleanups.push(() => listener.close());
  return listener;
}

interface Answer {
  status: number | undefined;
  location: string | undefined;
  cache: string | undefined;
  body: string;
}

function get(url: string, options: https.RequestOptions = {}): Promise<Answer> {
  const secure = url.startsWith('https:');
  return new Promise((resolve, reject) => {
    const request = (secure ? https : http).get(
      url,
      { agent: false, ...(secure ? { ca: certificate.cert } : {}), ...options },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('error', reject);
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            location: res.headers.location,
            cache: res.headers['cache-control'],
            body,
          });
        });
      },
    );
    request.on('error', reject);
  });
}

/** Opens an event stream, waits for the first event, and tells when the server ends it. */
async function openStream(url: string): Promise<{ ended: Promise<void>; isEnded: () => boolean }> {
  const secure = url.startsWith('https:');
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    (secure ? https : http)
      .get(url, { agent: false, ...(secure ? { ca: certificate.cert } : {}) }, resolve)
      .on('error', reject);
  });
  let done = false;
  const ended = new Promise<void>((resolve) => {
    res.on('close', () => {
      done = true;
      resolve();
    });
  });
  // The server cuts the connection, so an error is expected here.
  res.on('error', () => undefined);
  await new Promise((resolve) => res.once('data', resolve));
  return { ended, isEnded: () => done };
}

function closed(socket: net.Socket): Promise<void> {
  socket.on('error', () => undefined);
  socket.resume();
  return new Promise((resolve) => {
    socket.on('close', () => {
      resolve();
    });
  });
}

describe('makeCertificate', () => {
  const now = new Date('2026-12-30T10:00:00Z');

  it('makes an EC P-256 certificate for 365 days with all names', async () => {
    const made = await makeCertificate({ address: '192.168.178.24' }, now);
    const x509 = new X509Certificate(made.cert);
    expect(x509.publicKey.asymmetricKeyType).toBe('ec');
    expect(x509.publicKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
    expect(new Date(x509.validFrom)).toEqual(now);
    expect(validUntil(made.cert)).toEqual(new Date(now.getTime() + 365 * DAY_MS));
    expect(x509.subjectAltName?.split(', ')).toEqual([
      'DNS:localhost',
      'IP Address:127.0.0.1',
      'IP Address:192.168.178.24',
    ]);
    expect(x509.verify(x509.publicKey)).toBe(true);
    expect(made.key).toMatch(/^-----BEGIN PRIVATE KEY-----/);
  });

  it('works without a network address', async () => {
    const made = await makeCertificate({}, now);
    expect(new X509Certificate(made.cert).subjectAltName).toBe(
      'DNS:localhost, IP Address:127.0.0.1',
    );
  });

  it('does not tell the name of the computer', async () => {
    const made = await makeCertificate({ address: '192.168.178.24' }, now);
    const x509 = new X509Certificate(made.cert);
    expect(x509.subject).toBe('CN=AI ToolBelt Remote Control');
    expect(x509.issuer).toBe('CN=AI ToolBelt Remote Control');
    expect(x509.subjectAltName).toBe(
      'DNS:localhost, IP Address:127.0.0.1, IP Address:192.168.178.24',
    );
  });

  it('has a SHA-256 fingerprint', () => {
    expect(fingerprint(certificate.cert)).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  it('needs a new one before the end, for another address and when it is broken', async () => {
    const address = '192.168.178.24';
    const { cert } = await makeCertificate({ address }, now);
    const daysLeft = (days: number): Date => new Date(now.getTime() + (365 - days) * DAY_MS);
    expect(needsNewCertificate(cert, address, now)).toBe(false);
    expect(needsNewCertificate(cert, undefined, now)).toBe(false);
    expect(needsNewCertificate(cert, address, daysLeft(15))).toBe(false);
    expect(needsNewCertificate(cert, address, daysLeft(13))).toBe(true);
    expect(needsNewCertificate(cert, '192.168.178.25', now)).toBe(true);
    expect(needsNewCertificate('broken', address, now)).toBe(true);
  });

  it('works in a bundle like the one of the extension, with all licenses', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt remote '));
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
    const outfile = path.join(dir, 'certificate.js');
    const root = path.join(__dirname, '..');
    const { metafile } = await esbuild.build({
      absWorkingDir: root,
      entryPoints: ['src/remote/certificate.ts'],
      outfile,
      bundle: true,
      minify: true,
      format: 'cjs',
      platform: 'node',
      target: 'node22',
      metafile: true,
      logLevel: 'silent',
    });
    const bundle = createRequire(__filename)(outfile) as typeof import('../src/remote/certificate');
    const made = await bundle.makeCertificate({}, now);
    expect(bundle.needsNewCertificate(made.cert, undefined, now)).toBe(false);
    const { dependencies } = JSON.parse(
      await fs.readFile(path.join(root, 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    // Fails when a package has no license text.
    expect(
      thirdPartyNotices(root, bundledPackages([metafile]), { missing: {}, additional: {} }),
    ).toContain(`selfsigned ${dependencies['selfsigned'] ?? ''} (MIT)`);
  });
});

describe('listenPublic', () => {
  it('answers HTTP and HTTPS on the same loopback port', async () => {
    const { port } = await start({ certificate });
    expect(await get(`http://127.0.0.1:${port}/a?b=1`)).toMatchObject({
      status: 200,
      body: 'hello /a?b=1',
    });
    expect(await get(`https://127.0.0.1:${port}/a?b=1`)).toMatchObject({
      status: 200,
      body: 'hello /a?b=1',
    });
  });

  it.each(['http', 'https'])('gets a large body over %s complete and in order', async (scheme) => {
    const handler: http.RequestListener = (req, res) => {
      const hash = createHash('sha256');
      req.on('data', (chunk: Buffer) => hash.update(chunk));
      req.on('end', () => res.end(hash.digest('hex')));
    };
    const { port } = await start({ certificate, handler });
    const body = randomBytes(3_000_000);
    const text = await new Promise<string>((resolve, reject) => {
      const request = (scheme === 'https' ? https : http).request(
        `${scheme}://127.0.0.1:${port}/`,
        { method: 'POST', agent: false, ca: certificate.cert },
        (res) => {
          res.once('data', (chunk: Buffer) => {
            resolve(chunk.toString());
          });
        },
      );
      request.on('error', reject);
      request.end(body);
    });
    expect(text).toBe(createHash('sha256').update(body).digest('hex'));
  });

  it('takes the next port when the first one is taken', async () => {
    const taken = await block(0);
    const port = taken ?? 0;
    const listener = await start({ port });
    expect(listener.port).toBeGreaterThan(port);
    expect(listener.port).toBeLessThan(port + 50);
  });

  it('takes exactly the port with one try', async () => {
    const taken = await block(0);
    await expect(start({ port: taken ?? 0, tries: 1 })).rejects.toMatchObject({
      code: 'ports-taken',
    });
  });

  it('stops at the last port and never uses a port below 1024', async () => {
    await block(65535);
    await expect(start({ port: 65535 })).rejects.toMatchObject({ code: 'ports-taken' });
    await expect(start({ port: 1023 })).rejects.toMatchObject({ code: 'wrong-port' });
  });

  it('closes a client that sends nothing after 10 s and serves the others', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { port } = await start();
    const silent = net.connect(port, '127.0.0.1');
    let isClosed = false;
    const end = closed(silent).then(() => (isClosed = true));
    await new Promise((resolve) => silent.once('connect', resolve));
    // Connections are taken in order, so the silent one is in when this answer is here.
    expect((await get(`http://127.0.0.1:${port}/`)).status).toBe(200);
    vi.advanceTimersByTime(9_999);
    expect((await get(`http://127.0.0.1:${port}/`)).status).toBe(200);
    expect(isClosed).toBe(false);
    vi.advanceTimersByTime(1);
    await end;
  });

  it('closes clients that stop in the middle of a request, but no event stream', async () => {
    const { port } = await start({
      certificate,
      handler: stream,
    });
    const events = [
      await openStream(`http://127.0.0.1:${port}/`),
      await openStream(`https://127.0.0.1:${port}/`),
    ];
    const half = net.connect(port, '127.0.0.1');
    half.write('GET / HTTP/1.1\r\nHost: ');
    const halfHandshake = net.connect(port, '127.0.0.1');
    halfHandshake.write(Buffer.from([0x16, 0x03]));
    const quiet = tls.connect({ port, host: '127.0.0.1', ca: certificate.cert });
    await Promise.all([closed(half), closed(halfHandshake), closed(quiet)]);
    expect(events.map((event) => event.isEnded())).toEqual([false, false]);
  });

  it('goes on after a client that cuts the connection', async () => {
    const { port } = await start({ certificate });
    for (const bytes of [[], [0x47], [0x16, 0x03]]) {
      const socket = net.connect(port, '127.0.0.1');
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.write(Buffer.from(bytes));
      socket.resetAndDestroy();
    }
    expect((await get(`https://127.0.0.1:${port}/`)).status).toBe(200);
  });

  it('ends open event streams on close, and the port is free again', async () => {
    const listener = await start({ certificate, handler: stream });
    const { port } = listener;
    const events = [
      await openStream(`http://127.0.0.1:${port}/`),
      await openStream(`https://127.0.0.1:${port}/`),
    ];
    const before = performance.now();
    await listener.close();
    expect(performance.now() - before).toBeLessThan(1_000);
    await Promise.all(events.map((event) => event.ended));
    expect((await start({ port, tries: 1 })).port).toBe(port);
  });

  it('refuses HTTPS without a certificate and takes a new one without a restart', async () => {
    const listener = await start();
    const url = `https://127.0.0.1:${listener.port}/`;
    await expect(get(url)).rejects.toThrow();
    listener.setCertificate(certificate);
    expect((await get(url)).status).toBe(200);

    const next = await makeCertificate({}, new Date());
    listener.setCertificate(next);
    await expect(get(url)).rejects.toThrow();
    expect((await get(url, { ca: next.cert })).status).toBe(200);

    listener.setCertificate(undefined);
    await expect(get(url, { ca: next.cert })).rejects.toThrow();
    expect((await get(`http://127.0.0.1:${listener.port}/`)).status).toBe(200);
  });

  it.each(['0.0.0.0', '::', 'localhost'])('never listens on "%s"', async (address) => {
    const listener = await start();
    await expect(listener.setAddress(address)).rejects.toMatchObject({ code: 'wrong-address' });
    expect((await start({ address })).addressError).toMatchObject({ code: 'wrong-address' });
  });

  it('goes on with loopback when the network address cannot be taken', async () => {
    // From the range for documentation: no computer has it.
    const address = '192.0.2.1';
    const listener = await start({ address });
    expect(listener.addressError).toMatchObject({ code: 'EADDRNOTAVAIL' });
    await expect(listener.setAddress(address)).rejects.toMatchObject({ code: 'EADDRNOTAVAIL' });
    expect((await get(`http://127.0.0.1:${listener.port}/`)).status).toBe(200);
  });
});

describe.skipIf(!hasNetwork)('listenPublic on the network address', () => {
  it('sends HTTP to HTTPS with the same host, port and path', async () => {
    const listener = await start({ address: NETWORK, certificate });
    const { port } = listener;
    expect(listener.addressError).toBeUndefined();
    expect(await get(`http://${NETWORK}:${port}/a?b=1`)).toEqual({
      status: 308,
      location: `https://${NETWORK}:${port}/a?b=1`,
      // Without this, a browser goes to HTTPS for ever, also when HTTPS is off again.
      cache: 'no-store',
      body: '',
    });
    expect((await get(`https://${NETWORK}:${port}/a`)).body).toBe('hello /a');
    expect((await get(`http://127.0.0.1:${port}/`)).status).toBe(200);
  });

  it('never sends a browser to another site', async () => {
    const { port } = await start({ address: NETWORK, certificate });
    const url = `http://${NETWORK}:${port}/a`;
    for (const host of ['evil.example', `127.0.0.1:${port}`, `${NETWORK}:1`]) {
      expect((await get(url, { headers: { Host: host } })).location).toBe(
        `https://${NETWORK}:${port}/a`,
      );
    }
    for (const path of ['http://evil.example/', '//evil.example/']) {
      const { location } = await get(url, { path });
      expect(new URL(location ?? '').host).toBe(`${NETWORK}:${port}`);
    }
  });

  it('answers HTTP without a certificate', async () => {
    const { port } = await start({ address: NETWORK });
    expect((await get(`http://${NETWORK}:${port}/`)).status).toBe(200);
  });

  it('ends open connections when HTTPS is turned on', async () => {
    const listener = await start({ address: NETWORK, handler: stream });
    const event = await openStream(`http://${NETWORK}:${listener.port}/`);
    listener.setCertificate(certificate);
    await event.ended;
    expect((await get(`http://${NETWORK}:${listener.port}/`)).status).toBe(308);
  });

  it('adds and removes only the network address', async () => {
    const listener = await start({ handler: stream });
    const { port } = listener;
    const local = await openStream(`http://127.0.0.1:${port}/`);
    await expect(get(`http://${NETWORK}:${port}/`)).rejects.toThrow();
    await listener.setAddress(NETWORK);
    const remote = await openStream(`http://${NETWORK}:${port}/`);
    // The same address again changes nothing.
    await listener.setAddress(NETWORK);
    expect(remote.isEnded()).toBe(false);

    await listener.setAddress(undefined);
    await remote.ended;
    await expect(get(`http://${NETWORK}:${port}/`)).rejects.toThrow();
    expect(local.isEnded()).toBe(false);
  });

  it('goes on with loopback when the network address has too many connections', async () => {
    const { port } = await start({ address: NETWORK });
    const sockets = Array.from({ length: 100 }, () => net.connect(port, NETWORK));
    await Promise.all(
      sockets.map((socket) => new Promise((resolve) => socket.once('connect', resolve))),
    );
    await expect(get(`http://${NETWORK}:${port}/`)).rejects.toThrow();
    expect((await get(`http://127.0.0.1:${port}/`)).status).toBe(200);

    for (const socket of sockets) {
      socket.destroy();
    }
    await vi.waitFor(async () => {
      expect((await get(`http://${NETWORK}:${port}/`)).status).toBe(200);
    });
  });

  it('forgets the error of the start when a later address works', async () => {
    const listener = await start({ address: '192.0.2.1' });
    expect(listener.addressError).toBeDefined();
    await listener.setAddress(NETWORK);
    expect(listener.addressError).toBeUndefined();
  });

  it('leaves nothing open when it is closed while an address is added', async () => {
    const listener = await start();
    const adding = listener.setAddress(NETWORK);
    await listener.close();
    await adding;
    expect(await block(listener.port, NETWORK)).toBe(listener.port);
  });

  it('tells when the port is taken on the network address', async () => {
    const listener = await start();
    await block(listener.port, NETWORK);
    await expect(listener.setAddress(NETWORK)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect((await get(`http://127.0.0.1:${listener.port}/`)).status).toBe(200);
  });
});
