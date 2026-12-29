// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Sends a request with node:http and node:https. It decides at every redirect what may go to the next host,
// and ends every request: after an answer or an error there is no socket and no timer left.
//
// http.request and https.request are always called through their modules, and without an own agent: VS Code
// replaces both functions, so its proxy and certificate settings apply. The headers are an object: the
// proxy code of VS Code writes the request again and would lose headers that are given as a list.
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP, type Socket } from 'node:net';
import zlib from 'node:zlib';

import { type ApiRequest, hostOf } from './build';
import { type Coding, codingsOf } from './responseView';
import {
  type ApiResponse,
  MAX_REDIRECTS,
  MAX_RESPONSE_BYTES,
  SEND_IDLE_MS,
  type SendErrorId,
} from './types';

export type { ApiResponse, SendErrorId } from './types';

const ACCEPT_ENCODING = 'gzip, deflate, br';
/** Like cURL. Normal servers use one. */
const MAX_CODINGS = 5;
/** The body is sent in parts, so a slow upload is not taken for a request without data. */
const PART_BYTES = 64 * 1024;
/** The time without data is counted in this many steps, so it can be up to one step longer. */
const IDLE_STEPS = 10;
const MAX_DECODINGS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Never for another host, also when their value is typed. */
const LOGIN_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];
/** Not from the text of the request: they would not fit to the body that is sent. */
const LENGTH_HEADERS = new Set(['content-length', 'transfer-encoding', 'trailer']);
/** They describe a body, so they go with it. */
const BODY_HEADERS = new Set([
  'content-type',
  'content-encoding',
  'content-language',
  'content-location',
]);
/** Codes of a write after the server closed the connection. */
const CLOSED_BY_SERVER = new Set(['EPIPE', 'ECONNRESET']);

export class SendError extends Error {
  override readonly name = 'SendError';

