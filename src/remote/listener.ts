// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The public port of the remote control: HTTP and HTTPS on one port, on loopback and on at most one
 * address of the local network. No `vscode` import, so it can be tested with real clients.
 */

import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';

import type { Certificate } from './certificate';
import { RemoteProblem } from './remoteProblem';

const LOOPBACK = '127.0.0.1';
const MIN_PORT = 1024;
const MAX_PORT = 65_535;
/** First byte of a TLS connection (handshake). No HTTP request starts with it. */
const TLS_HANDSHAKE = 0x16;

/** Time for the first byte, for the TLS handshake and for the head of a request. */
const HEAD_TIMEOUT_MS = 10_000;

/**
 * Per address. A phone needs less than 10. Without a limit, one client in the network could use up
 * the file handles of all extensions. Loopback has its own limit, so it goes on.
 */
const MAX_CONNECTIONS = 100;

/**
 * Limits for slow clients. They end when the request is complete, so an answer (event stream) can
 * stay open for hours.
 */
const LIMITS: http.ServerOptions = {
  headersTimeout: HEAD_TIMEOUT_MS,
  // The page waits 120 s for a message with pictures, for example over a slow mobile network.
  requestTimeout: 130_000,
  connectionsCheckingInterval: 2_000,
};

export interface Listener {
  port: number;
  /** Why the network address is not in use: the error of the start or of the last `setAddress`. */
  addressError?: Error;
  /** Adds or removes the network address without a restart. */
  setAddress(address: string | undefined): Promise<void>;
  /** undefined = HTTPS off. Turning HTTPS on or off ends all open connections. */
  setCertificate(certificate: Certificate | undefined): void;
  close(): Promise<void>;
}

/** One address with its open connections. */
interface Endpoint {
  port: number;
  dropConnections(): void;
  close(): Promise<void>;
}

/**
 * These servers never listen: they get their connections from an endpoint. Node.js starts the check
 * of the time limits with this event, so without it a slow client could stay for ever.
 */
function startLimits<T extends http.Server | https.Server>(server: T): T {
  server.emit('listening');
  return server;
}

function createHttps(certificate: Certificate, handler: http.RequestListener): https.Server {
  return startLimits(
    https.createServer(
      {
        ...LIMITS,
        key: certificate.key,
        cert: certificate.cert,
        handshakeTimeout: HEAD_TIMEOUT_MS,
      },
      handler,
    ),
  );
}

/** Reads the first byte of a connection and gives the connection to the server for it. */
function route(socket: net.Socket, choose: (isTls: boolean) => net.Server | undefined): void {
  // A phone that leaves the Wi-Fi cuts the connection. Without a listener this is a crash.
  socket.on('error', () => undefined);
  const timer = setTimeout(() => {
    socket.destroy();
  }, HEAD_TIMEOUT_MS);
  socket.once('close', () => {
    clearTimeout(timer);
  });
  socket.once('data', (chunk: Buffer) => {
    clearTimeout(timer);
    const isTls = chunk[0] === TLS_HANDSHAKE;
    const server = choose(isTls);
    if (server === undefined) {
      socket.destroy();
      return;
    }
    socket.pause();
    socket.unshift(chunk);
    server.emit('connection', socket);
    // TLS reads the bytes that are put back by itself. Here they would get lost.
    if (!isTls) {
      socket.resume();
    }
  });
}

async function listenOn(
  address: string,
  port: number,
  choose: (isTls: boolean) => net.Server | undefined,
): Promise<Endpoint> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer({ noDelay: true }, (socket) => {
    sockets.add(socket);
    socket.once('close', () => {
      sockets.delete(socket);
    });
    route(socket, choose);
  });
  server.maxConnections = MAX_CONNECTIONS;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, address, () => {
      server.off('error', reject);
      resolve();
    });
  });
  // For example too many open files: this connection fails, the next one can work again.
  server.on('error', () => undefined);
  const dropConnections = (): void => {
    for (const socket of sockets) {
      socket.destroy();
    }
  };
  return {
    port,
    dropConnections,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        dropConnections();
      }),
  };
}

/** Windows answers EACCES for a port that it keeps for other programs, like Hyper-V. */
function isPortTaken(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EADDRINUSE' || code === 'EACCES';
}

