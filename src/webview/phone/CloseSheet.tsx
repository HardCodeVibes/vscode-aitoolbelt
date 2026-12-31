// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useRef, useState } from 'react';

import type { CloseKind } from '../../remote/types';
import type { RemoteString } from '../../remote/protocol';
import type { RemoteClient } from './client';
import { Sheet } from './Sheet';
import { t } from './strings';
import type { CloseQuestion, TerminalQuestion } from './usePlace';

interface Warning {
  title: RemoteString;
  /** {0} is the window. */
  text: RemoteString;
  /** Without it, the tab cannot be closed from here. */
  action?: RemoteString;
  /** Something can be lost. */
  isDanger?: boolean;
}

const WARNINGS: Record<CloseKind, Warning> = {
  saved: {
    title: 'Close {0}?',
    text: 'The tab closes in the window {0} on your computer. The file stays.',
    action: 'Close Tab',
  },
  unsaved: {
    title: '{0} has unsaved changes',
    text: 'Save the file, then close the tab in the window {0}.',
    action: 'Save and Close',
  },
  untitled: {
    title: '{0} has no file yet',
    text: 'Closing it now would lose the text. Save it on your computer first.',
  },
  terminal: {
    title: 'Close the terminal {0}?',
    text: 'This stops the program that runs in it. An agent in it cannot go on.',
    action: 'Stop and Close',
    isDanger: true,
  },
  other: {
    title: 'Close {0}?',
    text: 'The tab closes in the window {0} on your computer. What it shows can be lost.',
    action: 'Close Tab',
    isDanger: true,
  },
};

export function CloseSheet(props: {
  client: RemoteClient;
  question: CloseQuestion | TerminalQuestion;
  onClose: () => void;
  /** With the error, if it was not closed. The user can close the sheet before the answer. */
  onDone: (isShown: boolean, error?: unknown) => void;
}) {
  const { client, question, onClose, onDone } = props;
  const { windowId, label, windowName } = question;
  const kind = 'tabId' in question ? question.kind : 'terminal';
  const { title, text, action, isDanger = false } = WARNINGS[kind];
  const [isBusy, setIsBusy] = useState(false);

  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);

  const close = (): void => {
    setIsBusy(true);
    const closing =
      'tabId' in question
        ? client.close(windowId, question.tabId, question.kind)
        : client.closeTerminal(windowId, question.terminalId);
    closing.then(
      () => {
        onDone(isShown.current);
      },
      (error: unknown) => {
        onDone(isShown.current, error);
      },
    );
  };
  return (
    <Sheet title={t(title, label)} onClose={onClose}>
      <p>{t(text, windowName)}</p>
      {action !== undefined && (
        <button
          className={`button ${isDanger ? 'is-danger' : 'is-main'}`}
          disabled={isBusy}
          onClick={close}
        >
          {t(action)}
        </button>
      )}
      <button className="button" onClick={onClose}>
        {t('Keep Open')}
      </button>
    </Sheet>
  );
}