  /** The message is English and has technical details. Texts for the user belong to the id. */
  constructor(
    readonly id: SendErrorId,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface SendOptions {
  signal: AbortSignal;
  /** The request ends when nothing moves for this time. */
  idleMs?: number;
  /** For the answer, before unpacking and after every layer. */
  maxBytes?: number;
  /**
   * Called with the origin of the first address and of every redirect, before there is a connection.
   * After a "false" the request ends, also for a redirect that would not be followed.
   */
  isAllowedHost?: (origin: string) => boolean;
}

type Hop = Pick<
  ApiRequest,
  | 'method'
  | 'url'
  | 'headers'
  | 'body'
  | 'secretHeaders'
  | 'secretInBody'
  | 'secretTexts'
  | 'hiddenHost'
>;
type Head = Pick<ApiResponse, 'httpVersion' | 'status' | 'statusText' | 'headers'>;
type Limits = Required<SendOptions>;
type Answer = { next: Hop } | { head: Head; body: Uint8Array };

type HostSecrets = Pick<ApiRequest, 'hiddenHost' | 'secretTexts'>;

/**
 * The host of the address of a request for the text of an error. It never has a host that comes from a
 * "secret", "dotenv" or "env" placeholder: the name of a host is in small letters, so masking by value would
 * not find it. A host without such a placeholder is shown, also when a secret text is a part of it by
 * chance: the user must see it to allow it.
 */
export function shownHost(url: string, request: HostSecrets): string {
  return request.hiddenHost ? shownRedirectHost(url, request) : new URL(url).origin;
}

/** Like shownHost, for a host that a server chose: it can have any secret text of the request. */
function shownRedirectHost(url: string, { hiddenHost, secretTexts }: HostSecrets): string {
  const { origin, hostname } = new URL(url);
  if (
    hiddenHost &&
    (hostname === hiddenHost.hostname || hostname.endsWith('.' + hiddenHost.hostname))
  ) {
    return 'the host of ' + hiddenHost.source;
  }
  return hasSecretText([origin], secretTexts) ? 'this host' : origin;
}

/** All errors are a SendError. */
export async function sendRequest(
  request: ApiRequest,
  {
    signal,
    idleMs = SEND_IDLE_MS,
    maxBytes = MAX_RESPONSE_BYTES,
    isAllowedHost = () => true,
  }: SendOptions,
): Promise<ApiResponse> {
  const start = performance.now();
  const limits = { signal, idleMs, maxBytes, isAllowedHost };
  if (!URL.canParse(request.url)) {
    // Without the address: it can have a secret.
    throw new SendError('network', 'The address is not valid');
  }
  let hop: Hop = { ...request, url: withoutLogin(new URL(request.url)) };
  const origin = hostOf(hop.url);
  if (!isAllowedHost(origin)) {
    throw new SendError('forbiddenHost', 'The request may not go to ' + shownHost(origin, hop));
  }
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const answer = await exchange(hop, limits);
    if ('next' in answer) {
      hop = answer.next;
      continue;
    }
    const { head } = answer;
    return {
      ...head,
      body: await unpack(answer.body, codingsOf(head.headers) ?? [], limits),
      durationMs: Math.round(performance.now() - start),
      url: hop.url,
      redirects,
    };
  }
  throw new SendError('tooManyRedirects', 'More than ' + String(MAX_REDIRECTS) + ' redirects');
}

/** Where an answer leads to. undefined: it is no redirect that can be followed. */
function redirectOf(
  hop: Hop,
  { status, headers }: Head,
): { location: string; target: URL } | undefined {
  const location = headers.find(([name]) => name.toLowerCase() === 'location')?.[1];
  if (!REDIRECTS.has(status) || location === undefined || !URL.canParse(location, hop.url)) {
    return undefined;
  }
  const target = new URL(location, hop.url);
  return target.protocol === 'http:' || target.protocol === 'https:'
    ? { location, target }
    : undefined;
}

/** The next request of a redirect. undefined: the redirect itself is the answer. */
function nextHop(hop: Hop, head: Head): Hop | undefined {
  const redirect = redirectOf(hop, head);
  if (!redirect) {
    return undefined;
  }
  const { location, target } = redirect;
  const { status } = head;
  const url = withoutLogin(target);
  const { method } = hop;
  // Like a browser.
  const isGet =
    status === 303 ? method !== 'GET' && method !== 'HEAD' : status < 303 && method === 'POST';
  const next: Hop = isGet
    ? {
        ...hop,
        url,
        method: 'GET',
        headers: hop.headers.filter(([name]) => !BODY_HEADERS.has(name.toLowerCase())),
        body: new Uint8Array(),
        secretInBody: false,
      }
    : { ...hop, url };
  if (hostOf(url) === hostOf(hop.url)) {
    return next;
  }
  if (next.secretInBody || hasSecretText(addressTexts(location, hop.url), hop.secretTexts)) {
    return undefined;
  }
  // They do not come back, also when a later redirect leads to the first host. An own Host header is
  // only right for the first host.
  const dropped = new Set([...LOGIN_HEADERS, 'host', ...hop.secretHeaders]);
  return { ...next, headers: next.headers.filter(([name]) => !dropped.has(name.toLowerCase())) };
}

/** The texts of a redirect address that must not have a secret. */
function addressTexts(location: string, from: string): string[] {
  const target = new URL(location, from);
  if (target.hostname !== new URL(from).hostname) {
    return [location, target.href];
  }
  // Only the scheme or the port changes. The host name can come from a secret, but this host knows it.
  const { username, password, port, pathname, search, hash } = target;
  return [username + ':' + password, port, pathname + search + hash];
}

/** Also finds a secret that is percent-encoded several times, for example in an address in the query. */
function hasSecretText(addresses: readonly string[], secrets: readonly string[]): boolean {
  const found = new Set<string>();
  let current = addresses;
  for (let round = 0; round <= MAX_DECODINGS; round++) {
    for (const text of current) {
      found.add(comparable(text));
    }
    current = current.map(decodePercent);
  }
  return secrets.some((secret) => {
    const text = comparable(secret);
    return [...found].some((address) => address.includes(text));
  });
}

/**
 * In a query, "+" can be a space or a plus, also both in one text, so they count as the same. The case does
 * not count: a host is always in small letters, and "%2f" is the same as "%2F".
 */
function comparable(text: string): string {
  return text.replaceAll('+', ' ').toLowerCase();
}

function decodePercent(text: string): string {
  return text.replace(/(?:%[\da-f]{2})+/gi, (part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      // Not UTF-8. The normal characters in it can still be a secret.
      return part.replace(/%[0-7][\da-f]/gi, (char) => decodeURIComponent(char));
    }
  });
}

