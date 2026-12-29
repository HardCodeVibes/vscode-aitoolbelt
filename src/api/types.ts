// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Shared types and limits of the API client. This file imports nothing.

/** The biggest OpenAPI file that is read, in bytes. The same limit is used for files in a $ref. */
export const MAX_OPENAPI_BYTES = 20 * 1024 * 1024;

/** The biggest response, in bytes. It counts after unpacking. */
export const MAX_RESPONSE_BYTES = 50 * 1024 * 1024;

/** The view shows this much of a response as text. */
export const MAX_SHOWN_BYTES = 1024 * 1024;

/** A request ends when nothing moves for this time, in milliseconds. */
export const SEND_IDLE_MS = 30_000;

export const MAX_REDIRECTS = 10;

/** A Content-Type of JSON. */
export const JSON_TYPE = /^[^;]*[/+]json\s*(?:;|$)/i;

/** "multipart/form-data" without a boundary. */
export function hasFormLines(contentType: string): boolean {
  return (
    /^multipart\/form-data\s*(?:;|$)/i.test(contentType) && !/;\s*boundary\s*=/i.test(contentType)
  );
}

export interface ApiServer {
  url: string;
  description?: string;
}

export interface ApiEndpoint {
  /** For example "POST /carts". */
  id: string;
  /** Capital letters, also QUERY and additionalOperations of OpenAPI 3.2. */
  method: string;
  path: string;
  /** The summary, else the operationId, else "". */
  title: string;
  /** [] is shown as "Other". */
  tags: string[];
  operationId?: string;
  deprecated: boolean;
}

export interface ApiInfo {
  title: string;
  version: string;
  /** For example "OpenAPI 3.1" or "Swagger 2.0". */
  spec: string;
  servers: ApiServer[];
  endpoints: ApiEndpoint[];
  /** Paths and methods that are not in the list, because their $ref cannot be read. */
  problems: string[];
}

/** A placeholder whose value is never shown or stored. */
export interface SecretName {
  type: 'secret' | 'dotenv' | 'env';
  name: string;
}

/** A value that is never shown or stored. The text of its placeholder is shown instead. */
export interface HiddenValue {
  placeholder: string;
  value: string;
}

/** A response, or a redirect that is not followed. */
export interface ApiResponse {
  /** For example "1.1". */
  httpVersion: string;
  status: number;
  statusText: string;
  /** As the server wrote them, in its order. */
  headers: [string, string][];
  /** Unpacked, if codingsOf in responseView.ts knows all codings. */
  body: Uint8Array;
  durationMs: number;
  /** The last address, without a login. */
  url: string;
  /** How many redirects were followed. */
  redirects: number;
}

/**
 * - network: no answer, for example because nobody listens.
 * - broken: the answer is not complete, or it cannot be read or unpacked.
 * - forbiddenHost: "isAllowedHost" refused the address or a redirect. Only workflows have it.
 */
export type SendErrorId =
  | 'cancelled'
  | 'timeout'
  | 'tooBig'
  | 'tooManyRedirects'
  | 'network'
  | 'certificate'
  | 'broken'
  | 'forbiddenHost';

/** Time and UUID of a history entry. An id can come from the WebView, so it must not become another path. */
export const ENTRY_ID = /^\d{1,16}-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** One request and its result. All values of secrets are replaced. */
export interface HistoryEntry {
  id: string;
  at: number;
  method: string;
  url: string;
  text: string;
  values: Record<string, string>;
  server?: string;
  response?: ApiResponse;
  error?: { id: SendErrorId; message: string };
}

export type HistoryLine = Omit<HistoryEntry, 'response' | 'text' | 'values'> & {
  status?: number;
  durationMs?: number;
  /** Bytes of the stored body. */
  size: number;
};

export type Schema = Record<string, unknown>;

export interface ApiParameter {
  name: string;
  in: 'path' | 'query' | 'header' | 'cookie';
  required: boolean;
  description?: string;
  schema: Schema;
  example?: unknown;
}

export interface ApiBody {
  contentType: string;
  required?: true;
  schema: Schema;
  example?: unknown;
  /** Property -> its media type. Only full types, without "*" and ",". */
  encoding?: Record<string, string>;
}

export type ApiSecurity =
  | { kind: 'bearer' }
  | { kind: 'basic' }
  | { kind: 'apiKey'; in: 'header' | 'query' | 'cookie'; name: string };

export interface ApiOperation {
  endpoint: ApiEndpoint;
  description: string;
  parameters: ApiParameter[];
  body?: ApiBody;
  responses: {
    status: string;
    description: string;
    /** The type that the schema comes from: the first JSON type, else the first one. */
    contentType?: string;
    schema?: Schema;
  }[];
  /** All parts of the first alternative. [] = none. */
  security: ApiSecurity[];
  /** A part of the login is missing in "security". "problems" says why. */
  hasUnsupportedLogin?: true;
  /** For example a web address in a $ref. */
  problems: string[];
}
