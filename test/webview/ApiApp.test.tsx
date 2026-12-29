// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, Ref } from 'react';
import { useImperativeHandle, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: ({ secondary, ...props }: ComponentProps<'button'> & { secondary?: boolean }) => (
    <button data-secondary={secondary} {...props} />
  ),
}));

const goneTo = vi.hoisted(() => [] as number[]);
interface FakeProps {
  text: string;
  language: string;
  label: string;
  readOnly?: boolean;
  onChange?: (text: string) => void;
  onSubmit?: () => void;
  ref?: Ref<unknown>;
}
// CodeMirror needs a real layout. Its own logic is in CodeEditor.test.tsx.
vi.mock('../../src/webview/shared/CodeEditor', () => ({
  CodeEditor: (props: FakeProps) => {
    const box = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(props.ref, () => ({
      replaceAll: (text: string) => {
        if (box.current) {
          box.current.value = text;
        }
      },
      focus: () => box.current?.focus(),
      goToLine: (line: number) => goneTo.push(line),
    }));
    return (
      <textarea
        ref={box}
        aria-label={props.label}
        data-language={props.language}
        defaultValue={props.text}
        readOnly={props.readOnly}
        onChange={(event) => props.onChange?.(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.ctrlKey) {
            event.preventDefault();
            props.onSubmit?.();
          }
        }}
      />
    );
  },
}));

import {
  API_STRINGS,
  type ApiFromWebview,
  type ApiToWebview,
  isApiMessage,
} from '../../src/api/protocol';
import type { ApiEndpoint, ApiInfo, HistoryLine } from '../../src/api/types';
import type { FieldView } from '../../src/prompts/protocol';
import { App, EDIT_DELAY_MS, type PageState } from '../../src/webview/api/App';
import type { VsCodeApi } from '../../src/webview/vscodeApi';

type Message<T extends ApiToWebview['type']> = Extract<ApiToWebview, { type: T }>;

const endpoint = (method: string, path: string, more: Partial<ApiEndpoint> = {}): ApiEndpoint => ({
  id: method + ' ' + path,
  method,
  path,
  title: '',
  tags: [],
  deprecated: false,
  ...more,
});
const LIST = endpoint('GET', '/products', { title: 'List products', tags: ['Products'] });
const CREATE = endpoint('POST', '/carts', { title: 'Create a cart', tags: ['Carts'] });
const ADD = endpoint('POST', '/carts/{cartId}/items', {
  title: 'Add an item to a cart',
  tags: ['Carts'],
  operationId: 'addToCart',
});
const ORDERS = endpoint('GET', '/orders', {
  title: 'List your orders',
  tags: ['Orders'],
  deprecated: true,
});
const INFO: ApiInfo = {
  title: 'Shop API',
  version: '2.4.0',
  spec: 'OpenAPI 3.1',
  servers: [
    { url: 'https://api.shop.example/v2', description: 'Production' },
    { url: 'http://localhost:8080/v2' },
  ],
  endpoints: [LIST, CREATE, ADD, ORDERS],
  problems: [],
};
const API: Message<'api'> = {
  type: 'api',
  info: INFO,
  server: 'https://api.shop.example/v2',
  trusted: true,
  remote: false,
  copyFormat: 'python',
  environments: { names: [] },
};
const field = (name: string, more: Partial<FieldView> = {}): FieldView => ({
  name,
  type: 'text',
  value: '',
  fixed: false,
  status: 'empty',
  ...more,
});
const fields = (...views: FieldView[]): Message<'fields'> => ({
  type: 'fields',
  fields: views,
  problems: [],
  scriptsApproved: false,
});
const id = (index: number): string =>
  String(1000 - index) + '-00000000-0000-4000-8000-000000000000';
const line = (index: number, more: Partial<HistoryLine> = {}): HistoryLine => ({
  id: id(index),
  at: Date.now(),
  method: 'POST',
  url: 'https://api.shop.example/v2/carts/c_' + String(index) + '/items',
  server: 'https://api.shop.example/v2',
  status: 201,
  durationMs: 142,
  size: 12,
  ...more,
});
const entry = (entryLine: HistoryLine, more: Partial<Message<'entry'>> = {}): Message<'entry'> => ({
  type: 'entry',
  line: entryLine,
  request: 'POST https://api.shop.example/v2/sent',
  head: 'HTTP/1.1 201 Created\r\nContent-Type: application/json',
  body: { kind: 'json', pretty: '{\n  "id": 3\n}', raw: '{"id":3}', cut: false, size: 12 },
  bodyEnding: '.json',
  ...more,
});

let sent: ApiFromWebview[];
let states: PageState[];

function open(...messages: ApiToWebview[]): ReturnType<typeof render> {
  const api: VsCodeApi<ApiFromWebview, PageState> = {
    postMessage: (message) => {
      expect(isApiMessage(message)).toBe(true);
      sent.push(message);
    },
    getState: () => states.at(-1),
    setState: (state) => {
      states.push(state);
    },
  };
  const result = render(<App api={api} />);
  post(...messages);
  return result;
}

function post(...messages: ApiToWebview[]): void {
  act(() => {
    for (const data of messages) {
      window.dispatchEvent(new MessageEvent('message', { data }));
    }
  });
}

/** An open client with a request that nobody changed. */
function openClient(...more: ApiToWebview[]): void {
  open(
    API,
    { type: 'draft', text: 'GET /products', endpointId: LIST.id, isFilled: true },
    fields(),
    { type: 'history', lines: [] },
    ...more,
  );
}

const last = <T extends ApiFromWebview['type']>(type: T) =>
  sent.findLast((message) => message.type === type) as (ApiFromWebview & { type: T }) | undefined;
const count = (type: ApiFromWebview['type']): number =>
  sent.filter((message) => message.type === type).length;
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name });
const request = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Request' });
const response = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Response' });
const openList = async (): Promise<HTMLElement> => {
  await userEvent.click(button(/endpoints$/));
  return screen.getByRole('combobox', { name: 'Search endpoints' });
};
/** Of the endpoint list or the history: a native select has options too. */
const rowsOf = (list: string): HTMLElement[] =>
  within(screen.getByRole('listbox', { name: list })).queryAllByRole('option');
