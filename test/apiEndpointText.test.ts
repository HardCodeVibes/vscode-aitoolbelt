// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { detailsText, endpointDetails, endpointLine, endpointsPage } from '../src/api/endpointText';
import { type ApiDocument, readOpenApi } from '../src/api/openapi';
import type { EndpointsArgs } from '../src/workflows/agent/toolArgs';

const FIXTURES = join(__dirname, 'fixtures', 'api');
const PATH = '/workspace/api.yaml';

async function documentOf(text: string, name = 'api.json'): Promise<ApiDocument> {
  const read = await readOpenApi(text, name, (path) => readFile(join(FIXTURES, path), 'utf8'));
  if (!read.ok) {
    throw new Error(read.message);
  }
  return read.document;
}
const shop = async () =>
  documentOf(await readFile(join(FIXTURES, 'shop-3.1.yaml'), 'utf8'), 'shop-3.1.yaml');
const apiOf = (paths: object, more: object = {}) =>
  documentOf(
    JSON.stringify({ openapi: '3.1.0', info: { title: 'T', version: '1' }, paths, ...more }),
  );

async function operationOf(document: ApiDocument, id: string) {
  const operation = await document.operation(id);
  if (!operation) {
    throw new Error('no operation ' + id);
  }
  return operation;
}
const lineOf = async (document: ApiDocument, id: string) =>
  endpointLine(await operationOf(document, id), document.nameOf);
const detailsOf = async (document: ApiDocument, id: string) =>
  endpointDetails(await operationOf(document, id), document.nameOf);

async function page(document: ApiDocument, args: Partial<EndpointsArgs> = {}): Promise<string> {
  const result = await endpointsPage(document, { path: PATH, page: 1, ...args });
  return result.ok ? result.value : 'error: ' + result.error;
}

describe('endpointLine', () => {
  it('shows all parts of an endpoint', async () => {
    expect(await lineOf(await shop(), 'POST /carts/{cartId}/items')).toBe(
      'POST /carts/{cartId}/items addItem [Carts] "Add an item to a cart" body:NewItem -> 201,404',
    );
  });

  it('leaves out missing parts and marks a deprecated endpoint', async () => {
    const document = await apiOf({
      '/a': { get: {}, put: { operationId: 'putA', deprecated: true, responses: { 200: {} } } },
    });
    expect(await lineOf(document, 'GET /a')).toBe('GET /a');
    expect(await lineOf(document, 'PUT /a')).toBe('PUT /a putA -> 200 deprecated');
  });

  it('is always one line without invisible characters', async () => {
    const document = await apiOf({
      '/a': {
        get: {
          operationId: 'get\nA',
          tags: ['One\u{2028}Two', 'x\u{202e}y'],
          summary: 'First\r\nDELETE /all "x"\u{200b}',
        },
      },
    });
    expect(await lineOf(document, 'GET /a')).toBe(
      'GET /a get A [One Two, xy] "First DELETE /all \\"x\\""',
    );
  });

  it('cuts long texts, but not the path', async () => {
    const long = 'x'.repeat(5000);
    const path = '/' + 'segment/'.repeat(12);
    const document = await apiOf({
      [path]: { get: { operationId: long, tags: [long, long], summary: long } },
    });
    const line = await lineOf(document, 'GET ' + path);
    expect(line).toContain('GET ' + path + ' ');
    expect(line.length).toBeLessThan(300);
  });
});

