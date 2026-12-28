// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// No secret reaches an agent: one workflow goes the whole way, from the suggestion to the details of each step.
// The tools, the pages, the stores, the script engines, the network and the server are real. All answers of the
// tools and all texts in the terminal are collected and searched for each secret in each form.

import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

const mocks = vi.hoisted(() => ({
  createPanel: vi.fn<(...args: unknown[]) => unknown>(),
  terminals: [] as unknown[],
  /** The Worker of the scripts, for this script. */
  workerOf: vi.fn<(script: string) => string>(),
}));

vi.mock('vscode', async () => {
  const { fakeVscode } =
    await vi.importActual<typeof import('./helpers/apiVscode')>('./helpers/apiVscode');
  const base = fakeVscode() as { window: object; workspace: object };
  Object.assign(base.window, {
    createWebviewPanel: mocks.createPanel,
    terminals: mocks.terminals,
    tabGroups: { all: [] },
  });
  Object.assign(base.workspace, {
    asRelativePath: (uri: { path: string }) => uri.path.split('/workspace/').at(-1),
  });
  return base;
});
vi.mock('../src/workflows/engine/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/workflows/engine/client')>();
  const runScript: typeof real.runScript = (_file, job, ...more) =>
    real.runScript(mocks.workerOf(job.script), job, ...more);
  return { ...real, runScript };
});
// Only the build of esbuild can read a Markdown file.
vi.mock('../src/workflows/agent/workflowDocumentation.md', () => ({ default: '# The text' }));

import { endpointsTool } from '../src/api/agentEndpoints';
import type { Data } from '../src/api/data';
import { ToolCallLimits } from '../src/bridge/callLimits';
import type { CallResponse } from '../src/bridge/protocol';
import { SERVICE_NAME } from '../src/environment/compose';
import { fileKey } from '../src/utils/folders';
import { registerAgentUi, showAgentReviews } from '../src/workflows/agent/agentUi';
import {
  documentationTool,
  getRunRequests,
  runWorkflowTool,
  submitWorkflowTool,
  workflowRunTool,
  workflowsTool,
} from '../src/workflows/agent/workflowTools';
import { createShowReview } from '../src/workflows/reviewPanel';
import { runAsJson } from '../src/workflows/runStore';
import type { ScriptLanguage } from '../src/workflows/types';
import { createWorkflowParts, type WorkflowParts } from '../src/workflows/workflowParts';
import { resetApi } from './helpers/apiVscode';
import { resetUi, ui } from './helpers/boardUiVscode';
import { host, resetHost, uriOf } from './helpers/boardVscode';
import { FakeSecretStorage } from './helpers/fakeSecretStorage';
import { makeFolders, MemoryState, type PromptFolders } from './helpers/promptVscode';
import { createPage, type Page, shown } from './helpers/reviewPages';
import { python, ROOT, typescript, useScriptWorker } from './helpers/scriptWorker';

const SHOP = '/workspace/.aitools/api/shop.http-workflows';
const API = '/workspace/.aitools/api/shop.yaml';
const USER = 'sam.miller';
/** With characters that JSON and addresses write in another way. */
const PASSWORD = 'p@ss w0rd/1+%"x';
const ENV_KEY = 'env-KEY_93jf8s';
const STAGE = 'stage77';
const DOTENV_KEY = 'dot3nv/Val+ue77';
/** The answer of the login has a token with the value of a field in it. */
const TOKEN_END = 'YWNjdF8xSmZvQ2x';
const TOKEN = 'ek_' + STAGE + '_' + TOKEN_END;
/** Only scripts get this one: the run does not store the answer that has it. */
const SCRIPT_TOKEN = 'q8ZtR4mLw2-Xk71';
const COOKIE = 'c00kieValue77';
const SCRIPT_COOKIE = 'scr1ptCookie88';
/** Only in the requests of one script, and in the run never below a name that looks like a secret. */
const QUIET_TOKEN = 'Zt5vB9nHs3Kd';
const QUIET_COOKIE = 'qu1etCookie99';
const LOGIN = Buffer.from(USER + ':' + PASSWORD).toString('base64');
const SIGNED = 'order-7';
const signatureOf = (text: string): string =>
  createHmac('sha256', PASSWORD).update(text).digest('hex');