const options = (): string[] => rowsOf('Endpoints').map((option) => option.textContent);

beforeEach(() => {
  sent = [];
  states = [];
  goneTo.length = 0;
});
afterEach(() => {
  cleanup();
});

describe('start', () => {
  it('says ready and shows the text of the draft', () => {
    const { container } = open();
    expect(sent).toEqual([{ type: 'ready' }]);
    expect(container.textContent).toBe('');
    post(API, { type: 'draft', text: 'GET /products', endpointId: LIST.id });
    expect(screen.getByRole('heading', { name: 'Shop API' })).toBeTruthy();
    expect(screen.getByText('2.4.0 · OpenAPI 3.1')).toBeTruthy();
    expect(request().value).toBe('GET /products');
    expect(screen.getByText('Send a request to see the response.')).toBeTruthy();
    expect(count('edit')).toBe(0);
  });

  it.each([
    ['notOpenApi', 'This is not an OpenAPI file.'],
    ['syntax', 'The file has an error.'],
    ['tooBig', 'The file is too big.'],
  ] as const)('has Open as Text for a file with the problem %s', async (reason, text) => {
    open({ type: 'error', reason, message: 'Bad thing', line: 4 }, { type: 'history', lines: [] });
    expect(screen.getByRole('heading', { name: text })).toBeTruthy();
    expect(screen.getByText('Line 4: Bad thing')).toBeTruthy();
    await userEvent.click(button('Open as Text'));
    expect(last('openText')).toBeDefined();
    post(API, { type: 'draft', text: '' });
    expect(screen.queryByText(text)).toBeNull();
  });

  it('says that the list is the last good one', () => {
    openClient({ ...API, stale: { message: 'Bad indent', line: 7 } });
    expect(
      screen.getByText(
        'The file has an error. The list shows the last version that could be read.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Line 7: Bad indent')).toBeTruthy();
  });

  it('has a note for untrusted folders, and Send is off with this reason', async () => {
    openClient({ ...API, trusted: false });
    expect(screen.getByText('Trust this folder to send requests.')).toBeTruthy();
    const send = button('Send');
    expect(send.title).toBe('Trust this folder to send requests.');
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(request(), { key: 'Enter', ctrlKey: true });
    await userEvent.click(send);
    expect(count('send')).toBe(0);
  });
});