async function listenOnLoopback(
  first: number,
  tries: number,
  choose: (isTls: boolean) => net.Server | undefined,
): Promise<Endpoint> {
  const last = Math.min(first + tries - 1, MAX_PORT);
  for (let port = first; port <= last; port++) {
    try {
      return await listenOn(LOOPBACK, port, choose);
    } catch (error) {
      if (!isPortTaken(error)) {
        throw error;
      }
    }
  }
  throw new RemoteProblem('ports-taken', first, last);
}

/** tries = 1: exactly this port (takeover). tries = 50: the next free one. */
export async function listenPublic(options: {
  port: number;
  tries: number;
  address?: string;
  certificate?: Certificate;
  handler: http.RequestListener;
}): Promise<Listener> {
  const { handler } = options;
  if (!Number.isInteger(options.port) || options.port < MIN_PORT || options.port > MAX_PORT) {
    throw new RemoteProblem('wrong-port', MIN_PORT, MAX_PORT);
  }

  let secure =
    options.certificate === undefined ? undefined : createHttps(options.certificate, handler);
  let network: (Endpoint & { address: string }) | undefined;
  let isClosed = false;

  const plain = startLimits(http.createServer(LIMITS, handler));
  const redirect = startLimits(
    http.createServer(LIMITS, (req, res) => {
      // Always the own address, never the Host header: nobody can send a browser to another site.
      const origin = `https://${network?.address ?? LOOPBACK}:${loopback.port}`;
      const path = req.url?.startsWith('/') === true ? req.url : '/';
      res.writeHead(308, {
        Location: `${origin}${path}`,
        'Content-Length': 0,
        // A browser keeps a 308 for ever, but the user can turn HTTPS off again.
        'Cache-Control': 'no-store',
      });
      res.end();
    }),
  );
  const closeServers = (): void => {
    plain.close();
    redirect.close();
    secure?.close();
  };

  let loopback: Endpoint;
  try {
    // The port forwarding of VS Code connects with HTTP from this computer: never redirect here.
    loopback = await listenOnLoopback(options.port, options.tries, (isTls) =>
      isTls ? secure : plain,
    );
  } catch (error) {
    closeServers();
    throw error;
  }

  const changeAddress = async (address: string | undefined): Promise<void> => {
    if (isClosed || address === network?.address) {
      return;
    }
    // The old address goes first: the user does not want it any more, also when the new one fails.
    const old = network;
    network = undefined;
    await old?.close();
    if (address === undefined) {
      return;
    }
    if (!net.isIPv4(address) || address === '0.0.0.0') {
      throw new RemoteProblem('wrong-address');
    }
    const endpoint = await listenOn(address, loopback.port, (isTls) =>
      isTls ? secure : secure === undefined ? plain : redirect,
    );
    network = { ...endpoint, address };
  };

  // One change after the other, so no address stays open when two changes come at the same time.
  let queue: Promise<void> = Promise.resolve();
  const inOrder = (change: () => Promise<void>): Promise<void> => {
    const result = queue.then(change);
    queue = result.catch(() => undefined);
    return result;
  };

  const listener: Listener = {
    port: loopback.port,
    setAddress: (address) =>
      inOrder(async () => {
        delete listener.addressError;
        try {
          await changeAddress(address);
        } catch (error) {
          listener.addressError = error instanceof Error ? error : new Error(String(error));
          throw error;
        }
      }),
    setCertificate: (certificate) => {
      if (isClosed) {
        return;
      }
      if (certificate !== undefined && secure !== undefined) {
        secure.setSecureContext({ key: certificate.key, cert: certificate.cert });
        return;
      }
      if (certificate === undefined && secure === undefined) {
        return;
      }
      const old = secure;
      secure = certificate === undefined ? undefined : createHttps(certificate, handler);
      old?.close();
      // Nobody stays on the old protocol. The page connects again by itself.
      loopback.dropConnections();
      network?.dropConnections();
    },
    close: () => {
      isClosed = true;
      return inOrder(async () => {
        await Promise.all([loopback.close(), network?.close()]);
        network = undefined;
        closeServers();
      });
    },
  };
  // Loopback works also without the network address. The caller finds the error in `addressError`.
  await listener.setAddress(options.address).catch(() => undefined);
  return listener;
}