const SIGNATURE = signatureOf(SIGNED);
const QUIET_SIGNATURE = signatureOf('order-8');
/** Credentials that a normal API gives in a login, in a redirect and in its headers. */
const ACCESS = 'Acc7Tq9ZmLw2Xr';
const PRIMARY_KEY = 'Pky3Zs6LdAw1Ev';
const SESSION = 'Own2Bn5CyFe7Wg';
const REDIRECT_TOKEN = 'Rdt5Hj2WqEc9Ut';
/** Signatures that a script uses only under normal names. The one in Base64 has "+", "/" and "=". */
const HEADER_SIGNATURE = signatureOf('order-1');
const BASE64_SIGNATURE = createHmac('sha256', PASSWORD).update('order-4').digest('base64');
const STAGE_SIGNATURE = createHmac('sha256', STAGE).update('order-5').digest('hex');
const JWT_START = ['{"alg":"HS256","typ":"JWT"}', '{"sub":"admin","exp":4102444800}'].map((text) =>
  Buffer.from(text).toString('base64url'),
);
const JWT_SIGNATURE = createHmac('sha256', PASSWORD)
  .update(JWT_START.join('.'))
  .digest('base64url');
/** No secret is in these two, so the agent can read them. */
const PLAIN_SIGNATURE = createHmac('sha256', 'a public key').update('order-6').digest('hex');
const HASH = createHash('sha256').update('order-6').digest('hex');
const OUT_OF_STOCK = {
  code: 'OUT_OF_STOCK',
  message: 'Only 2 items of the product p7 are left.',
  productId: 'p7',
};

const worker = useScriptWorker();
let server: http.Server;
let origin = '';
let seen: string[] = [];

/** Sends everything back that it got, like a bad test server. */
const echoOf = ({ url, headers }: http.IncomingMessage, body: string) => ({
  url,
  headers,
  body,
  text: JSON.stringify(headers) + ' ' + body,
});

/** Like a server in debug mode: the page of an error has the whole request, escaped for HTML. */
function errorPage({ url = '', headers }: http.IncomingMessage, body: string): string {
  const session = String(headers['x-shop-session']);
  const lines = [
    url,
    ...Object.entries(headers).map(([name, value]) => name + ': ' + String(value)),
  ];
  const text = [...lines, body].join('\n').replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return `<h1>No stock left</h1><pre>${text}</pre><table><tr><td>Guest</td><td>${session}</td></tr></table>`;
}

