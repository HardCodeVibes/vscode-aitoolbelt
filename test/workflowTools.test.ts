// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/boardVscode')>('./helpers/boardVscode')
  ).fakeVscode(),
);
// Only the build of esbuild can read a Markdown file.
vi.mock('../src/workflows/agent/workflowDocumentation.md', () => ({ default: '# The text' }));

import { fileKey } from '../src/utils/folders';
import {
  parseDocumentationArgs,
  parseWorkflowsArgs,
  type WorkflowsArgs,
} from '../src/workflows/agent/toolArgs';
import { GET_WORKFLOW_DOCUMENTATION_TOOL, GET_WORKFLOWS_TOOL } from '../src/workflows/agent/tools';
import { UNTRUSTED_TEXT } from '../src/workflows/agent/toolTexts';
import { documentationTool, workflowsTool } from '../src/workflows/agent/workflowTools';
import { Approvals } from '../src/workflows/approval';
import { readWorkflows } from '../src/workflows/format';
import { workflowHash, workflowRevision } from '../src/workflows/revision';
import type { WorkflowParts } from '../src/workflows/workflowParts';
import { WorkflowService } from '../src/workflows/workflowService';
import { host, openDocument, resetHost, uriOf } from './helpers/boardVscode';

const SHOP = '/workspace/.aitools/api/shop.http-workflows';
const step = (id: string) => ({ id, type: 'request', request: 'GET /' + id });
const buy = {
  id: 'buy-product',
  title: 'Buy a product',
  owner: { team: 'shop' },
  fields: [
    { name: 'user', type: 'text', default: 'tester' },
    { name: 'password', type: 'secret' },
  ],
  steps: [step('a'), step('b'), step('c'), { ...step('d'), request: ['GET /d', 'X-A: 1'] }],
};
const list = { id: 'list', title: 'List', steps: [step('a')] };
const shop = {
  version: 1,
  openapi: 'shop.yaml',
  server: 'https://${HOST:dotenv}/v2',
  workflows: [buy, list],
};

let root: string;
let environment: vscode.Uri;
let service: WorkflowService;
let approvals: Approvals;
let parts: WorkflowParts;

const at = (...names: string[]): string =>
  path.join(root, 'env', 'workspace', '.aitools', ...names);

async function put(content: unknown, ...names: string[]): Promise<void> {
  await fs.mkdir(path.dirname(at(...names)), { recursive: true });
  await fs.writeFile(at(...names), typeof content === 'string' ? content : JSON.stringify(content));
}
const putShop = (content: unknown = shop) => put(content, 'api', 'shop.http-workflows');
const call = (args: WorkflowsArgs = {}) => workflowsTool(parts, environment, args);

beforeEach(async () => {
  resetHost();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-tools-')));
  environment = uriOf(root, 'env') as unknown as vscode.Uri;
  await fs.mkdir(at(), { recursive: true });
  const stored = new Map<string, unknown>();
  approvals = new Approvals({
    keys: () => [...stored.keys()],
    get: (key: string) => stored.get(key),
    update: (key: string, value: unknown) => {
      stored.set(key, value);
      return Promise.resolve();
    },
  } as vscode.Memento);
  service = new WorkflowService(approvals);
  // Without the stores of values, secrets and runs: a tool that reads one of them fails.
  parts = { service, approvals } as unknown as WorkflowParts;
});

afterEach(async () => {
  service.dispose();
  await fs.rm(root, { recursive: true, force: true });
});