function withoutLogin(url: URL): string {
  url.username = '';
  url.password = '';
  return url.href;
}

/** One request. It settles after everything is closed, and ignores all that comes later. */
function exchange(hop: Hop, { signal, idleMs, maxBytes, isAllowedHost }: Limits): Promise<Answer> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelled());
      return;
    }
    const url = new URL(hop.url);
    const isSecure = url.protocol === 'https:';
    const host = url.hostname + ':' + (url.port || (isSecure ? '443' : '80'));
    let request: http.ClientRequest | undefined;
    let socket: Socket | undefined;
    let isDone = false;
    let hasAnswer = false;
    let idleSteps = 0;
    let movedBytes = 0;

    const end = (settle: () => void) => {
      if (isDone) {
        return;
      }
      isDone = true;
      clearInterval(timer);
      signal.removeEventListener('abort', cancel);
      // Without a socket yet, the "socket" event below ends the request. Newer versions of Node.js would
      // else keep the new connection open for later requests.
      if (socket) {
        request?.destroy();
        // After a full answer, the request does not own its socket any more.
        socket.destroy();
      }
      settle();
    };
    const fail = (id: SendErrorId, message: string, cause?: unknown, from = host) => {
      end(() => {
        reject(new SendError(id, from + ': ' + message, { cause }));
      });
    };
    const cancel = () => {
      end(() => {
        reject(cancelled());
      });
    };
    const touch = () => {
      idleSteps = 0;
    };
    const timer = setInterval(() => {
      // Node.js has no event for a part of the headers, and 1xx answers are no answer. Both are data.
      const bytesRead = socket?.bytesRead ?? 0;
      const bytes = bytesRead + (socket?.bytesWritten ?? 0);
      if (bytes !== movedBytes) {
        movedBytes = bytes;
        touch();
      }
      if (!hasAnswer && bytesRead > maxBytes) {
        // For example 1xx answers without an end.
        fail('tooBig', tooBigText(maxBytes));
      } else if (++idleSteps > IDLE_STEPS) {
        fail('timeout', 'No data for ' + String(idleMs) + ' ms');
      }
    }, idleMs / IDLE_STEPS);
    signal.addEventListener('abort', cancel);

    const receive = (response: IncomingMessage) => {
      touch();
      // Also for a redirect that is followed: its connection is closed, and that can be an error event.
      response.on('error', (error) => {
        fail('broken', detailsOf(error), error);
      });
      const head = headOf(response);
      const origin = redirectOf(hop, head)?.target.origin;
      if (origin !== undefined && !isAllowedHost(origin)) {
        const text = 'The redirect may not go to ' + shownRedirectHost(origin, hop);
        fail('forbiddenHost', text, undefined, shownRedirectHost(hop.url, hop));
        return;
      }
      const next = nextHop(hop, head);
      if (next) {
        end(() => {
          resolve({ next });
        });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        touch();
        size += chunk.length;
        if (size > maxBytes) {
          fail('tooBig', tooBigText(maxBytes));
        } else if (!isDone) {
          chunks.push(chunk);
        }
      });
      response.on('end', () => {
        end(() => {
          resolve({ head, body: Buffer.concat(chunks) });
        });
      });
      response.on('close', () => {
        fail('broken', 'The connection was closed before the end');
      });
    };

    // The options of the global agent win over the ones of a request.
    if (isSecure && https.globalAgent.options.rejectUnauthorized === false) {
      fail('certificate', 'The global agent has rejectUnauthorized: false, so nothing is checked');
      return;
    }

    try {
      const sent = (isSecure ? https : http).request(url, {
        method: hop.method,
        headers: headersOf(hop),
        // Without the name, Node.js checks the certificate for the name in an own Host header. The check is
        // on by default, but NODE_TLS_REJECT_UNAUTHORIZED can change the default.
        ...(isSecure ? { servername: serverName(url), rejectUnauthorized: true } : {}),
      });
      request = sent;
      sent.on('socket', (value) => {
        if (isDone) {
          sent.destroy();
          value.destroy();
          return;
        }
        socket = value;
        value.once('connect', touch);
        // Before the first byte. The proxy code of VS Code takes the host out of an own Host header, so the
        // request would go to a host that nobody agreed to. A proxy ignores such a header anyway.
        if (/^http:/i.test(sent.path) && hostOf(sent.path) !== url.origin) {
          fail('network', 'An own Host header cannot go through a proxy');
        } else if (hop.body.length > 0) {
          keepAnswer(value);
          sendBody(sent, hop.body, touch);
        }
      });
      sent.on('response', (response) => {
        hasAnswer = true;
        receive(response);
      });
      // This stays for the whole life of the request: an "error" event without a listener ends the process.
      sent.on('error', (error) => {
        // A server can answer and close before it has the whole body. Then the answer counts.
        if (!hasAnswer) {
          fail(errorId(error), detailsOf(error), error);
        }
      });
      sent.on('close', () => {
        if (!hasAnswer) {
          fail('network', 'The connection was closed without an answer');
        }
      });
      if (hop.body.length === 0) {
        sent.end();
      }
    } catch (error) {
      // For example a header that Node.js refuses.
      fail('network', detailsOf(error), error);
    }
  });
}

