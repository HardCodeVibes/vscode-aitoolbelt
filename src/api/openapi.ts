// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: reads an OpenAPI file (3.x) or a Swagger file (2.0). It lists the endpoints at once and
// reads the details of an endpoint only when asked, so big files open fast.
import { basename } from 'node:path/posix';

import { type Data, isData, own, plainValue, raw, type TextMode, textAt, textOf } from './data';
import { hasFormLines, isFormName, isPartType } from './multipart';
import { parseText } from './parse';
import {
  Budget,
  type Located,
  type ReadRef,
  RefFiles,
  RefReader,
  schemaTextMode,
  type SourceFile,
} from './refs';
import { Sampler } from './sample';
import type {
  ApiBody,
  ApiEndpoint,
  ApiInfo,
  ApiOperation,
  ApiParameter,
  ApiSecurity,
  ApiServer,
  Schema,
} from './types';

export interface ApiDocument {
  info: ApiInfo;
  operation(endpointId: string): Promise<ApiOperation | undefined>;
  /** The name of a schema of an operation, if it came from a $ref. */
  nameOf: (schema: Schema) => string | undefined;
}

export type ReadApiResult =
  | { ok: true; document: ApiDocument }
  | { ok: false; reason: 'syntax' | 'notOpenApi' | 'tooBig'; message: string; line?: number };

interface Entry {
  endpoint: ApiEndpoint;
  pathItem: Located;
  operation: Located;
}

/** The parts of an operation in the shape of OpenAPI 3.x. */
interface OperationParts {
  parameters: Located[];
  body?: Located;
  responses: (Located & { status: string })[];
}