describe('endpoints', () => {
  it('fills an unchanged text with a click, and only selects when the text was changed', async () => {
    openClient();
    await openList();
    await userEvent.click(screen.getByRole('option', { name: /items/ }));
    expect(last('fill')).toEqual({ type: 'fill', endpointId: ADD.id });
    post({ type: 'filled', text: 'POST /carts/1/items', endpointId: ADD.id });
    expect(request().value).toBe('POST /carts/1/items');
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    fireEvent.change(request(), { target: { value: 'POST /mine' } });
    await openList();
    await userEvent.click(screen.getByRole('option', { name: /orders/ }));
    expect(count('fill')).toBe(1);
    expect(screen.getByRole('listbox')).toBeTruthy();
    // The bar shows the selected one.
    expect(button(/endpoints$/).textContent).toContain('/orders');
    expect(request().value).toBe('POST /mine');
  });

  it('fills an empty text with a click', async () => {
    open(API, { type: 'draft', text: '  \n' });
    await openList();
    await userEvent.click(screen.getByRole('option', { name: /orders/ }));
    expect(last('fill')).toEqual({ type: 'fill', endpointId: ORDERS.id });
  });

  it('does not fill with a click when the stored text was changed before', async () => {
    open(API, { type: 'draft', text: 'GET /mine', endpointId: LIST.id });
    await openList();
    await userEvent.click(screen.getByRole('option', { name: /orders/ }));
    expect(count('fill')).toBe(0);
  });

  it('waits for a slow double-click, and a click on another row counts', async () => {
    openClient();
    await openList();
    fireEvent.click(screen.getByRole('option', { name: /items/ }), { detail: 1 });
    await new Promise((resolve) => setTimeout(resolve, 450));
    // The second click of a slow double-click: still in the list, and no second fill.
    fireEvent.click(screen.getByRole('option', { name: /items/ }), { detail: 1 });
    expect(count('fill')).toBe(1);
    fireEvent.click(screen.getByRole('option', { name: /orders/ }), { detail: 1 });
    expect(last('fill')).toEqual({ type: 'fill', endpointId: ORDERS.id });
    expect(count('fill')).toBe(2);
    // The time starts again.
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(screen.queryByRole('listbox')).not.toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });
  });

  it('sends with Ctrl+Enter right after a click, with the text of the endpoint', async () => {
    openClient();
    const pressAfterClick = async (name: RegExp): Promise<void> => {
      await openList();
      await userEvent.click(screen.getByRole('option', { name }));
      await userEvent.keyboard('{Control>}{Enter}{/Control}');
      expect(screen.queryByRole('listbox')).toBeNull();
    };
    await pressAfterClick(/items/);
    // The text of the endpoint is not there yet.
    expect(count('send')).toBe(0);
    post({ type: 'filled', text: 'POST /carts/1/items', endpointId: ADD.id });
    expect(last('send')).toEqual({ type: 'send', text: 'POST /carts/1/items', allowEmpty: false });
    post({ type: 'filled', text: 'POST /carts/1/items', endpointId: ADD.id });
    expect(count('send')).toBe(1);
    expect(count('fill')).toBe(1);

    // The user does something else before the text comes.
    await pressAfterClick(/orders/);
    fireEvent.change(request(), { target: { value: 'GET /typed' } });
    post({ type: 'filled', text: 'GET /orders', endpointId: ORDERS.id });
    expect(count('send')).toBe(1);

    // The text is there already.
    await openList();
    await userEvent.click(screen.getByRole('option', { name: /items/ }));
    post({ type: 'filled', text: 'POST /carts/1/items', endpointId: ADD.id });
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(count('send')).toBe(2);
    expect(last('send')?.text).toBe('POST /carts/1/items');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('always fills with a double-click and with Enter', async () => {
    open(API, { type: 'draft', text: 'GET /mine', endpointId: LIST.id });
    await openList();
    await userEvent.dblClick(screen.getByRole('option', { name: /orders/ }));
    expect(sent.filter(({ type }) => type === 'fill')).toEqual([
      { type: 'fill', endpointId: ORDERS.id },
    ]);
    expect(screen.queryByRole('listbox')).toBeNull();

    await openList();
    await userEvent.keyboard('/carts{Enter}');
    expect(last('fill')).toEqual({ type: 'fill', endpointId: CREATE.id });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('groups by tag and finds title, path, tag and operationId', async () => {
    openClient();
    const search = await openList();
    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
      'Products',
      'Carts',
      'Orders',
    ]);
    for (const [text, paths] of [
      ['item', ['/carts/{cartId}/items']],
      ['/carts', ['/carts', '/carts/{cartId}/items']],
      ['Orders', ['/orders']],
      ['addtocart', ['/carts/{cartId}/items']],
      ['post cart create', ['/carts']],
    ] as const) {
      await userEvent.clear(search);
      await userEvent.type(search, text.replaceAll('{', '{{'));
      await waitFor(() => {
        expect(options().map((name) => /\/.*?(?=(?:List|Create|Add) )/.exec(name)?.[0])).toEqual(
          paths,
        );
      });
      expect(within(screen.getByRole('dialog')).getByRole('status').textContent).toBe(
        paths.length === 1 ? '1 endpoint' : String(paths.length) + ' endpoints',
      );
    }
    await userEvent.type(search, 'zzz');
    await waitFor(() => {
      expect(within(screen.getByRole('dialog')).getByRole('status').textContent).toBe(
        'No endpoints found.',
      );
    });
  });

  it('moves with the arrow keys, and Escape gives the focus back', async () => {
    openClient();
    request().focus();
    fireEvent.keyDown(request(), { key: 'k', ctrlKey: true });
    const search = screen.getByRole('combobox', { name: 'Search endpoints' });
    expect(document.activeElement).toBe(search);
    const active = (): string | null | undefined =>
      document.getElementById(search.getAttribute('aria-activedescendant') ?? '')?.textContent;
    // The current endpoint.
    expect(active()).toContain('/products');
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(active()).toContain('/carts/{cartId}/items');
    await userEvent.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    expect(active()).toContain('/orders');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(request());
    expect(count('fill')).toBe(0);
  });

  it('marks a deprecated endpoint with text', async () => {
    openClient();
    await openList();
    expect(screen.getByRole('option', { name: /orders/ }).textContent).toContain('Deprecated');
    expect(screen.getByRole('option', { name: /products/ }).textContent).not.toContain(
      'Deprecated',
    );
  });

  it('names the endpoints that are not in the list', async () => {
    openClient({ ...API, info: { ...INFO, problems: ['/a: not found', '/b: not found'] } });
    await openList();
    const list = within(screen.getByRole('dialog'));
    expect(list.getByText('Some endpoints are not in the list.')).toBeTruthy();
    expect(list.getByText('/a: not found')).toBeTruthy();
    expect(list.getByText('/b: not found')).toBeTruthy();
  });

  it('shows the parameters and schemas with the info button', async () => {
    openClient();
    await userEvent.click(button('Show Details'));
    expect(last('info')).toEqual({ type: 'info', endpointId: LIST.id });
    post({
      type: 'info',
      operation: {
        endpoint: LIST,
        description: 'All products of the shop.',
        parameters: [
          { name: 'page', in: 'query', required: true, schema: { type: 'integer' } },
          { name: 'sort', in: 'query', required: false, description: 'The order', schema: {} },
        ],
        body: { contentType: 'application/json', schema: { type: 'object' } },
        responses: [
          {
            status: '200',
            description: 'A page',
            schema: { type: 'object', properties: { total: { type: 'integer' } } },
          },
        ],
        security: [],
        problems: ['This address on the web is not read: https://x.test'],
      },
    });
    const details = within(screen.getByRole('region', { name: 'Details' }));
    expect(details.getByText('All products of the shop.')).toBeTruthy();
    expect(details.getByRole('row', { name: /page.*query.*integer.*Required/ })).toBeTruthy();
    expect(details.getByRole('row', { name: /sort/ }).textContent).not.toContain('Required');
    expect(details.getByText(/"total"\?: integer/)).toBeTruthy();
    expect(details.getByText('This address on the web is not read: https://x.test')).toBeTruthy();
    await userEvent.click(button('Show Details'));
    expect(screen.queryByRole('region', { name: 'Details' })).toBeNull();
  });
});

