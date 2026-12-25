// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
  VscodeCheckbox: ({
    checked,
    label,
    onChange,
  }: {
    checked?: boolean;
    label?: string;
    onChange?: (event: { target: { checked: boolean } }) => void;
  }) => (
    <input
      type="checkbox"
      aria-label={label}
      checked={checked}
      onChange={(event) => onChange?.({ target: { checked: event.target.checked } })}
    />
  ),
}));

import type { ChangelogFromWebview, ChangelogToWebview } from '../../src/changelog/protocol';
import { App, formatDate } from '../../src/webview/changelog/App';

beforeEach(() => {
  document.documentElement.lang = 'en';
});

afterEach(() => {
  cleanup();
});

function fakeApi() {
  const sent: ChangelogFromWebview[] = [];
  return {
    sent,
    postMessage: (message: ChangelogFromWebview) => {
      sent.push(message);
    },
    getState: () => undefined,
    setState: () => undefined,
  };
}

function send(message: ChangelogToWebview): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
}

const UPDATE: ChangelogToWebview = {
  type: 'changelog',
  mode: 'update',
  since: '0.4.2',
  current: '0.5.0',
  showOnUpdate: true,
  sections: [
    {
      version: '0.5.0',
      date: '2026-12-20',
      body: '### Added\n\n- **New** view, see [the wiki](https://example.com/wiki).\n- Run `npm test`.',
    },
  ],
};

describe('Changelog App', () => {
  it('asks for data and renders the Markdown of the new versions', () => {
    const api = fakeApi();
    render(<App api={api} />);
    expect(api.sent).toEqual([{ type: 'ready' }]);
    send(UPDATE);
    expect(screen.getByText('Updated from 0.4.2 to 0.5.0')).toBeTruthy();
    expect(screen.getByText('Version 0.5.0')).toBeTruthy();
    expect(screen.getByText('December 20, 2026')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Added' })).toBeTruthy();
    expect(screen.getByText('New').tagName).toBe('STRONG');
    expect(screen.getByText('npm test').tagName).toBe('CODE');
  });

  it('opens links through the extension', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    send(UPDATE);
    await userEvent.click(screen.getByText('the wiki'));
    expect(api.sent).toContainEqual({ type: 'openLink', url: 'https://example.com/wiki' });
  });

  it('does not render raw HTML from the Markdown', () => {
    const api = fakeApi();
    const { container } = render(<App api={api} />);
    send({
      ...UPDATE,
      sections: [{ version: '0.5.0', date: '2026-12-20', body: '<img src=x onerror="alert(1)">' }],
    });
    expect(container.querySelector('img')).toBeNull();
  });

  it('switches to all versions and changes the setting', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    send(UPDATE);
    await userEvent.click(screen.getByText('Show All Versions'));
    await userEvent.click(screen.getByLabelText('Show after updates'));
    expect(api.sent).toContainEqual({ type: 'showAll' });
    expect(api.sent).toContainEqual({ type: 'setShowOnUpdate', value: false });
  });

  it('shows all versions without the button', () => {
    const api = fakeApi();
    render(<App api={api} />);
    send({ type: 'changelog', mode: 'all', current: '0.5.0', showOnUpdate: true, sections: [] });
    expect(screen.getByText('All versions')).toBeTruthy();
    expect(screen.getByText('No changes to show.')).toBeTruthy();
    expect(screen.queryByText('Show All Versions')).toBeNull();
  });

  it('formats the date in the language of VS Code', () => {
    document.documentElement.lang = 'de';
    expect(formatDate('2026-12-20')).toBe('20. Dezember 2026');
    expect(formatDate('nope')).toBe('nope');
  });
});