beforeAll(async () => {
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      const { url = '', headers } = request;
      seen.push([url, JSON.stringify(headers), body].join('\n'));
      const send = (status: number, data: unknown, more: http.OutgoingHttpHeaders = {}): void => {
        const isText = typeof data === 'string';
        const type = isText ? 'text/plain' : 'application/json';
        response.writeHead(status, { 'Content-Type': type, ...more });
        response.end(isText ? data : JSON.stringify(data));
      };
      switch (url.split(/[?/]/)[1]) {
        case 'login':
          send(
            200,
            { access_token: TOKEN, user: { id: 7 }, echo: echoOf(request, body) },
            { 'Set-Cookie': 'sid=' + COOKIE + '; Path=/; HttpOnly' },
          );
          return;
        case 'script-login':
          send(
            200,
            { data: { accessToken: SCRIPT_TOKEN } },
            { 'Set-Cookie': 'session=' + SCRIPT_COOKIE + '; Path=/' },
          );
          return;
        case 'quiet-login':
          send(
            200,
            { accessToken: QUIET_TOKEN },
            { 'Set-Cookie': 'sid=' + QUIET_COOKIE + '; Path=/' },
          );
          return;
        case 'stock':
          send(409, OUT_OF_STOCK);
          return;
        case 'broken':
          send(
            500,
            'Login failed for ' +
              [USER + ':' + PASSWORD, headers.authorization, TOKEN, SCRIPT_TOKEN, ENV_KEY].join(
                ' ',
              ),
          );
          return;
        case 'form-login':
          send(
            200,
            { access_token: ACCESS, token_type: 'bearer', primaryKey: PRIMARY_KEY },
            { 'X-Shop-Session': SESSION, 'X-Request-Id': 'req-visible-1' },
          );
          return;
        case 'redirect':
          send(302, '', { Location: '/landing?access_token=' + REDIRECT_TOKEN });
          return;
        case 'page':
          send(500, errorPage(request, body), { 'Content-Type': 'text/html' });
          return;
        default:
          send(200, echoOf(request, body), { 'X-Request-Url': url });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + String((server.address() as AddressInfo).port);
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const SCRIPTS: Record<
  ScriptLanguage,
  { sign: string; quiet: string; crash: string; signatures: string }
> = {
  typescript: {
    sign: typescript(
      [
        'const login = await ctx.request("POST", "/script-login", {',
        '  headers: { Authorization: "Basic sam.miller:" + ctx.secret("password") },',
        '  body: { password: ctx.secret("password"), key: ctx.secret("SHOP_KEY") },',
        '});',
        'const mine = login.body.data.accessToken;',
        'const jar = login.headers["set-cookie"];',
        'const proof = await ctx.hmac("sha256", { secret: "password" }, "order-7");',
        'const echo = await ctx.request("POST", "/echo/" + mine + "?access_token=" + mine, {',
        '  headers: { "X-Signature": proof, Cookie: String(jar).split(";")[0], Authorization: "Bearer " + mine },',
        '  body: { mine, first: ctx.steps.login.body.access_token, key: ctx.secret("SHOP_KEY") },',
        '});',
        'console.log("got " + mine, JSON.stringify(echo.body));',
        'ctx.debug("answer", echo.body);',
        'ctx.debug("seen " + mine, [ctx.secret("password"), jar]);',
        'return { mine, proof, jar, first: ctx.steps.login.body.access_token, echo: echo.body };',
      ].join('\n'),
    ),
    quiet: typescript(
      [
        'const login = await ctx.request("POST", "/quiet-login");',
        'const mine = login.body.accessToken;',
        'const visitor = login.headers["set-cookie"].slice(4, 17);',
        'const proof = await ctx.hmac("sha256", { secret: "password" }, "order-8");',
        'await ctx.request("POST", "/stock/" + mine, { headers: { "X-Signature": proof } });',
        'console.log("got " + mine);',
        'return { mine, visitor, proof };',
      ].join('\n'),
    ),
    crash: typescript(
      [
        'const answer = await ctx.request("GET", "/broken?key=" + ctx.steps.sign.mine);',
        'ctx.fail("No access: " + answer.body + " " + JSON.stringify(ctx.steps.login));',
      ].join('\n'),
    ),
    signatures: typescript(
      [
        'const key = { secret: "password" };',
        'const value = await ctx.hmac("sha256", key, "order-1");',
        'const checksum = await ctx.hmac("sha256", key, "order-4", "base64");',
        'const stage = await ctx.hmac("sha256", { secret: "STAGE" }, "order-5");',
        'const echo = await ctx.request("POST", "/echo?check=" + ctx.url.encode(checksum), {',
        '  headers: { "X-Shop-Hmac-Sha256": value }, body: { checksum },',
        '});',
        'const short = (text) => text.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");',
        `const a = short(ctx.base64.encode('{"alg":"HS256","typ":"JWT"}'));`,
        `const b = short(ctx.base64.encode('{"sub":"admin","exp":4102444800}'));`,
        'const c = short(await ctx.hmac("sha256", key, a + "." + b, "base64"));',
        'const plain = await ctx.hmac("sha256", "a public key", "order-6");',
        'const hash = await ctx.hash("sha256", "order-6");',
        'console.log("signed " + value);',
        'ctx.debug("answer", echo.body);',
        'return { value, upper: value.toUpperCase(), checksum, other: short(checksum), stage, a, b, c, whole: [a, b, c].join("."), plain, hash };',
      ].join('\n'),
    ),
  },
  python: {
    sign: python(
      [
        'import json',
        'login = await ctx.request("POST", "/script-login", headers={"Authorization": "Basic sam.miller:" + ctx.secret("password")}, body={"password": ctx.secret("password"), "key": ctx.secret("SHOP_KEY")})',
        'mine = login["body"]["data"]["accessToken"]',
        'jar = login["headers"]["set-cookie"]',
        'proof = await ctx.hmac("sha256", {"secret": "password"}, "order-7")',
        'first = ctx.steps["login"]["body"]["access_token"]',
        'headers = {"X-Signature": proof, "Cookie": str(jar).split(";")[0], "Authorization": "Bearer " + mine}',
        'echo = await ctx.request("POST", "/echo/" + mine + "?access_token=" + mine, headers=headers, body={"mine": mine, "first": first, "key": ctx.secret("SHOP_KEY")})',
        'print("got " + mine, json.dumps(echo["body"]))',
        'ctx.debug("answer", echo["body"])',
        'ctx.debug("seen " + mine, [ctx.secret("password"), jar])',
        'return {"mine": mine, "proof": proof, "jar": jar, "first": first, "echo": echo["body"]}',
      ].join('\n'),
    ),
    quiet: python(
      [
        'login = await ctx.request("POST", "/quiet-login")',
        'mine = login["body"]["accessToken"]',
        'visitor = login["headers"]["set-cookie"][4:17]',
        'proof = await ctx.hmac("sha256", {"secret": "password"}, "order-8")',
        'await ctx.request("POST", "/stock/" + mine, headers={"X-Signature": proof})',
        'print("got " + mine)',
        'return {"mine": mine, "visitor": visitor, "proof": proof}',
      ].join('\n'),
    ),
    crash: python(
      [
        'import json',
        'answer = await ctx.request("GET", "/broken?key=" + ctx.steps["sign"]["mine"])',
        'ctx.fail("No access: " + answer["body"] + " " + json.dumps(ctx.steps["login"]))',
      ].join('\n'),
    ),
    signatures: python(
      [
        'key = {"secret": "password"}',
        'value = await ctx.hmac("sha256", key, "order-1")',
        'checksum = await ctx.hmac("sha256", key, "order-4", "base64")',
        'stage = await ctx.hmac("sha256", {"secret": "STAGE"}, "order-5")',
        'echo = await ctx.request("POST", "/echo?check=" + ctx.url.encode(checksum), headers={"X-Shop-Hmac-Sha256": value}, body={"checksum": checksum})',
        'short = lambda text: text.replace("+", "-").replace("/", "_").rstrip("=")',
        `a = short(ctx.base64.encode('{"alg":"HS256","typ":"JWT"}'))`,
        `b = short(ctx.base64.encode('{"sub":"admin","exp":4102444800}'))`,
        'c = short(await ctx.hmac("sha256", key, a + "." + b, "base64"))',
        'plain = await ctx.hmac("sha256", "a public key", "order-6")',
        'hash = await ctx.hash("sha256", "order-6")',
        'print("signed " + value)',
        'ctx.debug("answer", echo["body"])',
        'return {"value": value, "upper": value.upper(), "checksum": checksum, "other": short(checksum), "stage": stage, "a": a, "b": b, "c": c, "whole": ".".join([a, b, c]), "plain": plain, "hash": hash}',
      ].join('\n'),
    ),
  },
};

const NO_ENGINE = 'the engine is gone';
const withSteps = (steps: Data[]): Data => ({
  id: 'buy',
  title: 'Buy a product',
  hosts: [origin],
  fields: [
    { name: 'user', type: 'text', default: USER },
    { name: 'password', type: 'secret' },
    { name: 'SHOP_KEY', type: 'env' },
    { name: 'STAGE', type: 'env' },
  ],
  steps,
});
const workflowIn = (language: ScriptLanguage): Data => {
  const goOn = { continueOnError: true };
  const script = { type: 'script', language };
  return withSteps([
    {
      ...{ id: 'login', type: 'request' },
      request: [
        'POST /login',
        'Content-Type: application/json',
        'X-Shop: ${SHOP_KEY:env}',
        'X-Stage: ${STAGE:env}',
        'X-Customer: ${CUSTOMER:dotenv}',
        '',
        '{"user":"${user}","password":"${password:secret}"}',
      ],
    },
    {
      ...{ id: 'address', type: 'request' },
      request: [
        'POST /echo/${steps.login.body.access_token}?token=${steps.login.body.access_token}&q=${password:secret}&c=${CUSTOMER:dotenv}',
        'Authorization: Bearer ${steps.login.body.access_token}',
        'Content-Type: application/x-www-form-urlencoded',
        '',
        'user=${user}&password=${password:secret}&note=${steps.login.body.access_token}',
      ],
    },
    {
      ...{ id: 'basic', type: 'request' },
      request: ['GET /echo', 'Authorization: Basic ${user}:${password:secret}'],
    },
    { id: 'sign', ...script, script: SCRIPTS[language].sign },
    {
      ...{ id: 'again', type: 'request' },
      request: ['GET /echo?next=${steps.sign.mine}', 'X-Mine: ${steps.sign.mine}'],
    },
    { id: 'quiet', ...script, script: SCRIPTS[language].quiet },
    { id: 'stock', type: 'request', request: 'POST /stock', ...goOn },
    {
      ...{ id: 'broken', type: 'request', ...goOn },
      request: ['GET /broken', 'Authorization: Basic ${user}:${password:secret}'],
    },
    { id: 'crash', ...script, ...goOn, script: SCRIPTS[language].crash },
    { id: 'noEngine', ...script, script: '// ' + NO_ENGINE },
  ]);
};
/** A normal login with a form, and signatures. No credential has a name like "token" in the later steps. */
const signedWorkflowIn = (language: ScriptLanguage): Data =>
  withSteps([
    {
      ...{ id: 'login', type: 'request' },
      request: [
        'POST /form-login',
        'Content-Type: application/x-www-form-urlencoded',
        '',
        'grant_type=password&username=${user}&password=${password:secret}',
      ],
    },
    { id: 'redirect', type: 'request', request: 'GET /redirect' },
    { id: 'signatures', type: 'script', language, script: SCRIPTS[language].signatures },
    {
      ...{ id: 'page', type: 'request' },
      request: [
        'POST /page?q=${steps.login.body.access_token}&check=${steps.signatures.checksum}',
        'X-Shop-Session: ${steps.login.headers.x-shop-session}',
        'X-Check: ${steps.signatures.value}',
        'Content-Type: application/json',
        '',
        '{"user":"${user}","password":"${password:secret}","id":"${steps.login.body.primaryKey}"}',
      ],
    },
  ]);

/** How a value can look in a text. */
function formsOf(value: string): string[] {
  const encoded = encodeURIComponent(value);
  return [
    ...[value, JSON.stringify(value).slice(1, -1), encoded, encoded.replaceAll('%20', '+')],
    encoded.replace(/%[\dA-F]{2}/g, (code) => code.toLowerCase()),
    ...(['base64', 'base64url', 'hex'] as const).map((form) => Buffer.from(value).toString(form)),
  ];
}
const FORBIDDEN = [
  ...[PASSWORD, ENV_KEY, STAGE, DOTENV_KEY, TOKEN, TOKEN_END, SCRIPT_TOKEN, COOKIE, SCRIPT_COOKIE],
  ...[QUIET_TOKEN, QUIET_COOKIE, QUIET_SIGNATURE],
  ...[SIGNATURE, LOGIN, USER + ':' + PASSWORD],
  ...[ACCESS, PRIMARY_KEY, SESSION, REDIRECT_TOKEN, JWT_SIGNATURE, STAGE_SIGNATURE],
  ...[HEADER_SIGNATURE, HEADER_SIGNATURE.toUpperCase(), BASE64_SIGNATURE],
  Buffer.from(BASE64_SIGNATURE, 'base64').toString('base64url'),
].flatMap(formsOf);

const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 20_000 });
let folders: PromptFolders;
let parts: WorkflowParts;
let pages: Page[];
let subscriptions: vscode.Disposable[];
let environment: vscode.Uri;
/** Everything that the agent gets. */
let answers: string[];
let terminal: string[];

const apiFolder = (): string => path.join(folders.env, 'workspace', '.aitools', 'api');

beforeEach(() => {
  resetHost();
  resetUi();
  resetApi();
  vi.stubEnv('SHOP_KEY', ENV_KEY);
  vi.stubEnv('STAGE', STAGE);
  folders = makeFolders();
  environment = uriOf(folders.env) as unknown as vscode.Uri;
  mkdirSync(apiFolder(), { recursive: true });
  writeFileSync(
    path.join(apiFolder(), 'shop.yaml'),
    [
      'openapi: 3.1.0',
      'info: { title: Shop, version: 1.0.0 }',
      'servers: [{ url: "' + origin + '" }]',
      'paths: { /login: { post: { summary: Log in, responses: { "200": { description: OK } } } } }',
    ].join('\n'),
  );
  writeFileSync(path.join(apiFolder(), '.env'), 'CUSTOMER="' + DOTENV_KEY + '"\n');
  pages = [];
  seen = [];
  answers = [];
  terminal = [];
  subscriptions = [];
  mocks.workerOf
    .mockReset()
    .mockImplementation((script) =>
      script.includes(NO_ENGINE) ? path.join(folders.root, 'gone.mjs') : worker.file,
    );
  mocks.terminals.splice(0, Infinity, {
    name: 'Claude Code',
    exitStatus: undefined,
    creationOptions: {
      shellPath: 'docker',
      shellArgs: ['compose', 'exec', SERVICE_NAME, 'claude'],
      cwd: folders.env,
    },
    sendText: (text: string) => terminal.push(text),
    show: () => undefined,
  });
  host.progress.folders = [{ uri: uriOf(folders.env), name: 'env' }];
  // The question before a secret goes to a new host.
  host.progress.message.mockImplementation((_kind, ...args) =>
    Promise.resolve(args.includes('Send') ? 'Send' : undefined),
  );
  mocks.createPanel.mockReset().mockImplementation((_type, title) => createPage(pages, title));
  const context = {
    subscriptions,
    extensionUri: uriOf(folders.root),
    globalStorageUri: uriOf(folders.root, 'global'),
    workspaceState: new MemoryState(),
    globalState: new MemoryState(),
    secrets: new FakeSecretStorage(),
  } as never;
  parts = createWorkflowParts(context, createShowReview(context));
  registerAgentUi(parts);
});

afterEach(() => {
  vi.unstubAllEnvs();
  subscriptions.forEach((item) => {
    item.dispose();
  });
  pages.forEach((page) => {
    page.close();
  });
  parts.service.dispose();
  rmSync(folders.root, { recursive: true, force: true });
});

async function call(
  answer: CallResponse | Promise<CallResponse>,
  isError = false,
): Promise<string> {
  const { text, isError: failed } = await answer;
  answers.push(text);
  expect({ text, isError: failed }).toEqual({ text, isError });
  return text;
}
async function openPage(): Promise<Page> {
  ui.quickPick.mockImplementationOnce((items) => Promise.resolve((items as unknown[])[0]));
  const { length } = pages;
  void showAgentReviews();
  await until(() => {
    expect(pages[length]?.posted ?? []).not.toHaveLength(0);
  });
  return pages[length] as Page;
}
/** Each text comes with Enter after it. */
const untilTexts = (count: number): Promise<void> =>
  until(() => {
    expect(terminal).toHaveLength(2 * count);
  });
const runTool = (requestId: string, step?: string, part = 1): Promise<CallResponse> =>
  workflowRunTool(parts, environment, {
    ...{ requestId, part },
    ...(step === undefined ? {} : { step }),
  });

/** All parts of one step, as one text. */
async function readStep(requestId: string, step: string): Promise<string> {
  const texts: string[] = [];
  for (let part = 1, count = 1; part <= count; part++) {
    const text = await call(runTool(requestId, step, part));
    count = Number(/\nPart \d+ of (\d+)\.$/.exec(text)?.[1]);
    texts.push(text.replace(/\n[^\n]+\nPart \d+ of \d+\.$/, ''));
  }
  return texts.join('');
}

function expectNoSecret(all: string): void {
  expect(FORBIDDEN.filter((text) => all.includes(text))).toEqual([]);
  for (const folder of [folders.root, worker.folder, ROOT, path.basename(folders.root)]) {
    expect(all).not.toContain(folder);
  }
}

/** Suggests the workflow, saves it, runs it, and reads everything that an agent can read. */
async function wholeWay(workflow: Data) {
  const limits = new ToolCallLimits();
  const state = parts.context.workspaceState;
  const uri = uriOf(apiFolder(), 'shop.http-workflows') as unknown as vscode.Uri;

  await call(documentationTool());
  await call(endpointsTool(state, environment, { page: 1 }));
  await call(endpointsTool(state, environment, { page: 1, path: API }));
  await call(endpointsTool(state, environment, { page: 1, path: API, endpoints: ['POST /login'] }));
  await call(
    submitWorkflowTool(
      ...([parts, limits, environment] as const),
      { path: SHOP, workflow, openapi: API },
      'claude-code',
    ),
  );
  const suggestion = await openPage();
  suggestion.send({
    ...{ type: 'decide', decision: 'save', version: shown(suggestion).version },
    ...{ comment: '', stepComments: [] },
  });
  await untilTexts(1);
  await parts.secrets.set(uri.toString(), 'password', PASSWORD);

  const args = { path: SHOP, id: 'buy', reason: 'To check it.' };
  await call(runWorkflowTool(parts, limits, environment, args, 'claude-code'));
  const [request] = Object.values(getRunRequests(parts.context));
  const id = request?.id ?? '';
  await call(runTool(id));
  const page = await openPage();
  page.send({ type: 'run', version: shown(page).version, detail: 'steps' });
  await untilTexts(2);

  await call(workflowsTool(parts, environment, {}));
  await call(workflowsTool(parts, environment, { path: SHOP, id: 'buy' }));
  const lines = await call(runTool(id));
  const steps = new Map<string, string>();
  for (const step of (workflow['steps'] as { id: string }[]).map((item) => item.id)) {
    steps.set(step, await readStep(id, step));
  }
  await call(runTool(id, 'none'), true);
  await call(runTool(id, 'login', 99), true);
  const all = [...answers, ...steps.values(), ...terminal].join('\n');
  const key = await fileKey(uri);
  const [line] = await parts.runs.list(key);
  const ofUser = await parts.runs.read(key, line?.id ?? '');
  const userText = ofUser ? runAsJson(ofUser) : '';
  return { all, lines, steps, ofUser, userText };
}

describe.each(['typescript', 'python'] as const)('a run with scripts in %s', (language) => {
  it('gives no secret, no credential of an answer and no path of the host to the agent', async () => {
    const { all, lines, steps, ofUser, userText } = await wholeWay(workflowIn(language));

    // The test is real: the server got all secrets, and the run of the user has the credentials.
    const got = seen.join('\n');
    for (const secret of [ENV_KEY, STAGE, DOTENV_KEY, TOKEN, SCRIPT_TOKEN, SCRIPT_COOKIE, LOGIN]) {
      expect(got).toContain(secret);
    }
    expect(got).toContain(SIGNATURE);
    expect(got).toContain(encodeURIComponent(PASSWORD));
    for (const credential of [
      ...[TOKEN_END, SCRIPT_TOKEN, COOKIE, SCRIPT_COOKIE, SIGNATURE],
      ...[QUIET_TOKEN, QUIET_COOKIE, QUIET_SIGNATURE],
    ]) {
      expect(userText).toContain(credential);
    }
    expect(ofUser?.steps.map((step) => step.state)).toEqual([
      ...['passed', 'passed', 'passed', 'passed', 'passed', 'passed'],
      ...['failed', 'failed', 'failed', 'failed'],
    ]);
    expect(userText).toContain('gone.mjs');

    expectNoSecret(all);

    // The agent still finds the reason of each error.
    expect(all).toContain('(hidden)');
    expect(lines).toContain('7 stock request failed 409 ');
    expect(steps.get('stock')).toContain('Error: The status is 409. Expected: 200 to 399.');
    expect(steps.get('stock')).toContain(JSON.stringify(OUT_OF_STOCK));
    expect(steps.get('broken')).toContain('Login failed for ');
    expect(steps.get('login')).toContain('"user":{"id":7}');
    expect(steps.get('crash')).toContain('No access: Login failed for ');
    expect(steps.get('noEngine')).toContain('internal error');
  }, 60_000);

  it('gives no signature with a secret key and no session to the agent, also under normal names', async () => {
    const { all, steps, ofUser, userText } = await wholeWay(signedWorkflowIn(language));

    // The script and the server have the real values, and the user sees them.
    expect(ofUser?.steps.map((step) => step.state)).toEqual([
      ...['passed', 'passed', 'passed', 'failed'],
    ]);
    const [a, b] = JWT_START;
    expect(ofUser?.steps[2]?.result).toEqual({
      ...{ value: HEADER_SIGNATURE, upper: HEADER_SIGNATURE.toUpperCase() },
      ...{ checksum: BASE64_SIGNATURE, stage: STAGE_SIGNATURE },
      other: Buffer.from(BASE64_SIGNATURE, 'base64').toString('base64url'),
      ...{ a, b, c: JWT_SIGNATURE, whole: [a, b, JWT_SIGNATURE].join('.') },
      ...{ plain: PLAIN_SIGNATURE, hash: HASH },
    });
    expect(seen.join('\n')).toContain('"x-shop-hmac-sha256":"' + HEADER_SIGNATURE + '"');
    for (const credential of [ACCESS, PRIMARY_KEY, SESSION, REDIRECT_TOKEN]) {
      expect(userText).toContain(credential);
    }

    expectNoSecret(all);

    // Everything else stays readable.
    const signatures = steps.get('signatures') ?? '';
    for (const text of [...JWT_START, PLAIN_SIGNATURE, HASH, 'signed (hidden)', '"c":"(hidden)"']) {
      expect(signatures).toContain(text);
    }
    expect(steps.get('login')).toContain('req-visible-1');
    expect(steps.get('redirect')).toContain('/landing?access_token=(hidden)');
    expect(steps.get('page')).toContain('<h1>No stock left</h1>');
  }, 60_000);
});