/**
 * Not before there is a socket: for a proxy, VS Code makes the headers again at that time. Node.js would
 * then send them a second time, in the middle of a body that was started before.
 */
function sendBody(request: http.ClientRequest, body: Uint8Array, touch: () => void): void {
  const sendFrom = (start: number) => {
    if (start >= body.length) {
      request.end();
      return;
    }
    request.write(body.subarray(start, start + PART_BYTES), (error) => {
      if (!error && !request.destroyed) {
        touch();
        sendFrom(start + PART_BYTES);
      }
    });
  };
  sendFrom(0);
}

/**
 * A server can answer and close before it has the whole body, for example with 413. The next write then
 * fails, and Node.js would destroy the socket with the answer in it. So such a write just never ends: the
 * read side gets the answer, or the end or the error of the connection, and that settles the request.
 * Limits: the answer is still lost when the system drops received data after a reset, for example on
 * Windows, and with TLS through an https proxy.
 */
function keepAnswer(socket: Socket): void {
  const hold =
    (callback: (error?: Error | null) => void) =>
    (error?: Error | null): void => {
      if (!error || !CLOSED_BY_SERVER.has(codeOf(error))) {
        callback(error);
      }
    };
  const write = socket._write.bind(socket);
  socket._write = (chunk, encoding, callback) => {
    write(chunk, encoding, hold(callback));
  };
  // Node.js writes the headers and the first part of the body together.
  const writeAll = socket._writev?.bind(socket);
  if (writeAll) {
    socket._writev = (chunks, callback) => {
      writeAll(chunks, hold(callback));
    };
  }
}

/** Names as they are written. Headers with the same name stand together. */
function headersOf({ headers, body }: Hop): http.OutgoingHttpHeaders {
  const byName = new Map<string, { name: string; values: string[] }>();
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    if (!LENGTH_HEADERS.has(key)) {
      const entry = byName.get(key) ?? { name, values: [] };
      // Node.js writes one byte per character.
      entry.values.push(Buffer.from(value, 'utf8').toString('latin1'));
      byName.set(key, entry);
    }
  }
  const add = (name: string, value: string) => {
    if (!byName.has(name.toLowerCase())) {
      byName.set(name.toLowerCase(), { name, values: [value] });
    }
  };
  // A part of a packed body cannot be unpacked.
  add('Accept-Encoding', byName.has('range') ? 'identity' : ACCEPT_ENCODING);
  // Else Node.js keeps the connection open for later requests.
  add('Connection', 'close');
  if (body.length > 0) {
    add('Content-Length', String(body.length));
  }
  // Without a prototype, "__proto__" is a normal name.
  const result = Object.create(null) as http.OutgoingHttpHeaders;
  for (const { name, values } of byName.values()) {
    result[name] = values.length === 1 ? values[0] : values;
  }
  return result;
}

/** The name for TLS. An IP address is not allowed there: "" means that the address is checked. */
function serverName({ hostname }: URL): string {
  return hostname.startsWith('[') || isIP(hostname) !== 0 ? '' : hostname;
}