describe('the list of workflows', () => {
  it('has one line per workflow, below its file', async () => {
    await putShop();
    await put({ version: 1, workflows: [] }, 'other', 'empty.http-workflows');
    const more = [
      { name: 'note', type: 'multiline' },
      { name: 'TOKEN', type: 'env' },
    ];
    const request = 'GET https://a.test/${page}?k=${KEY:dotenv}';
    await put(
      { version: 1, workflows: [{ ...list, fields: more, steps: [{ ...step('a'), request }] }] },
      'users.http-workflows',
    );
    const { isError, text } = await call();
    expect(isError).toBe(false);
    expect(text.split('\n')).toEqual([
      '/workspace/.aitools/users.http-workflows',
      'list "List" steps:1 fields:note(multiline),TOKEN(env),page,KEY(dotenv)',
      '',
      SHOP,
      'buy-product "Buy a product" steps:4 fields:user,password(secret),HOST(dotenv)',
      'list "List" steps:1 fields:HOST(dotenv)',
      '',
      '/workspace/.aitools/other/empty.http-workflows',
      'no workflows',
    ]);
  });

  it('shows exactly the line of the example in the description', async () => {
    await putShop({ version: 1, workflows: [buy] });
    const line = 'buy-product "Buy a product" steps:4 fields:user,password(secret)';
    expect(await call({ path: SHOP })).toEqual({ isError: false, text: SHOP + '\n' + line });
    expect(GET_WORKFLOWS_TOOL.description).toContain(line);
  });

  it('has only the file of "path"', async () => {
    await putShop();
    await put({ version: 1, workflows: [list] }, 'users.http-workflows');
    const { text } = await call({ path: '/workspace/.aitools/users.http-workflows' });
    expect(text).toBe('/workspace/.aitools/users.http-workflows\nlist "List" steps:1');
  });

  it('names a broken file with its problem, and shows the others', async () => {
    await putShop({ version: 1, workflows: [{ ...buy, steps: [step('a'), step('a')] }] });
    await put('{\n"version": 1,\nx }', 'api', 'text.http-workflows');
    await put({ version: 1, workflows: [list] }, 'users.http-workflows');
    const { isError, text } = await call();
    expect(isError).toBe(false);
    expect(text).toContain(
      SHOP + ' cannot be read (workflows[0].steps[1].id): "a" is there twice. Tell the user.',
    );
    expect(text).toContain('/workspace/.aitools/api/text.http-workflows cannot be read (line 3): ');
    expect(text).toContain('list "List" steps:1');
    expect(text).not.toContain(root);

    const one = await call({ path: SHOP });
    expect(one.isError).toBe(true);
    expect(one.text).toContain('is there twice');
  });

  it('keeps each workflow in one line without invisible characters', async () => {
    // The check of the file refuses line breaks, but not this invisible character.
    const title = 'Buy\u{2800} "now" ' + 'x'.repeat(500);
    await putShop({ version: 1, workflows: [{ ...list, title }] });
    const { text } = await call();
    const [, line = '', ...rest] = text.split('\n');
    expect(rest).toEqual([]);
    expect(line).toContain('list "Buy \\"now\\" xxx');
    expect(line).toMatch(/\.\.\." steps:1$/);
    expect(line).not.toMatch(/\u{2800}/u);
    expect(line.length).toBeLessThan(300);
  });

  it('says what to do when there is no file', async () => {
    const { isError, text } = await call();
    expect(isError).toBe(false);
    expect(text).toContain('There are no workflows');
    expect(text).toMatch(/vscode_get_workflow_documentation once\. Else stop\.$/);
  });
});

describe('one workflow', () => {
  it('is as in the file, with unknown fields, the file fields and the revision', async () => {
    await putShop();
    const { isError, text } = await call({ path: SHOP, id: 'buy-product' });
    expect(isError).toBe(false);
    const [file, openapi, server, revision, ...json] = text.split('\n');
    expect(file).toBe(SHOP);
    expect(openapi).toBe('openapi: "shop.yaml"');
    expect(server).toBe('server: "https://${HOST:dotenv}/v2"');
    expect(revision).toBe('Revision: ' + String(workflowRevision(shop, 'buy-product')));
    expect(revision).toMatch(/^Revision: [0-9a-f]{16}$/);
    expect(JSON.parse(json.join('\n'))).toEqual(buy);
  });

  it('says that a workflow is not in the file', async () => {
    await putShop();
    const { isError, text } = await call({ path: SHOP, id: 'sell' });
    expect(isError).toBe(true);
    expect(text).toContain(SHOP + ' has no workflow "sell".');
    expect(text).toMatch(/then stop\.$/);
  });

  it('is the same before and after the user approved it', async () => {
    await putShop();
    const before = [await call(), await call({ path: SHOP, id: 'list' })];
    const read = readWorkflows(JSON.stringify(shop));
    const workflow = read.ok ? read.file.workflows[1] : undefined;
    if (!read.ok || !workflow) {
      throw new Error('The file is broken.');
    }
    const uri = uriOf(at('api', 'shop.http-workflows')) as unknown as vscode.Uri;
    const hash = workflowHash(workflow, read.raw);
    await approvals.approve(await fileKey(uri), 'list', hash, ['https://a.test'], workflow);
    expect(approvals.find(await fileKey(uri), 'list', hash)).toBeDefined();
    expect([await call(), await call({ path: SHOP, id: 'list' })]).toEqual(before);
    expect(JSON.stringify(before)).not.toMatch(/approv/i);
  });
});

describe('files that cannot be used', () => {
  it.each([
    ['/workspace/shop.http-workflows', 'is not a .http-workflows file below /workspace/.aitools'],
    ['/workspace/.aitools/shop.json', 'is not a .http-workflows file below /workspace/.aitools'],
    ['/workspace/.aitools/../../x.http-workflows', 'is not a file below /workspace'],
    ['/workspace/.aitools/none.http-workflows', 'does not exist'],
  ])('refuses %s', async (file, reason) => {
    const { isError, text } = await call({ path: file });
    expect(isError).toBe(true);
    expect(text).toContain(reason);
    expect(text).toMatch(
      /Do not call this tool with this path again until the file has changed\.$/,
    );
    expect(text).not.toContain(root);
  });

  it.skipIf(process.platform === 'win32')('follows no symbolic link', async () => {
    await fs.writeFile(path.join(root, 'outside.http-workflows'), JSON.stringify(shop));
    await fs.symlink(path.join(root, 'outside.http-workflows'), at('link.http-workflows'));
    expect((await call()).text).toContain('There are no workflows');
    const { isError, text } = await call({ path: '/workspace/.aitools/link.http-workflows' });
    expect(isError).toBe(true);
    expect(text).toContain('symbolic link');
  });

  it('says that the user has unsaved changes', async () => {
    await putShop();
    const document = await openDocument(uriOf(at('api', 'shop.http-workflows')));
    document.type('{');
    const { isError, text } = await call({ path: SHOP });
    expect(isError).toBe(true);
    expect(text).toContain('unsaved changes');
    expect(text).toContain('Do not call this tool with this path again');
  });

  it('reads nothing in a folder without trust', async () => {
    await putShop();
    host.progress.trusted = false;
    const text = UNTRUSTED_TEXT;
    expect(text).toContain('did not trust this folder');
    expect(text).toContain('Do not call this tool again');
    expect(await call()).toEqual({ isError: true, text });
    expect(await call({ path: '/workspace/.aitools/none.http-workflows' })).toEqual({
      isError: true,
      text,
    });
  });

  it('shows no text of an unknown error', async () => {
    await putShop();
    vi.spyOn(service, 'read').mockRejectedValue(new Error('EACCES ' + root));
    const { isError, text } = await call({ path: SHOP });
    expect(isError).toBe(true);
    expect(text).toContain('Do not call this tool again');
    expect(text).not.toContain(root);
  });
});

describe('the arguments', () => {
  it('are read', () => {
    expect(parseWorkflowsArgs({})).toEqual({ ok: true, value: {} });
    const args = { path: SHOP, id: 'buy' };
    expect(parseWorkflowsArgs(args)).toEqual({ ok: true, value: args });
    expect(parseDocumentationArgs({})).toEqual({ ok: true, value: {} });
  });

  it.each([
    [{ id: 'buy' }, 'id needs path'],
    [{ path: 1 }, 'path'],
    [{ path: SHOP, id: 'a\nb' }, 'id'],
    [{ file: 'x' }, 'unknown field: file'],
  ])('%j is refused', (args, reason) => {
    const parsed = parseWorkflowsArgs(args);
    expect(parsed.ok ? '' : parsed.error).toContain(reason);
  });

  it('are none for the documentation', () => {
    const parsed = parseDocumentationArgs({ page: 1 });
    expect(parsed.ok ? '' : parsed.error).toContain('unknown field: page');
  });
});

describe('the definitions', () => {
  it.each([GET_WORKFLOWS_TOOL, GET_WORKFLOW_DOCUMENTATION_TOOL])(
    '$name has an example, and says what each parameter does',
    ({ description, inputSchema }) => {
      expect(description).toContain('Example: {}\n->');
      expect(inputSchema.additionalProperties).toBe(false);
      expect(inputSchema.required).toEqual([]);
      for (const property of Object.values(inputSchema.properties)) {
        expect(property.description).toMatch(/^Optional\..+Default: /);
      }
    },
  );

  it('the documentation tool gives the text and says to call it once', () => {
    expect(documentationTool()).toEqual({ isError: false, text: '# The text' });
    expect(GET_WORKFLOW_DOCUMENTATION_TOOL.description).toContain('do not call it again');
  });
});