describe('endpointDetails', () => {
  it('shows description, parameters, body, responses and login', async () => {
    const item = '{productId: string, quantity: int>=1, note?: string}';
    expect(await detailsOf(await shop(), 'POST /carts/{cartId}/items')).toBe(
      [
        'POST /carts/{cartId}/items addItem [Carts] "Add an item to a cart" body:NewItem -> 201,404',
        'description: Adds one product. The cart must exist.',
        'login: bearer',
        'path cartId: string required',
        'body application/json: ' + item,
        '201 "The new item" application/json: ' +
          item +
          ' & {id?: int, price?: number, currency?: "EUR"|"USD"}',
        '404 "Not found"',
      ].join('\n'),
    );
  });

  it('shows optional parameters and an endpoint without a login', async () => {
    const text = await detailsOf(await shop(), 'GET /products');
    expect(text).toContain('\nquery limit: int<=100\n');
    expect(text).toContain('\nlogin: none');
  });

  it('names all parts of a login', async () => {
    const document = await apiOf(
      { '/a': { get: {} } },
      {
        security: [{ key: [], basic: [] }],
        components: {
          securitySchemes: {
            key: { type: 'apiKey', in: 'header', name: 'X-Key' },
            basic: { type: 'http', scheme: 'basic' },
          },
        },
      },
    );
    expect(await detailsOf(document, 'GET /a')).toContain(
      'login: apiKey in header X-Key and basic',
    );
  });

  it('cuts the description after 500 characters', async () => {
    const document = await apiOf({ '/a': { get: { description: 'd'.repeat(501) } } });
    expect(await detailsOf(document, 'GET /a')).toContain(
      'description: ' + 'd'.repeat(500) + '...\n',
    );
  });

  it('says which reference cannot be read', async () => {
    const schema = { $ref: 'https://example.com/a.yaml' };
    const document = await apiOf({
      '/a': { get: { responses: { 200: { content: { 'application/json': { schema } } } } } },
    });
    expect(await detailsOf(document, 'GET /a')).toContain(
      'note: This address on the web is not read: https://example.com/a.yaml',
    );
  });

  it('says that a login is not supported', async () => {
    const document = await apiOf(
      { '/a': { get: {} } },
      {
        security: [{ mutual: [] }],
        components: { securitySchemes: { mutual: { type: 'mutualTLS' } } },
      },
    );
    expect(await detailsOf(document, 'GET /a')).toBe(
      'GET /a\nlogin: not supported, see note\nnote: This security scheme is not supported: mutual',
    );
  });

  it('marks an optional body', async () => {
    const content = { 'application/json': { schema: { type: 'string' } } };
    const document = await apiOf({
      '/a': {
        put: { requestBody: { content } },
        post: { requestBody: { required: true, content } },
      },
    });
    expect(await detailsOf(document, 'PUT /a')).toContain('\nbody? application/json: string');
    expect(await detailsOf(document, 'POST /a')).toContain('\nbody application/json: string');
  });

  it('knows a required body of Swagger 2.0', async () => {
    const text = await readFile(join(FIXTURES, 'shop-2.0.yaml'), 'utf8');
    expect(await detailsOf(await documentOf(text, 'shop-2.0.yaml'), 'POST /carts')).toContain(
      '\nbody application/json: {',
    );
  });

  it('shows the fields of a wide schema that fit, the required ones first', async () => {
    const names = Array.from({ length: 150 }, (_, index) => 'deliveryAddressField' + String(index));
    const Order = {
      type: 'object',
      required: ['deliveryAddressField149'],
      properties: Object.fromEntries(names.map((name) => [name, { type: 'string' }])),
    };
    const schema = { $ref: '#/components/schemas/Order' };
    const document = await apiOf(
      { '/a': { post: { requestBody: { content: { 'application/json': { schema } } } } } },
      { components: { schemas: { Order } } },
    );
    const text = await detailsOf(document, 'POST /a');
    expect(text).toContain('{deliveryAddressField149: string, deliveryAddressField0?: string, ');
    const shown = text.match(/deliveryAddressField\d+/g)?.length ?? 0;
    expect(shown).toBeGreaterThan(50);
    expect(text).toContain(', ... ' + String(150 - shown) + ' more fields}');
  });

  it('says that very long details are cut, after the notes', async () => {
    const parameters = Array.from({ length: 1000 }, (_, index) => ({
      name: 'parameter' + String(index),
      in: 'query',
      schema: { type: 'string' },
    }));
    const responses = { 200: { $ref: '#/none' } };
    const document = await apiOf({ '/a': { get: { parameters, responses } } });
    const text = await detailsOf(document, 'GET /a');
    expect(text.length).toBeLessThanOrEqual(16_000);
    expect(text).toMatch(/\n\(cut, the rest is not shown\)$/);
    expect(text.indexOf('\nnote: ')).toBeGreaterThan(0);
    expect(text.indexOf('\nnote: ')).toBeLessThan(text.indexOf('\nquery '));
  });

  it('shows a very big schema with fewer levels', async () => {
    const object = (value: object) => ({
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => ['field' + String(index), value]),
      ),
    });
    const schema = object(object({ type: 'string' }));
    const document = await apiOf({
      '/a': { post: { requestBody: { content: { 'application/json': { schema } } } } },
    });
    const text = await detailsOf(document, 'POST /a');
    expect(text).toContain('field39?: object}');
    expect(text.length).toBeLessThan(3000);
  });
});