function headOf(response: IncomingMessage): Head {
  const { rawHeaders } = response;
  const headers: [string, string][] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    headers.push([rawHeaders[index] ?? '', readBytes(rawHeaders[index + 1] ?? '')]);
  }
  return {
    httpVersion: response.httpVersion,
    status: response.statusCode ?? 0,
    statusText: readBytes(response.statusMessage ?? ''),
    headers,
  };
}

/** Node.js gives one character per byte. */
function readBytes(value: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      Buffer.from(value, 'latin1'),
    );
  } catch {
    return value;
  }
}

async function unpack(
  packed: Uint8Array,
  codings: readonly Coding[],
  { signal, maxBytes }: Limits,
): Promise<Uint8Array> {
  // An answer to HEAD has the header but no body.
  if (packed.length === 0) {
    return packed;
  }
  if (codings.length > MAX_CODINGS) {
    throw new SendError('broken', 'The body is packed more than ' + String(MAX_CODINGS) + ' times');
  }
  let body = packed;
  for (const coding of codings.toReversed()) {
    body = await unpackLayer(body, coding, signal, maxBytes);
  }
  return body;
}

/** The limit is for every layer: small data can become big in the middle and small again at the end. */
function unpackLayer(
  data: Uint8Array,
  coding: Coding,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelled());
      return;
    }
    // zlib cannot be stopped. It ends soon, because its result is limited.
    const cancel = () => {
      reject(cancelled());
    };
    signal.addEventListener('abort', cancel, { once: true });
    unzipperOf(coding, data)(data, { maxOutputLength: maxBytes }, (error, result) => {
      signal.removeEventListener('abort', cancel);
      if (!error) {
        resolve(result);
      } else if (codeOf(error) === 'ERR_BUFFER_TOO_LARGE') {
        reject(new SendError('tooBig', tooBigText(maxBytes), { cause: error }));
      } else {
        const message = 'Cannot unpack ' + coding + ': ' + detailsOf(error);
        reject(new SendError('broken', message, { cause: error }));
      }
    });
  });
}

type Unzipper = (
  data: Uint8Array,
  options: { maxOutputLength: number },
  callback: (error: Error | null, result: Uint8Array) => void,
) => void;

function unzipperOf(coding: Coding, data: Uint8Array): Unzipper {
  if (coding === 'gzip') {
    return zlib.gunzip;
  }
  if (coding === 'br') {
    return zlib.brotliDecompress;
  }
  // Some servers send "deflate" without the zlib header. The first byte of the header ends with an 8.
  return ((data[0] ?? 0) & 0x0f) === 8 ? zlib.inflate : zlib.inflateRaw;
}

/** An error before the answer. */
function errorId(error: Error): SendErrorId {
  const code = codeOf(error);
  if (code === 'HPE_HEADER_OVERFLOW') {
    return 'tooBig';
  }
  // HPE_INVALID_EOF_STATE: the server closed in the middle of the headers.
  if (code.startsWith('HPE_') && code !== 'HPE_INVALID_EOF_STATE') {
    return 'broken';
  }
  return isCertificateCode(code) ? 'certificate' : 'network';
}

/**
 * The codes of the certificate check of Node.js, for example DEPTH_ZERO_SELF_SIGNED_CERT. Codes with
 * ERR_SSL are messages of the server, for example that it wants a certificate of the client.
 */
function isCertificateCode(code: string): boolean {
  return (
    !code.startsWith('ERR_SSL_') &&
    /CERT|CRL|^UNABLE_TO_|^INVALID_(?:CA|PURPOSE)$|^PATH_LENGTH_EXCEEDED$|^HOSTNAME_MISMATCH$/.test(
      code,
    )
  );
}

function codeOf(error: Error): string {
  return (error as NodeJS.ErrnoException).code ?? '';
}

function detailsOf(error: unknown): string {
  // A name with several addresses: the error itself has no text.
  if (error instanceof AggregateError) {
    return error.errors.map(detailsOf).join(', ');
  }
  return error instanceof Error ? error.message : String(error);
}

function cancelled(): SendError {
  return new SendError('cancelled', 'Cancelled');
}

function tooBigText(maxBytes: number): string {
  return 'The response is bigger than ' + String(maxBytes) + ' bytes';
}