describe('header', () => {
  it('sends the chosen server and an own address', async () => {
    openClient();
    const server = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Server' });
    await userEvent.selectOptions(server, 'http://localhost:8080/v2');
    expect(last('setServer')).toEqual({ type: 'setServer', url: 'http://localhost:8080/v2' });
    await userEvent.selectOptions(server, 'https://api.shop.example/v2 (Production)');
    // The first server follows the file.
    expect(last('setServer')).toEqual({ type: 'setServer', url: '' });

    await userEvent.selectOptions(server, 'Other...');
    const input = screen.getByRole('textbox', { name: 'Address of the server' });
    expect(document.activeElement).toBe(input);
    await userEvent.type(input, 'localhost:3000{Enter}');
    expect(last('setServer')).toEqual({ type: 'setServer', url: 'localhost:3000' });
    expect(count('setServer')).toBe(3);
    post({ ...API, server: 'http://localhost:3000' });
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Server' }).value).toBe(
      'http://localhost:3000',
    );
  });

  it('leaves the own address with Escape', async () => {
    openClient();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Server' }), 'Other...');
    await userEvent.keyboard('abc{Escape}');
    expect(count('setServer')).toBe(0);
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Server' }));
  });

  it('says where requests start in a remote window', () => {
    const text = 'Requests start on the remote machine. localhost is that machine.';
    openClient();
    expect(screen.queryByText(text)).toBeNull();
    post({ ...API, remote: true });
    const server = screen.getByRole('combobox', { name: 'Server' });
    expect(server.title).toContain(text);
    expect(
      document.getElementById(server.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(text);
  });

  it('has the environments only when a file has a name', async () => {
    openClient({ ...API, environments: { names: [''], selected: '' } });
    expect(screen.queryByRole('combobox', { name: 'Environment' })).toBeNull();
    post({ ...API, environments: { names: ['', 'staging'] } });
    const list = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Environment' });
    expect(list.selectedOptions[0]?.textContent).toBe('Choose...');
    await userEvent.selectOptions(list, 'staging');
    expect(last('setEnvironment')).toEqual({ type: 'setEnvironment', name: 'staging' });
    post({ ...API, environments: { names: ['', 'staging'], selected: '' } });
    expect(list.selectedOptions[0]?.textContent).toBe('Default');
    expect(within(list).queryByText('Choose...')).toBeNull();
    // The file of the choice is gone.
    post({ ...API, environments: { names: ['', 'staging'], selected: 'old' } });
    expect(list.selectedOptions[0]?.textContent).toBe('old');
  });
});

describe('request', () => {
  it('sends typed text after a short time, but not what the extension sent', async () => {
    openClient();
    fireEvent.change(request(), { target: { value: 'GET /a' } });
    expect(count('edit')).toBe(0);
    await waitFor(() => {
      expect(last('edit')).toEqual({ type: 'edit', text: 'GET /a' });
    });
    fireEvent.change(request(), { target: { value: 'GET /ab' } });
    post({ type: 'filled', text: 'GET /orders', endpointId: ORDERS.id });
    await new Promise((resolve) => setTimeout(resolve, EDIT_DELAY_MS + 50));
    expect(last('edit')).toEqual({ type: 'edit', text: 'GET /a' });
  });

  it('stores the shown text when the user typed before the answer to a fill', async () => {
    openClient();
    await openList();
    await userEvent.click(screen.getByRole('option', { name: /orders/ }));
    fireEvent.change(request(), { target: { value: 'GET /typed' } });
    fireEvent.blur(window);
    expect(last('edit')).toEqual({ type: 'edit', text: 'GET /typed' });
    post({ type: 'filled', text: 'GET /orders', endpointId: ORDERS.id });
    expect(request().value).toBe('GET /orders');
    expect(last('edit')).toEqual({ type: 'edit', text: 'GET /orders' });
    expect(count('edit')).toBe(2);
  });

  it('sends typed text before a new server', async () => {
    openClient();
    fireEvent.change(request(), { target: { value: 'GET /a' } });
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Server' }),
      'http://localhost:8080/v2',
    );
    expect(sent.slice(-2).map(({ type }) => type)).toEqual(['edit', 'setServer']);
  });

  it('turns Send into Cancel while a request runs', async () => {
    openClient();
    fireEvent.change(request(), { target: { value: 'GET /a' } });
    await userEvent.click(button('Send'));
    expect(last('send')).toEqual({ type: 'send', text: 'GET /a', allowEmpty: false });
    post({ type: 'sending', active: true });
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.keyDown(request(), { key: 'Enter', ctrlKey: true });
    expect(count('send')).toBe(1);
    await userEvent.click(button('Cancel'));
    expect(last('cancel')).toBeDefined();
    post({ type: 'sending', active: false });
    expect(button('Send')).toBeTruthy();
  });

  it('sends with Ctrl+Enter, in the editor and in a field', async () => {
    openClient(fields(field('id')));
    fireEvent.keyDown(request(), { key: 'Enter', ctrlKey: true });
    expect(count('send')).toBe(1);
    await userEvent.type(screen.getByLabelText('id'), 'x');
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(sent.slice(-2)).toEqual([
      { type: 'setValue', name: 'id', value: 'x' },
      { type: 'send', text: 'GET /products', allowEmpty: false },
    ]);
    expect(document.activeElement).toBe(screen.getByLabelText('id'));
  });

  it('refuses a text that the extension would ignore', async () => {
    openClient();
    fireEvent.change(request(), { target: { value: 'x'.repeat(1_000_001) } });
    expect(
      screen.getByText('The text is too long. The limit is 1,000,000 characters.'),
    ).toBeTruthy();
    await userEvent.click(button('Send'));
    expect(count('send')).toBe(0);
  });

  it('lists the problems and goes to their line', async () => {
    openClient({ ...fields(), problems: [{ line: 2, message: 'This is not a header.' }] });
    await userEvent.click(button('Line 2: This is not a header.'));
    expect(goneTo).toEqual([2]);
  });

  it('keeps its own keys away from VS Code, and no others', () => {
    openClient();
    const seen: string[] = [];
    const listener = (event: KeyboardEvent): void => {
      seen.push(event.key);
    };
    window.addEventListener('keydown', listener);
    const press = (key: string, more: KeyboardEventInit = {}): void => {
      fireEvent.keyDown(request(), { key, ctrlKey: true, ...more });
    };
    for (const mod of [{}, { ctrlKey: false, metaKey: true }]) {
      ['Enter', 'z', 'y', 'f', 'k'].forEach((key) => {
        press(key, mod);
      });
      press('Z', { ...mod, shiftKey: true });
    }
    // The same key on a Russian keyboard.
    press('я', { code: 'KeyZ' });
    expect(seen).toEqual([]);
    press('s');
    press('w');
    press('P', { shiftKey: true });
    press('F', { shiftKey: true });
    press('z', { ctrlKey: false });
    window.removeEventListener('keydown', listener);
    expect(seen).toEqual(['s', 'w', 'P', 'F', 'z']);
  });
});