describe('detailsText', () => {
  it('shows several endpoints, and the 3 nearest ones of an unknown id', async () => {
    const result = await detailsText(await shop(), ['GET /products', 'POST /cart']);
    expect(result.ok).toBe(true);
    const text = result.ok ? result.value : '';
    expect(text).toContain('GET /products listProducts');
    const [, nearest = ''] = /"POST \/cart" does not exist\. Nearest: (.+)$/m.exec(text) ?? [];
    expect(nearest.split(', ')).toHaveLength(3);
    expect(nearest).toMatch(/^"POST \/carts", /);
  });

  it('shares one length between all endpoints', async () => {
    const wide = (count: number) => ({
      get: {
        parameters: Array.from({ length: count }, (_, index) => ({
          name: 'parameter' + String(index),
          in: 'query',
          schema: { type: 'string' },
        })),
      },
    });
    const document = await apiOf({ '/a': wide(1000), '/b': wide(3), '/c': wide(1000) });
    const result = await detailsText(document, ['GET /a', 'GET /b', 'GET /c']);
    const text = result.ok ? result.value : '';
    expect(text.length).toBeLessThan(16_100);
    const [a = '', b = '', c = ''] = text.split('\n\n');
    expect(b).toMatch(/\nquery parameter2: string$/);
    // The short one leaves its rest to the others.
    expect(Math.min(a.length, c.length)).toBeGreaterThan(7000);
  });

  it('says once when to stop after an unknown id', async () => {
    const stop = 'Try once with one of these ids, then stop and tell the user.';
    const some = await detailsText(await shop(), ['GET /products', 'GET /x', 'GET /y']);
    expect(some.ok ? some.value.split(stop) : []).toHaveLength(2);
    const none = await detailsText(await shop(), ['GET /x']);
    expect(none.ok ? '' : none.error).toContain(stop);
    const all = await detailsText(await shop(), ['GET /products']);
    expect(all.ok ? all.value : stop).not.toContain(stop);
    const empty = await detailsText(await apiOf({}), ['GET /x']);
    expect(empty.ok ? '' : empty.error).toBe(
      '"GET /x" does not exist.\n\nThis file has no endpoints. Stop and tell the user.',
    );
  });

  it('is an error when no id exists, and knows operation ids', async () => {
    const result = await detailsText(await shop(), ['addItem']);
    expect(result).toEqual({
      ok: false,
      error: expect.stringContaining('Nearest: "POST /carts/{cartId}/items", ') as string,
    });
  });
});

