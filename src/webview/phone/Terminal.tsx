// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useId, useRef, useState } from 'react';

import type { TerminalView, WindowView } from '../../remote/types';
import { RemoteRequestError, type RemoteClient } from './client';
import { Icon } from './Icon';
import { PagePartError } from './pagePart';
import { Pending, Problem } from './Problem';
import { terminalProblem } from './problems';
import type { ReaderSettings } from './readerSettings';
import { t } from './strings';
import { TerminalInput } from './TerminalInput';
import type { TerminalInputState } from './terminalInputs';
import { canShow, Live } from './Terminals';
import { isEmptyScreen, type ShownScreen } from './terminalScreen';
import { useLast } from './useLast';
import type { OpenTerminal } from './usePlace';
import type { Listen } from './useRemote';
import { useTerminalScreen } from './useTerminalScreen';
import { windowNameOf } from './Windows';

/** One terminal, live. It needs a `key`, so another terminal starts from the beginning. */
export function Terminal(props: {
  client: RemoteClient;
  terminal: OpenTerminal;
  windows: WindowView[];
  isConnected: boolean;
  settings: ReaderSettings;
  onSettings: (next: ReaderSettings) => void;
  listen: Listen;
  onBack: () => void;
  onSignedOut: () => void;
  input: TerminalInputState;
  isInputAllowed: boolean;
  /** The question before a text with "!" is open. `onBack` closes it. */
  isAsking: boolean;
  onAsk: () => void;
}) {
  const { client, terminal, windows, isConnected, settings, onSettings } = props;
  const { listen, onBack, onSignedOut } = props;
  const window = windows.find(({ id }) => id === terminal.windowId);
  const view = window?.terminals.find(({ id }) => id === terminal.terminalId);
  /** Stays when the terminal is closed. */
  const known = useLast(view);
  const windowName = useLast(window && windowNameOf(window));
  const canAsk = !known || canShow(known);
  const { value, error, retry } = useTerminalScreen({
    ...{ client, terminal, canAsk, listen, onSignedOut },
    isListed: view !== undefined,
  });

  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, []);

  const kind = error instanceof RemoteRequestError ? error.error : undefined;
  const missing = !canAsk || kind === 'not-shown' ? missingText(known) : undefined;
  /** From the time without a connection. The next request shows if it is still true. */
  const [oldError, setOldError] = useState<unknown>();
  if (kind === 'offline' && !isConnected && error !== oldError) {
    setOldError(error);
  }
  // "Connecting again" shows already, and the lines are still there.
  const isWaiting =
    kind === 'offline' && error === oldError && (isConnected || value !== undefined);
  const tryAgain = (): void => {
    if (isConnected && error instanceof PagePartError) {
      // Browsers can keep the failed file, and an old page asks for old names.
      location.reload();
    } else {
      retry();
    }
  };
  const problemBox = error !== undefined && missing === undefined && !isWaiting && (
    <Problem
      text={kind === 'no-answer' ? t('The output cannot be read now.') : terminalProblem(error)}
      isBar={value !== undefined}
      {...(kind !== 'gone'
        ? { action: { name: t('Try Again'), run: tryAgain } }
        : value === undefined && { action: { name: t('Back'), run: onBack } })}
    />
  );
  const name = view?.name ?? known?.name ?? terminal.label;
  const { isWholeWidth } = settings;
  return (
    <section className="reader is-terminal" aria-labelledby={titleId}>
      <header className="top">
        <button className="icon-button" aria-label={t('Back')} onClick={onBack}>
          <Icon name="chevron-left" />
        </button>
        <div className="reader-name">
          <h2 className="cut" id={titleId} tabIndex={-1} ref={title}>
            {name}
          </h2>
          {windowName !== undefined && <div className="dim cut">{windowName}</div>}
        </div>
        {view && missing === undefined && <Live isRunning={view.isRunning} />}
        {value && (
          <button
            className="icon-button"
            aria-label={isWholeWidth ? t('Large Text') : t('Whole Width')}
            onClick={() => {
              onSettings({ ...settings, isWholeWidth: !isWholeWidth });
            }}
          >
            <Icon name={isWholeWidth ? 'zoom-in' : 'screen-full'} />
          </button>
        )}
      </header>
      {value && <Notes screen={value.screen} view={known} missing={missing} />}
      {value && known?.show === 'commands' && isEmptyScreen(value.screen) ? (
        <div className="term-area term-empty">
          {t('The output of the next command shows up here.')}
        </div>
      ) : value ? (
        <value.TerminalOutput screen={value.screen} isWholeWidth={isWholeWidth} name={name} />
      ) : (
        <div className="reader-text">
          {problemBox || <Pending>{missing ?? t('Loading')}</Pending>}
        </div>
      )}
      {value && problemBox}
      <TerminalInput
        input={props.input}
        // Nobody types into a terminal that they cannot see.
        view={value && missing === undefined && kind !== 'gone' ? view : undefined}
        above={JSON.stringify([
          problemBox !== false && String(kind),
          ...[missing, known?.show, value?.screen.isCut, value?.screen.canBeWrong],
        ])}
        isAllowed={props.isInputAllowed}
        isAsking={props.isAsking}
        onAsk={props.onAsk}
        onAnswered={onBack}
      />
    </section>
  );
}

function missingText(view: TerminalView | undefined): string {
  return view?.show === 'old'
    ? t('Open this session again to see it here.')
    : t(
        'This terminal cannot be shown. VS Code gives the output only of terminals that AI ToolBelt opened, and of shells with shell integration.',
      );
}

/** What the output does not have, or why it can look wrong. */
function Notes(props: {
  screen: ShownScreen;
  view: TerminalView | undefined;
  missing: string | undefined;
}) {
  const { screen, view, missing } = props;
  const notes = [
    missing,
    view?.show === 'commands' && t('Output from before the remote control started is not shown.'),
    screen.isCut && t('The start of this session is not shown.'),
    screen.canBeWrong &&
      t('This can look wrong here. Open the agent with AI ToolBelt to see it as on the computer.'),
  ].filter((note) => typeof note === 'string');
  return notes.map((note) => (
    <p key={note} className="cut-note dim">
      {note}
    </p>
  ));
}