describe('copy as', () => {
  it('has names for the buttons, also when only their icons are there', () => {
    openClient();
    for (const name of ['Add to Workflow', 'Copy As']) {
      expect(button(name).getAttribute('aria-label')).toBe(name);
      expect(button(name).title).toBe(name);
    }
  });

  it('has all formats in groups, with the last choice on top', async () => {
    openClient();
    await userEvent.click(button('Copy As'));
    const menu = within(screen.getByRole('menu', { name: 'Copy As' }));
    const names = menu.getAllByRole('menuitem').map(({ textContent }) => textContent);
    expect(names).toEqual([
      'Python (requests)',
      'cURL (Bash)',
      'cURL (PowerShell)',
      'PowerShell',
      'wget',
      'JavaScript (fetch)',
      'JavaScript (XHR)',
      'JavaScript (node:http)',
      'C# (HttpClient)',
      'Dart/Flutter (http)',
      'Go (net/http)',
      'Java (HttpClient)',
      'Kotlin (OkHttp)',
      'PHP (cURL)',
      'Python (requests)',
      'Ruby (Net::HTTP)',
      'Swift (URLSession)',
    ]);
    expect(menu.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
      'Shell',
      'JavaScript',
      'Other Languages',
    ]);
  });

  it('works with the keyboard only', async () => {
    openClient();
    button('Copy As').focus();
    await userEvent.keyboard('{Enter}{ArrowDown}{ArrowDown}{Enter}');
    expect(last('copyAs')).toEqual({
      type: 'copyAs',
      format: 'curlPowerShell',
      text: 'GET /products',
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button('Copy As'));
    await userEvent.keyboard('{Enter}{End}{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(count('copyAs')).toBe(1);
  });
});

describe('fields', () => {
  it('sends typed values, and typing wins over an old value', async () => {
    openClient(fields(field('cartId')));
    const input = screen.getByLabelText<HTMLInputElement>('cartId');
    await userEvent.type(input, 'abc');
    post(fields(field('cartId', { value: 'a', status: 'ok' })));
    expect(input.value).toBe('abc');
    await waitFor(() => {
      expect(last('setValue')).toEqual({ type: 'setValue', name: 'cartId', value: 'abc' });
    });
    expect(count('setValue')).toBe(1);
  });

  it('marks empty fields, moves to the first one and has Send Anyway', async () => {
    openClient(fields(field('a', { value: '1', status: 'ok' }), field('b'), field('c')));
    await userEvent.click(button('Send'));
    post(
      { type: 'sending', active: true },
      { type: 'emptyFields', names: ['b', 'c'] },
      {
        type: 'sending',
        active: false,
      },
    );
    expect(screen.getByText('These fields are empty: b, c')).toBeTruthy();
    const invalid = (name: string): string | null =>
      screen.getByLabelText(name).getAttribute('aria-invalid');
    expect([invalid('a'), invalid('b'), invalid('c')]).toEqual([null, 'true', 'true']);
    expect(document.activeElement).toBe(screen.getByLabelText('b'));
    await userEvent.click(button('Send Anyway'));
    expect(last('send')).toEqual({ type: 'send', text: 'GET /products', allowEmpty: true });
    expect(screen.queryByText(/These fields are empty/)).toBeNull();
  });

  it('removes the mark when the field has a value', () => {
    openClient(
      fields(field('b'), field('c')),
      { type: 'sending', active: true },
      {
        type: 'emptyFields',
        names: ['b', 'c'],
      },
      { type: 'sending', active: false },
    );
    post(fields(field('b', { value: '1', status: 'ok' }), field('c')));
    expect(screen.getByText('These fields are empty: c')).toBeTruthy();
    post(
      fields(field('b', { value: '1', status: 'ok' }), field('c', { value: '1', status: 'ok' })),
    );
    expect(screen.queryByText(/These fields are empty/)).toBeNull();
  });

  it('shows the path and the size of an upload, and no size without a file', () => {
    const upload = { type: 'upload', value: '', status: 'ok', size: 1_258_291 } as const;
    openClient(
      fields(
        field('photo', { ...upload, path: 'a/photo.png' }),
        field('other', { ...upload, path: 'b/photo.png' }),
        field('none', { type: 'upload' }),
      ),
    );
    const group = (name: string): string => screen.getByRole('group', { name }).textContent;
    expect(group('photo')).toContain('a/photo.png');
    expect(group('other')).toContain('b/photo.png');
    expect(group('photo')).toContain('1.2 MB');
    expect(group('none')).toContain('No file chosen.');
    expect(group('none')).not.toMatch(/\d (?:B|KB|MB)/);
  });

  it('keeps the mark of an upload like the one of a file', () => {
    const chosen = { value: 'a.png', status: 'ok' } as const;
    openClient(
      fields(field('f', { type: 'file', ...chosen }), field('u', { type: 'upload', ...chosen })),
      { type: 'sending', active: true },
      { type: 'emptyFields', names: ['f', 'u'] },
      { type: 'sending', active: false },
    );
    expect(screen.getByText('These fields are empty: f, u')).toBeTruthy();
  });

  it('has no Send Anyway after Copy As', async () => {
    openClient(fields(field('host')));
    await userEvent.click(button('Copy As'));
    await userEvent.keyboard('{Enter}');
    post({ type: 'emptyFields', names: ['host'] });
    expect(screen.getByText('These fields are empty: host')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send Anyway' })).toBeNull();
  });

  it('sends a secret once and keeps it nowhere', async () => {
    openClient(fields(field('token', { type: 'secret' })));
    const input = screen.getByLabelText<HTMLInputElement>('token');
    expect(input.type).toBe('password');
    expect(input.placeholder).toBe('Not set');
    await userEvent.type(input, 'geheim-1');
    expect(count('setValue')).toBe(0);
    await userEvent.tab();
    expect(sent.filter(({ type }) => type === 'setValue')).toEqual([
      { type: 'setValue', name: 'token', value: 'geheim-1' },
    ]);
    expect(input.value).toBe('');
    post(fields(field('token', { type: 'secret', status: 'ok' })));
    expect(input.placeholder).toBe('Saved');
    expect(document.body.innerHTML).not.toContain('geheim-1');
    expect(JSON.stringify(states)).not.toContain('geheim-1');
    // Nothing typed: the stored value stays.
    input.focus();
    await userEvent.tab();
    expect(count('setValue')).toBe(1);
    await userEvent.click(button('Delete the saved value of token'));
    expect(last('setValue')).toEqual({ type: 'setValue', name: 'token', value: '' });
  });

  it('sends a typed secret before the request', async () => {
    openClient(fields(field('token', { type: 'secret' })));
    await userEvent.type(screen.getByLabelText('token'), 'geheim-1');
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(sent.slice(-2).map(({ type }) => type)).toEqual(['setValue', 'send']);
  });

  describe('a typed secret that is saved early', () => {
    const early: [string, (input: HTMLElement) => void][] = [
      // As in VS Code: no other element gets the focus.
      [
        'the window loses the focus',
        (input) => {
          input.blur();
          expect(document.activeElement).toBe(document.body);
        },
      ],
      [
        'the mouse leaves the page',
        () => fireEvent(document.documentElement, new Event('mouseleave')),
      ],
      [
        'a key can change the tab',
        (input) => fireEvent.keyDown(input, { key: 'PageDown', ctrlKey: true }),
      ],
      [
        'the page is hidden',
        () => {
          const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          fireEvent(document, new Event('visibilitychange'));
          hidden.mockRestore();
        },
      ],
    ];
    const openSecret = (more: Partial<FieldView> = {}): HTMLInputElement => {
      openClient(fields(field('token', { type: 'secret', ...more })));
      return screen.getByLabelText<HTMLInputElement>('token');
    };
    const values = (): string[] =>
      sent.flatMap((message) => (message.type === 'setValue' ? [message.value] : []));
    const saved = fields(field('token', { type: 'secret', status: 'ok' }));
    const deleteButton = (): HTMLElement | null =>
      screen.queryByRole('button', { name: 'Delete the saved value of token' });

    it.each(early)('stays in the field when %s, and goes out once', async (_, leave) => {
      const input = openSecret();
      await userEvent.type(input, 'half');
      leave(input);
      leave(input);
      expect(values()).toEqual(['half']);
      post(saved);
      expect(input.value).toBe('half');
      // Nothing says that this is the whole value, but it is stored and can be deleted.
      expect(input.placeholder).toBe('Not set');
      expect(deleteButton()).not.toBeNull();
      // Changed, and changed back.
      await userEvent.type(input, 'x{Backspace}');
      leave(input);
      expect(values()).toEqual(['half']);
      await userEvent.type(input, '-rest');
      await userEvent.tab();
      expect(values()).toEqual(['half', 'half-rest']);
      expect(input.value).toBe('');
      expect(input.placeholder).toBe('Saved');
      expect(deleteButton()).not.toBeNull();
    });

    it.each([
      ['Tab', '{Tab}'],
      ['Enter', '{Enter}'],
      ['Send', '{Control>}{Enter}{/Control}'],
    ])('leaves the field with %s, and is not sent again', async (_, keys) => {
      const input = openSecret();
      await userEvent.type(input, 'all');
      input.blur();
      expect(input.value).toBe('all');
      await userEvent.click(input);
      await userEvent.keyboard(keys);
      expect(input.value).toBe('');
      expect(values()).toEqual(['all']);
    });

    it('leaves the field when the user comes back to another element', async () => {
      const input = openSecret();
      await userEvent.type(input, 'half');
      input.blur();
      expect(input.value).toBe('half');
      await userEvent.click(button('Send'));
      expect(input.value).toBe('');
      expect(values()).toEqual(['half']);
    });

    it('is deleted when the user empties the field', async () => {
      const input = openSecret();
      await userEvent.type(input, 'half');
      input.blur();
      post(saved);
      await userEvent.clear(input);
      expect(values()).toEqual(['half', '']);
      expect(input.placeholder).toBe('Not set');
      // Once. The next text starts from nothing.
      await userEvent.type(input, 'x{Backspace}');
      await userEvent.tab();
      expect(values()).toEqual(['half', '']);
    });

    it('is not saved by a click on the trash icon, which deletes the stored value', async () => {
      const input = openSecret({ status: 'ok' });
      await userEvent.type(input, 'abc');
      await userEvent.click(button('Delete the saved value of token'));
      expect(values()).toEqual(['']);
      expect(input.value).toBe('');
      post(fields(field('token', { type: 'secret' })));
      expect(input.placeholder).toBe('Not set');
      expect(deleteButton()).toBeNull();
      expect(document.activeElement).toBe(input);
      await userEvent.tab();
      expect(values()).toEqual(['']);
    });

    it.each(early)('is deleted by the trash icon after %s', async (_, leave) => {
      const input = openSecret({ status: 'ok' });
      await userEvent.type(input, 'abc');
      leave(input);
      await userEvent.click(button('Delete the saved value of token'));
      expect(values()).toEqual(['abc', '']);
      expect(input.value).toBe('');
      expect(document.activeElement).toBe(input);
      // The next text is a new one, also when it is the same.
      await userEvent.type(input, 'abc');
      await userEvent.tab();
      expect(values()).toEqual(['abc', '', 'abc']);
    });

    it.each(['{Enter}', ' '])('is deleted with the keyboard: Tab, then "%s"', async (key) => {
      const input = openSecret({ status: 'ok' });
      await userEvent.type(input, 'abc');
      await userEvent.tab();
      expect(document.activeElement).toBe(deleteButton());
      await userEvent.keyboard(key);
      expect(values()).toEqual(['abc', '']);
      expect(input.value).toBe('');
      expect(document.activeElement).toBe(input);
    });

    it.each(early)('is no empty text when nothing was typed and %s', async (_, leave) => {
      const input = openSecret({ status: 'ok' });
      await userEvent.click(input);
      leave(input);
      await userEvent.type(input, 'x{Backspace}');
      leave(input);
      await userEvent.tab();
      expect(values()).toEqual([]);
      expect(input.placeholder).toBe('Saved');
    });
  });

  it('keeps the text of a secret when only other keys are pressed', async () => {
    openClient(fields(field('token', { type: 'secret' })));
    const input = screen.getByLabelText<HTMLInputElement>('token');
    await userEvent.type(input, 'half');
    fireEvent.keyDown(input, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'PageDown' });
    fireEvent(document, new Event('visibilitychange'));
    expect(count('setValue')).toBe(0);
    expect(input.value).toBe('half');
  });

  it('shows where a dotenv value comes from, never an input', () => {
    openClient(
      { ...API, environments: { names: ['', 'staging'], selected: 'staging' } },
      fields(
        field('API_TOKEN', { type: 'dotenv', status: 'ok' }),
        field('OTHER', {
          type: 'dotenv',
          status: 'error',
          message: 'OTHER is not in .env.staging.',
        }),
      ),
    );
    expect(screen.getByLabelText('API_TOKEN').textContent).toBe('from .env.staging');
    expect(screen.getByLabelText('OTHER').textContent).toBe('OTHER is not in .env.staging.');
    expect(screen.getByLabelText('API_TOKEN').querySelector('input')).toBeNull();
  });

  it('runs scripts and approves them', async () => {
    openClient(
      fields(
        field('sum', { type: 'script', path: './sum.ts', fixed: true, status: 'needsApproval' }),
        field('doc', { type: 'file' }),
      ),
    );
    await userEvent.click(button('Run'));
    expect(last('runScript')).toEqual({ type: 'runScript', name: 'sum' });
    await userEvent.click(button('Choose...'));
    expect(last('choosePath')).toEqual({ type: 'choosePath', name: 'doc' });
    await userEvent.click(button('Always Run Scripts in This File'));
    expect(last('approveScripts')).toBeDefined();
  });
});

describe('response and history', () => {
  const lines = [line(1), line(2, { status: 404 }), line(3, { url: 'http://other.test/x' })];

  it('shows a new response with its status', () => {
    openClient({ type: 'history', lines }, entry(lines[0] ?? line(1)));
    expect(response().value).toBe(
      'HTTP/1.1 201 Created\r\nContent-Type: application/json\r\n\r\n{\n  "id": 3\n}'.replaceAll(
        '\r\n',
        '\n',
      ),
    );
    expect(response().dataset['language']).toBe('http-response');
    expect(screen.getByText('201 Created')).toBeTruthy();
    expect(screen.getByText('142 ms')).toBeTruthy();
  });

  it('has Pretty and Raw', async () => {
    openClient({ type: 'history', lines }, entry(lines[0] ?? line(1)));
    expect(button('Pretty').getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(button('Raw'));
    expect(response().value).toContain('\n\n{"id":3}');
    expect(button('Raw').getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(button('Pretty'));
    expect(response().value).toContain('"id": 3');
  });

  it('says that a text is cut, that a body is binary, and that there is none', () => {
    const body = { kind: 'text', pretty: 'a', raw: 'a', cut: true, size: 5_000_000 } as const;
    openClient({ type: 'history', lines }, entry(line(1), { body }));
    expect(
      screen.getByText('Only the first 1 MB is shown. Save the body to see all of it.'),
    ).toBeTruthy();
    const none = { pretty: '', raw: '', cut: false };
    post(
      entry(line(1), {
        head: 'HTTP/1.1 200 OK\r\nContent-Type: image/png',
        body: { kind: 'binary', size: 2048, ...none },
      }),
    );
    expect(screen.getByText('Binary data, image/png, 2.0 KB')).toBeTruthy();
    post(entry(line(1), { body: { kind: 'empty', size: 0, ...none } }));
    expect(screen.getByText('The response has no body.')).toBeTruthy();
  });

  it('shows an error as text', () => {
    const { body, ...rest } = entry(line(1, { error: { id: 'network', message: 'x' } }), {
      head: '',
      error: 'There is no answer.\n<b>ECONNREFUSED</b>',
    });
    expect(body).toBeDefined();
    openClient({ type: 'history', lines }, rest);
    expect(screen.getByText(/There is no answer\.\s+<b>ECONNREFUSED<\/b>/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open in Editor' })).toBeNull();
  });

  it('saves with three choices', async () => {
    openClient({ type: 'history', lines }, entry(lines[0] ?? line(1)));
    await userEvent.click(button('Save'));
    const items = within(screen.getByRole('menu', { name: 'Save' })).getAllByRole('menuitem');
    expect(items.map(({ textContent }) => textContent)).toEqual([
      'Headers and body.http',
      'Headers only.http-header',
      'Body only.json',
    ]);
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(last('save')).toEqual({ type: 'save', id: id(1), choice: 'headers' });
    await userEvent.click(button('Open in Editor'));
    expect(last('openResponse')).toEqual({ type: 'openResponse', id: id(1) });
  });

  it('opens, uses and deletes an entry', async () => {
    openClient({ type: 'history', lines });
    const rows = rowsOf('History');
    expect(
      rows.map(({ textContent }) => /^(\d+)POST(\S*?\D)(?=\d\d?:)/.exec(textContent)?.slice(1)),
    ).toEqual([
      ['201', '/carts/c_1/items'],
      ['404', '/carts/c_2/items'],
      ['201', 'http://other.test/x'],
    ]);
    await userEvent.click(rows[1] ?? document.body);
    expect(last('openEntry')).toEqual({ type: 'openEntry', id: id(2) });
    post(entry(line(2)));
    expect(rows[1]?.getAttribute('aria-selected')).toBe('true');
    // Both are there: the response, and the request that was sent.
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Sent Request' }).value).toBe(
      'POST https://api.shop.example/v2/sent',
    );
    await userEvent.click(button('Use This Request'));
    expect(last('useEntry')).toEqual({ type: 'useEntry', id: id(2) });
    post({ type: 'draft', text: 'POST https://api.shop.example/v2/sent' });
    expect(request().value).toBe('POST https://api.shop.example/v2/sent');

    await userEvent.click(button('Delete'));
    expect(last('deleteEntry')).toEqual({ type: 'deleteEntry', id: id(2) });
    post({ type: 'history', lines: [line(1), line(3)] });
    expect(screen.queryByRole('textbox', { name: 'Response' })).toBeNull();
    // The focus is not lost.
    expect(document.activeElement).toBe(rowsOf('History')[1]);
  });

  it('keeps the sent request open after two fast clicks', async () => {
    openClient({ type: 'history', lines });
    const [first, second] = rowsOf('History');
    await userEvent.click(first ?? document.body);
    await userEvent.click(second ?? document.body);
    post(entry(line(1)), entry(line(2)));
    expect(screen.getByRole('textbox', { name: 'Sent Request' })).toBeTruthy();
  });

  it('keeps the focus in the response when a new one comes', () => {
    openClient({ type: 'history', lines }, entry(line(1)));
    act(() => {
      response().focus();
    });
    post(entry(line(2)));
    expect(document.activeElement).toBe(response());
    // Without a response text, the area has it.
    const { body, ...failed } = entry(line(3), { head: '', error: 'No answer.' });
    expect(body).toBeDefined();
    post(failed);
    const area = screen.getByRole('region', { name: 'Response' });
    expect(document.activeElement).toBe(area);
    // It shows where the focus is, until the user goes away.
    expect(area.classList.contains('has-mark')).toBe(true);
    act(() => {
      request().focus();
    });
    expect(area.classList.contains('has-mark')).toBe(false);
    act(() => {
      area.focus();
    });
    expect(area.classList.contains('has-mark')).toBe(false);
  });

  it('does not take the focus from another place', () => {
    openClient({ type: 'history', lines }, entry(line(1)));
    act(() => {
      response().focus();
      request().focus();
    });
    post(entry(line(2)), { type: 'history', lines: [] });
    expect(document.activeElement).toBe(request());
  });

  it('moves the focus to the history after clearing it', async () => {
    openClient({ type: 'history', lines });
    await userEvent.click(button('Clear History'));
    // The question of VS Code takes the focus out of the page.
    act(() => {
      button('Clear History').blur();
    });
    post({ type: 'history', lines: [] });
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'History' }));
  });

  it('leaves the focus when the history gets empty after "Cancel"', async () => {
    openClient({ type: 'history', lines });
    await userEvent.click(button('Clear History'));
    // The answer to "Cancel".
    post({ type: 'history', lines });
    act(() => {
      button(/endpoints$/).focus();
    });
    post({ type: 'history', lines: [] });
    expect(document.activeElement).toBe(button(/endpoints$/));
  });

  it('leaves the focus in the request when the history gets empty later', async () => {
    openClient({ type: 'history', lines });
    await userEvent.click(button('Clear History'));
    act(() => {
      request().focus();
    });
    post({ type: 'history', lines: [] });
    expect(document.activeElement).toBe(request());
  });

  it('works with the keyboard in the list', async () => {
    openClient({ type: 'history', lines });
    const [first, second] = rowsOf('History');
    act(() => {
      first?.focus();
    });
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(document.activeElement).toBe(second);
    expect(last('openEntry')).toEqual({ type: 'openEntry', id: id(2) });
    await userEvent.keyboard('{Delete}');
    expect(last('deleteEntry')).toEqual({ type: 'deleteEntry', id: id(2) });
    // Only one stop for the Tab key.
    expect(rowsOf('History').filter(({ tabIndex }) => tabIndex === 0)).toHaveLength(1);
  });

  it('leaves the question of Clear History to the extension', async () => {
    openClient();
    expect(screen.getByText('No requests yet.')).toBeTruthy();
    expect((button('Clear History') as HTMLButtonElement).disabled).toBe(true);
    post({ type: 'history', lines });
    await userEvent.click(button('Clear History'));
    expect(last('clearHistory')).toBeDefined();
    // The answer can be "Cancel".
    expect(rowsOf('History')).toHaveLength(3);
  });

  it('says at an entry with an upload that the files are not in the history', () => {
    const note = 'The files are not in the history. Use This Request reads them again.';
    const sentText = (body: string) => ({ request: 'PUT /a\n\n' + body });
    openClient({ type: 'history', lines }, entry(line(1), sentText('$' + '{photo:upload}')));
    expect(screen.getByText(note)).toBeTruthy();
    for (const body of ['$' + '{photo:file}', '$$' + '{photo:upload}', 'upload']) {
      post(entry(line(2), sentText(body)));
      expect(screen.queryByText(note)).toBeNull();
    }
    // Without an entry in the history there is no button that the note names.
    post(entry(line(1, { id: '' }), sentText('$' + '{photo:upload}')));
    expect(screen.queryByText(note)).toBeNull();
  });

  it('has no actions for an entry that is not stored', () => {
    openClient({ type: 'history', lines: [] }, entry(line(1, { id: '' })));
    expect(response().value).toContain('"id": 3');
    for (const name of ['Save', 'Open in Editor', 'Use This Request', 'Delete']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});

describe('sizes', () => {
  it('moves the splitters with the arrow keys and keeps the sizes', async () => {
    openClient();
    const [panes, history] = screen.getAllByRole('separator');
    const value = (element: Element | undefined): number =>
      Number(element?.getAttribute('aria-valuenow'));
    const before = value(panes);
    act(() => {
      panes?.focus();
    });
    await userEvent.keyboard('{ArrowRight}');
    expect(value(panes)).toBeGreaterThan(before);
    const height = value(history);
    act(() => {
      history?.focus();
    });
    await userEvent.keyboard('{ArrowUp}');
    expect(value(history)).toBeGreaterThan(height);
    expect(states.at(-1)).toMatchObject({
      requestShare: value(panes),
      historyShare: value(history),
    });
  });
});

it('has no text twice', () => {
  expect(new Set(API_STRINGS).size).toBe(API_STRINGS.length);
});
