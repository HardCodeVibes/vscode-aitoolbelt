// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionView } from '../../src/sessions/model';
import { SessionRow, type SessionRowProps } from '../../src/webview/sessions/SessionRow';

// The component uses the language of VS Code (`<html lang>`). Set it, so the tests do not
// depend on the language of the machine.
beforeEach(() => {
  document.documentElement.lang = 'en';
});

afterEach(() => {
  cleanup();
});

const NOW = Date.parse('2026-12-19T12:00:00Z');

function view(extra: Partial<SessionView> = {}): SessionView {
  return {
    agent: 'claude',
    id: 'abc',
    title: 'Agent title',
    cwd: '/workspace/app',
    cwdExists: true,
    createdAt: NOW - 7_200_000,
    updatedAt: NOW - 7_200_000,
    resumeArg: 'abc',
    key: 'claude:abc',
    displayTitle: 'Agent title',
    hasCustomTitle: false,
    favorite: false,
    ...extra,
  };
}

function setup(extra: Partial<SessionRowProps> = {}) {
  const props: SessionRowProps = {
    session: view(),
    now: NOW,
    editing: false,
    onEdit: vi.fn(),
    onFavorite: vi.fn(),
    onRename: vi.fn(),
    onResetTitle: vi.fn(),
    onResume: vi.fn(),
    onCopyId: vi.fn(),
    ...extra,
  };
  render(
    <ul>
      <SessionRow {...props} />
    </ul>,
  );
  return props;
}

describe('SessionRow', () => {
  it('shows title, agent, folder and time', () => {
    setup();
    expect(screen.getByText('Agent title')).toBeTruthy();
    expect(screen.getByText('Claude Code')).toBeTruthy();
    expect(screen.getByText('/workspace/app')).toBeTruthy();
    expect(screen.getByText('2 hours ago')).toBeTruthy();
    expect(screen.queryByLabelText('Reset title')).toBeNull();
  });

  it('shows the time in the language of VS Code', () => {
    document.documentElement.lang = 'de';
    setup();
    expect(screen.getByText('vor 2 Stunden')).toBeTruthy();
  });

  it('toggles the favorite', async () => {
    const props = setup();
    await userEvent.click(screen.getByLabelText('Add to favorites'));
    expect(props.onFavorite).toHaveBeenCalledWith(true);
  });

  it('shows a filled star for favorites', () => {
    setup({ session: view({ favorite: true }) });
    expect(screen.getByLabelText('Remove from favorites').getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('resumes with the button, Enter and double click', async () => {
    const props = setup();
    await userEvent.click(screen.getByText('Resume'));
    const row = screen.getByRole('listitem');
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.doubleClick(row);
    expect(props.onResume).toHaveBeenCalledTimes(3);
  });

  it('starts editing with the edit button and F2', async () => {
    const props = setup();
    await userEvent.click(screen.getByLabelText('Rename (F2)'));
    fireEvent.keyDown(screen.getByRole('listitem'), { key: 'F2' });
    expect(props.onEdit).toHaveBeenNthCalledWith(1, true);
    expect(props.onEdit).toHaveBeenNthCalledWith(2, true);
  });

  it('saves a new title with Enter', async () => {
    const props = setup({ editing: true });
    const input = screen.getByLabelText('Session title');
    await userEvent.clear(input);
    await userEvent.type(input, 'New title{Enter}');
    expect(props.onRename).toHaveBeenCalledWith('New title');
    expect(props.onRename).toHaveBeenCalledTimes(1);
    expect(props.onEdit).toHaveBeenCalledWith(false);
    expect(props.onResume).not.toHaveBeenCalled();
  });

  it('cancels with Escape and does not save an empty title', async () => {
    const props = setup({ editing: true });
    const input = screen.getByLabelText('Session title');
    await userEvent.type(input, ' more{Escape}');
    expect(props.onRename).not.toHaveBeenCalled();
    cleanup();

    const second = setup({ editing: true });
    const input2 = screen.getByLabelText('Session title');
    await userEvent.clear(input2);
    await userEvent.type(input2, '{Enter}');
    expect(second.onRename).not.toHaveBeenCalled();
  });

  it('offers to reset a custom title', async () => {
    const props = setup({ session: view({ hasCustomTitle: true, displayTitle: 'Mine' }) });
    expect(screen.getByText('renamed')).toBeTruthy();
    await userEvent.click(screen.getByLabelText('Reset title'));
    expect(props.onResetTitle).toHaveBeenCalled();
  });
});