describe('endpointsPage', () => {
  it('uses all filters together, without case', async () => {
    const document = await shop();
    const all = await page(document);
    expect(all).toMatch(/^"Shop API" 2\.4\.0, 9 endpoints\n/);
    expect(all).toMatch(/\nPage 1 of 1\.$/);
    const some = await page(document, { tag: 'carts', method: 'POST', text: 'ADDITEM' });
    expect(some.split('\n')).toEqual([
      '"Shop API" 2.4.0, 9 endpoints, 1 found',
      expect.stringMatching(/^POST \/carts\/\{cartId\}\/items /),
      'Page 1 of 1.',
    ]);
    // Title and path.
    expect(await page(document, { text: 'remove an' })).toContain('\nDELETE /carts/');
    expect(await page(document, { text: '/ORDERS/' })).toContain('\nPATCH /orders/');
    expect(await page(document, { tag: 'Orders', method: 'DELETE' })).toContain(
      '0 found\nTry once with fewer filters, then stop.',
    );
  });

  it('has 50 lines per page and says how to go on, with the filters', async () => {
    const paths = Object.fromEntries(
      Array.from({ length: 120 }, (_, index) => ['/a' + String(index), { get: { tags: ['T'] } }]),
    );
    const document = await apiOf(paths);
    const lines = (await page(document, { tag: 'T' })).split('\n');
    expect(lines.filter((line) => line.startsWith('GET '))).toHaveLength(50);
    expect(lines.at(-1)).toBe(
      'Page 1 of 3. Next: {"path":"/workspace/api.yaml","tag":"T","page":2}. Call the next page only if you still need an endpoint. Else stop.',
    );
    const last = (await page(document, { page: 3 })).split('\n');
    expect(last.filter((line) => line.startsWith('GET '))).toHaveLength(20);
    expect(last.at(-1)).toBe('Page 3 of 3.');
    expect(await page(document, { page: 4 })).toBe(
      'error: The last page is 3. Do not ask for a later one.',
    );
  });

  it('names paths that are not in the list', async () => {
    const document = await apiOf({ '/a': { get: {} }, '/b': { $ref: '#/none' } });
    expect(await page(document)).toContain('note: /b is not in the list.');
  });

  /** Reads all pages with the arguments of "Next". */
  async function allPages(document: ApiDocument): Promise<{ pages: string[]; ids: string[] }> {
    const pages: string[] = [];
    let args: Partial<EndpointsArgs> | undefined = {};
    while (args) {
      const text = await page(document, args);
      pages.push(text);
      const [, next] = /Next: (\{.+\})\. Call/.exec(text) ?? [];
      args = next === undefined ? undefined : (JSON.parse(next) as EndpointsArgs);
    }
    const ids = pages.flatMap((text) => text.match(/^(?:GET|POST) \S+/gm) ?? []);
    return { pages, ids };
  }

  it.each([
    [
      40,
      '/api/v1/organizations/{organizationId}/projects/{projectId}/environments/{environmentId}/items',
    ],
    [
      40,
      '/subscriptions/{subscriptionId}/resourceGroups/{resourceGroupName}/providers/Microsoft.Network/virtualNetworks/{name}/r',
    ],
    // The paths alone are too long for 50 lines.
    [100, '/' + 'very/long/path/'.repeat(25)],
  ])('has %i short pages with long paths, and all endpoints: %s', async (count, start) => {
    const content = {
      'application/json': { schema: { $ref: '#/components/schemas/CreateOrUpdateItemRequest' } },
    };
    const paths = Object.fromEntries(
      Array.from({ length: 2000 }, (_, index) => [
        start + String(index),
        {
          post: {
            operationId: 'createOrUpdateItemOfEnvironment' + String(index),
            tags: ['Environments of projects'],
            summary: 'Create or update an item in the environment of a project',
            deprecated: true,
            requestBody: { content },
            responses: { 200: {}, 201: {}, 400: {}, 401: {}, 403: {}, 404: {}, 409: {}, 500: {} },
          },
        },
      ]),
    );
    const document = await apiOf(paths, {
      components: { schemas: { CreateOrUpdateItemRequest: { type: 'object' } } },
    });
    const { pages, ids } = await allPages(document);
    expect(ids).toEqual(Object.keys(paths).map((path) => 'POST ' + path));
    expect(Math.max(...pages.map((text) => text.length))).toBeLessThan(10_000);
    expect(pages.length).toBeGreaterThanOrEqual(count);
    if (count === 40) {
      expect(pages).toHaveLength(40);
    }
  });

  it('removes the titles before it shortens a name', async () => {
    const paths = Object.fromEntries(
      Array.from({ length: 50 }, (_, index) => [
        '/organizations/{organizationId}/projects/{projectId}/environments/{environmentId}/' +
          String(index),
        {
          get: { operationId: 'getEnvironmentOfProject' + String(index), summary: 'x'.repeat(90) },
        },
      ]),
    );
    // Without the budget, each title would have 20 characters.
    paths['/' + 'a'.repeat(2000)] = { get: { operationId: 'getA', summary: 'Title' } };
    const text = await page(await apiOf(Object.fromEntries(Object.entries(paths).slice(-50))));
    expect(text).not.toContain('"xx');
    expect(text).toContain('getEnvironmentOfProject49');
  });

  it('keeps the names of the bodies longer than the other names', async () => {
    const schema = { $ref: '#/components/schemas/EnvironmentRequest' };
    const paths = Object.fromEntries(
      Array.from({ length: 50 }, (_, index) => [
        '/api/v1/organizations/{organizationId}/projects/{projectId}/environments/{environmentId}/r' +
          String(index),
        {
          post: {
            operationId: 'createEnvironmentOfProject' + String(index),
            tags: ['Environments of projects'],
            requestBody: { content: { 'application/json': { schema } } },
            responses: { 201: {}, 400: {}, 401: {}, 404: {} },
          },
        },
      ]),
    );
    const text = await page(
      await apiOf(paths, { components: { schemas: { EnvironmentRequest: { type: 'object' } } } }),
    );
    expect(text.match(/ body:EnvironmentRequest -> /g)).toHaveLength(50);
    expect(text).not.toContain('createEnv');
    expect(text.length).toBeLessThan(10_000);
  });

  it('stays short with 2,000 endpoints', async () => {
    const item = { $ref: '#/components/schemas/Item' };
    const content = { 'application/json': { schema: item } };
    const paths = Object.fromEntries(
      Array.from({ length: 2000 }, (_, index) => [
        '/organizations/{organizationId}/resources' + String(index) + '/{resourceId}/items',
        {
          post: {
            operationId: 'createItemOfResourceInOrganization' + String(index),
            tags: ['Resources of organizations'],
            summary: 'Create a new item in the resource of an organization. '.repeat(5),
            requestBody: { content },
            responses: { 201: { content }, 400: {}, 401: {}, 404: {} },
          },
        },
      ]),
    );
    const document = await apiOf(paths, {
      components: { schemas: { Item: { type: 'object', properties: { parent: item } } } },
    });
    for (let number = 1; number <= 40; number++) {
      const text = await page(document, { page: number });
      expect(text.length).toBeLessThan(10_000);
      expect(text).toContain('Page ' + String(number) + ' of 40.');
    }
  });
});
