// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * HTTP side of the window server: checks the token and answers `GET /v1/tools` and
 * `POST /v1/call`. No `vscode` import, so it can be tested with a real HTTP client.
 */

import { timingSafeEqual } from 'node:crypto';
import * as http from 'node:http';

import {
  BRIDGE_PROTOCOL,
  MAX_BODY_BYTES,
  type BridgeToolDefinition,
  type CallResponse,
  type ToolsResponse,
} from './protocol';

/** Longer client names are not from an agent that we know. */
const MAX_CLIENT_LENGTH = 100;

export interface BridgeApi {
  /** Finds the environment of a token; undefined = not allowed. */
  resolveToken(token: string): string | undefined;
  tools: readonly BridgeToolDefinition[];
  /** Runs a tool for the environment of the token. */
  callTool(
    environment: string,
    name: string,
    args: Record<string, unknown>,
    client: string | undefined,
  ): Promise<CallResponse>;
}

/** Compares in constant time, so the token cannot be guessed by timing. */
export function tokensEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

class BodyTooLargeError extends Error {}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BodyTooLargeError());
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

export function createBridgeHandler(
  api: BridgeApi,
): (req: http.IncomingMessage, res: http.ServerResponse) => void {
  return (req, res) => {
    void handle(api, req, res).catch(() => {
      if (!res.headersSent) {
        send(res, 500, { error: 'Internal error.' });
      }
    });
  };
}

async function handle(
  api: BridgeApi,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  // Browsers send an Origin header. The bridge is only for mcp.js, never for web pages.
  if (req.headers.origin !== undefined) {
    send(res, 403, { error: 'Forbidden.' });
    return;
  }
  const auth = req.headers.authorization ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
  const environment = token === '' ? undefined : api.resolveToken(token);
  if (environment === undefined) {
    send(res, 401, { error: 'Unauthorized.' });
    return;
  }

  if (req.method === 'GET' && req.url === '/v1/tools') {
    const body: ToolsResponse = { protocol: BRIDGE_PROTOCOL, tools: [...api.tools] };
    send(res, 200, body);
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/call') {
    let request: unknown;
    try {
      request = JSON.parse(await readBody(req));
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        res.setHeader('Connection', 'close');
        send(res, 413, { error: 'Request too large.' });
        return;
      }
      send(res, 400, { error: 'Bad request.' });
      return;
    }
    const r = request as Record<string, unknown> | null;
    const name = r?.['name'];
    const args: unknown = r?.['arguments'] ?? {};
    const client = r?.['client'];
    if (typeof name !== 'string' || typeof args !== 'object' || args === null) {
      send(res, 400, { error: 'Bad request.' });
      return;
    }
    if (!api.tools.some((tool) => tool.name === name)) {
      const body: CallResponse = { isError: true, text: `Unknown tool "${name}".` };
      send(res, 200, body);
      return;
    }
    let result: CallResponse;
    try {
      result = await api.callTool(
        environment,
        name,
        args as Record<string, unknown>,
        typeof client === 'string' && client.length <= MAX_CLIENT_LENGTH ? client : undefined,
      );
    } catch (error) {
      result = { isError: true, text: error instanceof Error ? error.message : String(error) };
    }
    send(res, 200, result);
    return;
  }
  send(res, 404, { error: 'Not found.' });
}

/**
 * Listens on all given addresses with the same (free) port. Never on all interfaces.
 * The port is chosen on the first address; if it is taken on another address, it tries again
 * with a new port.
 */
export async function listen(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  addresses: readonly string[],
  attempts = 5,
): Promise<{ port: number; close: () => Promise<void> }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await listenOnce(handler, addresses);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EADDRINUSE' || attempt >= attempts) {
        throw error;
      }
    }
  }
}

async function listenOnce(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  addresses: readonly string[],
): Promise<{ port: number; close: () => Promise<void> }> {
  const servers: http.Server[] = [];
  const close = async (): Promise<void> => {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => {
              resolve();
            });
            server.closeAllConnections();
          }),
      ),
    );
  };
  let port = 0;
  try {
    for (const address of addresses) {
      const server = http.createServer(handler);
      // Slow or idle clients must not keep connections open for long.
      server.requestTimeout = 60_000;
      server.headersTimeout = 10_000;
      servers.push(server);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, address, () => {
          server.off('error', reject);
          resolve();
        });
      });
      const bound = server.address();
      if (port === 0 && bound !== null && typeof bound === 'object') {
        port = bound.port;
      }
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { port, close };
}