const METHODS = new Set([
  'delete',
  'get',
  'head',
  'options',
  'patch',
  'post',
  'put',
  'query',
  'trace',
]);
/** The characters that HTTP allows in a method. */
const METHOD_NAME = /^[!#$%&'*+.^_`|~\w-]+$/;
const FORM = 'application/x-www-form-urlencoded';
const MULTIPART = 'multipart/form-data';
/** Keys of a Swagger 2.0 parameter that are no part of its schema. */
const PARAMETER_KEYS = new Set(['name', 'in', 'required', 'description']);
/** OpenAPI 3.x says: ignore header parameters with these names. */
const IGNORED_HEADERS = new Set(['accept', 'authorization', 'content-type']);

/** readRef gets a path relative to the file; it returns undefined when the file is not allowed or missing. */
export async function readOpenApi(
  text: string,
  fileName: string,
  readRef: ReadRef,
): Promise<ReadApiResult> {
  const name = basename(fileName.replaceAll('\\', '/'));
  const parsed = parseText(text, name);
  if (!parsed.ok) {
    return parsed;
  }
  const root = parsed.value;
  const version = textAt(root, 'openapi');
  const isSwagger = version === '' && /^2(?:\.0)?$/.test(textAt(root, 'swagger'));
  if (!isData(root) || (!isSwagger && !/^3\.\d/.test(version))) {
    const message =
      version === ''
        ? 'This is no OpenAPI file.'
        : `This version of OpenAPI is not supported: ${version}`;
    return { ok: false, reason: 'notOpenApi', message };
  }

  const files = new RefFiles({ path: name, root }, readRef);
  const { entries, problems } = await listEntries(files);
  const info = own(root, 'info');
  return {
    ok: true,
    document: {
      info: {
        title: textAt(info, 'title'),
        version: textAt(info, 'version'),
        spec: isSwagger ? 'Swagger 2.0' : `OpenAPI ${version.split('.').slice(0, 2).join('.')}`,
        servers: isSwagger ? swaggerServers(root) : readServers(root),
        endpoints: [...entries.values()].map((entry) => entry.endpoint),
        problems,
      },
      operation: async (endpointId) => {
        const entry = entries.get(endpointId);
        return entry && readOperation(entry, files, isSwagger);
      },
      nameOf: (schema) => files.schemaNames.get(schema),
    },
  };
}

function entriesOf(value: unknown): [string, unknown][] {
  return isData(value) ? Object.entries(value) : [];
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** { key: text }, or {} without a text. */
function optionalText<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  const text = textOf(value);
  return text === '' ? {} : ({ [key]: text } as Record<K, string>);
}

// ---- List of endpoints ----

async function listEntries(
  files: RefFiles,
): Promise<{ entries: Map<string, Entry>; problems: string[] }> {
  const entries = new Map<string, Entry>();
  const problems: string[] = [];
  // One limit for the whole list: many paths can point to the same big path item.
  const budget = Budget.forList();
  for (const [path, value] of entriesOf(own(files.main.root, 'paths'))) {
    if (!path.startsWith('/')) {
      continue;
    }
    // An own reader for each path and method: its problems are only for this one.
    const pathRefs = new RefReader(files, budget);
    const pathItem = await pathRefs.follow(value, files.main);
    if (budget.isUsedUp) {
      break;
    }
    problems.push(...missing(path, pathRefs));
    if (!pathItem) {
      continue;
    }
    budget.spend(entriesOf(own(pathItem.value, 'additionalOperations')).length);
    for (const [method, node] of operationsOf(pathItem.value)) {
      const id = `${method} ${path}`;
      const refs = new RefReader(files, budget);
      const operation = await refs.follow(node, pathItem.file);
      if (!budget.spend(listOf(own(operation?.value, 'tags')).length)) {
        break;
      }
      problems.push(...missing(id, refs));
      if (operation && !entries.has(id)) {
        const endpoint = readEndpoint(id, method, path, operation.value);
        entries.set(id, { endpoint, pathItem, operation });
      }
    }
  }
  if (budget.isUsedUp) {
    problems.push('This file is very big. Some endpoints are not in the list.');
  }
  return { entries, problems };
}

function missing(name: string, refs: RefReader): string[] {
  return refs.problems.map((problem) => `${name} is not in the list. ${problem}`);
}

/** All methods of a path in the order of the file. */
function operationsOf(pathItem: Data): [method: string, operation: unknown][] {
  return Object.entries(pathItem).flatMap(([key, value]): [string, unknown][] => {
    if (METHODS.has(key)) {
      return [[key.toUpperCase(), value]];
    }
    return key === 'additionalOperations'
      ? entriesOf(value)
          .filter(([method]) => METHOD_NAME.test(method))
          .map(([method, operation]) => [method.toUpperCase(), operation])
      : [];
  });
}

function readEndpoint(id: string, method: string, path: string, operation: Data): ApiEndpoint {
  return {
    id,
    method,
    path,
    title: textAt(operation, 'summary') || textAt(operation, 'operationId'),
    tags: listOf(own(operation, 'tags'))
      .map(textOf)
      .filter((tag) => tag !== ''),
    ...optionalText('operationId', raw(operation, 'operationId')),
    deprecated: own(operation, 'deprecated') === true,
  };
}

// ---- Servers ----

function readServers(root: Data): ApiServer[] {
  return listOf(own(root, 'servers')).flatMap((server) => {
    const variables = own(server, 'variables');
    const url = textAt(server, 'url').replace(/\{([^{}]+)\}/g, (all, name: string) => {
      const value = raw(own(variables, name), 'default');
      return value === undefined ? all : textOf(value);
    });
    return url === '' ? [] : [{ url, ...optionalText('description', raw(server, 'description')) }];
  });
}

function swaggerServers(root: Data): ApiServer[] {
  const host = textAt(root, 'host');
  const basePath = textAt(root, 'basePath').replace(/\/$/, '');
  if (host === '') {
    return basePath === '' ? [] : [{ url: basePath }];
  }
  const schemes = listOf(own(root, 'schemes')).filter(
    (scheme) => scheme === 'http' || scheme === 'https',
  );
  return (schemes.length > 0 ? schemes : ['https']).map((scheme) => ({
    url: `${scheme}://${host}${basePath}`,
  }));
}

// ---- One endpoint ----

async function readOperation(
  { endpoint, pathItem, operation }: Entry,
  files: RefFiles,
  isSwagger: boolean,
): Promise<ApiOperation> {
  const refs = new RefReader(files);
  // First, so that its problems are the first ones.
  const login = await readSecurity(operation.value, files.main, refs, isSwagger);
  const parts = await readParts(pathItem, operation, refs);
  const shape = isSwagger ? swaggerParts(parts, operation.value, files.main) : parts;

  const parameters: ApiParameter[] = [];
  for (const parameter of shape.parameters) {
    const isIgnored =
      !isSwagger &&
      own(parameter.value, 'in') === 'header' &&
      IGNORED_HEADERS.has(textAt(parameter.value, 'name').toLowerCase());
    const read = isIgnored ? undefined : await readParameter(parameter, refs);
    if (read) {
      parameters.push(read);
    }
  }
  const body = shape.body && (await readContent(shape.body, refs));
  if (body && hasFormLines(body.body.contentType)) {
    // The same fields as in a filled request.
    for (const { name } of new Sampler().formFields(body.body.schema, body.body.example)) {
      if (!isFormName(name)) {
        refs.addProblem(`This form field has a name that cannot be sent: ${name || '(no name)'}`);
      }
    }
  }
  const responses: ApiOperation['responses'] = [];
  for (const { status, ...response } of shape.responses) {
    const content = await readContent(response, refs, false);
    const contentType = content?.body.contentType ?? '';
    responses.push({
      status,
      description: textAt(response.value, 'description'),
      ...(contentType === '' ? {} : { contentType }),
      ...(content?.hasSchema ? { schema: content.body.schema } : {}),
    });
  }
  return {
    endpoint,
    description: textAt(operation.value, 'description'),
    parameters,
    ...(body
      ? {
          body: {
            ...body.body,
            ...(own(shape.body?.value, 'required') === true ? { required: true } : {}),
          },
        }
      : {}),
    responses,
    ...login,
    problems: refs.problems,
  };
}

async function readParts(
  pathItem: Located,
  operation: Located,
  refs: RefReader,
): Promise<OperationParts> {
  // A Map keeps the first place of a key, so parameters of the path stay in front.
  const parameters = new Map<string, Located>();
  for (const { value, file } of [pathItem, operation]) {
    for (const item of listOf(own(value, 'parameters'))) {
      const parameter = await refs.follow(item, file);
      if (parameter) {
        const place = textAt(parameter.value, 'in');
        parameters.set(`${place} ${textAt(parameter.value, 'name')}`, parameter);
      }
    }
  }
  const responses: OperationParts['responses'] = [];
  for (const [status, item] of entriesOf(own(operation.value, 'responses'))) {
    const response = status.startsWith('x-') ? undefined : await refs.follow(item, operation.file);
    if (response) {
      responses.push({ status, ...response });
    }
  }
  const body = await refs.follow(own(operation.value, 'requestBody'), operation.file);
  return { parameters: [...parameters.values()], ...(body ? { body } : {}), responses };
}

/** Changes the parts of a Swagger 2.0 operation to the shape of OpenAPI 3.x. */
function swaggerParts(parts: OperationParts, operation: Data, main: SourceFile): OperationParts {
  const typesOf = (key: string) =>
    listOf(own(operation, key) ?? own(main.root, key)).filter((type) => typeof type === 'string');
  const parameters: Located[] = [];
  const fields: [string, Data][] = [];
  const required: string[] = [];
  let hasFile = false;
  let body: Located | undefined;
  for (const { value, file } of parts.parameters) {
    const place = own(value, 'in');
    const name = textAt(value, 'name');
    const isRequired = own(value, 'required') === true;
    // All other keys, for example "type" and "items", are the schema.
    const schema = Object.fromEntries(
      Object.entries(value).filter(([key]) => !PARAMETER_KEYS.has(key)),
    );
    const description = raw(value, 'description');
    if (place === 'body') {
      const types = typesOf('consumes');
      const media = { schema: own(value, 'schema') };
      const content = Object.fromEntries(
        (types.length > 0 ? types : ['application/json']).map((type) => [type, media]),
      );
      body = { value: { content, required: isRequired }, file };
    } else if (place === 'formData') {
      const isFile = own(value, 'type') === 'file';
      hasFile ||= isFile;
      fields.push([
        name,
        {
          ...schema,
          ...(isFile ? { type: 'string', format: 'binary' } : {}),
          ...(description === undefined ? {} : { description }),
        },
      ]);
      if (isRequired) {
        required.push(name);
      }
    } else {
      const parameter = { name, in: place, required: isRequired, description, schema };
      parameters.push({ value: parameter, file });
    }
  }
  if (fields.length > 0) {
    const type = hasFile || typesOf('consumes').includes(MULTIPART) ? MULTIPART : FORM;
    const schema = {
      type: 'object',
      ...(required.length > 0 ? { required } : {}),
      properties: Object.fromEntries(fields),
    };
    const content = { [type]: { schema } };
    body = { value: { content, required: required.length > 0 }, file: main };
  }
  const produced = typesOf('produces');
  // Without "produces", the type is not known. An empty name keeps the schema.
  const answerTypes = produced.length > 0 ? produced : [''];
  const responses = parts.responses.map(({ status, value, file }) => {
    const schema = own(value, 'schema');
    const content =
      schema === undefined
        ? {}
        : { content: Object.fromEntries(answerTypes.map((type) => [type, { schema }])) };
    return { status, value: { ...value, ...content }, file };
  });
  return { parameters, ...(body ? { body } : {}), responses };
}

async function readParameter(
  { value, file }: Located,
  refs: RefReader,
): Promise<ApiParameter | undefined> {
  const name = textAt(value, 'name');
  const place = own(value, 'in');
  if (
    name === '' ||
    (place !== 'path' && place !== 'query' && place !== 'header' && place !== 'cookie')
  ) {
    refs.addProblem(`This parameter is not supported: ${name || '(no name)'}`);
    return undefined;
  }
  // A parameter has a schema or, for example for JSON in a query, a content.
  const content = await readContent({ value, file }, refs);
  const schema = content ? content.body.schema : await refs.schema(own(value, 'schema'), file);
  const example = await readExample({ value, file }, refs, schemaTextMode(schema));
  return {
    name,
    in: place,
    required: place === 'path' || own(value, 'required') === true,
    ...optionalText('description', raw(value, 'description')),
    schema,
    ...(example ?? (content && 'example' in content.body ? { example: content.body.example } : {})),
  };
}

/** Reads the best content type: JSON, then a form (only for requests), then the first one. */
async function readContent(
  { value, file }: Located,
  refs: RefReader,
  preferForm = true,
): Promise<{ body: ApiBody; hasSchema: boolean } | undefined> {
  const types = entriesOf(own(value, 'content'));
  const formOf = (form: string) =>
    preferForm ? types.find(([type]) => type.toLowerCase().startsWith(form)) : undefined;
  const best =
    types.find(([type]) => /^application\/(?:[^;]+\+)?json\s*(?:;|$)/i.test(type)) ??
    formOf(FORM) ??
    formOf(MULTIPART) ??
    types[0];
  if (!best) {
    return undefined;
  }
  const [contentType, mediaNode] = best;
  const media = (await refs.follow(mediaNode, file)) ?? { value: {}, file };
  const node = own(media.value, 'schema');
  const schema = await refs.schema(node, media.file);
  const encoding =
    preferForm && hasFormLines(contentType) ? await readEncoding(media, refs) : undefined;
  return {
    body: {
      contentType,
      schema,
      ...(await readExample(media, refs, schemaTextMode(schema))),
      ...(encoding ? { encoding } : {}),
    },
    hasSchema: node !== undefined,
  };
}

/** The media types of form fields. Lists of types, patterns and parameters are left out. */
async function readEncoding(
  { value, file }: Located,
  refs: RefReader,
): Promise<Record<string, string> | undefined> {
  // follow() counts the keys: many endpoints can share one big object.
  const encoding = await refs.follow(own(value, 'encoding'), file);
  const types = entriesOf(encoding?.value)
    .map(([name, field]): [string, string] => [name, textAt(field, 'contentType').trim()])
    .filter(([, type]) => isPartType(type));
  return types.length > 0 ? Object.fromEntries(types) : undefined;
}

/** The key "example", else the first one of "examples". */
async function readExample(
  { value, file }: Located,
  refs: RefReader,
  mode: TextMode,
): Promise<{ example: unknown } | undefined> {
  const example = raw(value, 'example');
  if (example !== undefined) {
    return { example: plainValue(example, mode) };
  }
  const first = entriesOf(own(value, 'examples'))[0];
  const named = first && (await refs.follow(first[1], file));
  // "dataValue" is new in OpenAPI 3.2.
  const namedValue = raw(named?.value, 'value') ?? raw(named?.value, 'dataValue');
  return namedValue === undefined ? undefined : { example: plainValue(namedValue, mode) };
}

/** The first alternative counts. An empty one means: no login needed. */
async function readSecurity(
  operation: Data,
  main: SourceFile,
  refs: RefReader,
  isSwagger: boolean,
): Promise<Pick<ApiOperation, 'security' | 'hasUnsupportedLogin'>> {
  const alternatives = listOf(own(operation, 'security') ?? own(main.root, 'security'));
  const schemes = isSwagger
    ? own(main.root, 'securityDefinitions')
    : own(own(main.root, 'components'), 'securitySchemes');
  const security: ApiSecurity[] = [];
  const names = entriesOf(alternatives[0]);
  for (const [name] of names) {
    const node = own(schemes, name);
    if (node === undefined) {
      refs.addProblem(`This security scheme is not found: ${name}`);
      continue;
    }
    const scheme = await refs.follow(node, main);
    const read = scheme && readScheme(scheme.value);
    if (read) {
      security.push(read);
    } else if (scheme) {
      refs.addProblem(`This security scheme is not supported: ${name}`);
    }
  }
  return { security, ...(security.length < names.length ? { hasUnsupportedLogin: true } : {}) };
}

function readScheme(scheme: Data): ApiSecurity | undefined {
  const type = textAt(scheme, 'type');
  const kind = type === 'http' ? textAt(scheme, 'scheme').toLowerCase() : type;
  switch (kind) {
    case 'basic':
      return { kind: 'basic' };
    case 'bearer':
    case 'oauth2':
    case 'openIdConnect':
      return { kind: 'bearer' };
    case 'apiKey': {
      const place = own(scheme, 'in');
      const name = textAt(scheme, 'name');
      return name !== '' && (place === 'header' || place === 'query' || place === 'cookie')
        ? { kind: 'apiKey', in: place, name }
        : undefined;
    }
    default:
      return undefined;
  }
}
