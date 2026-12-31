// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { TerminalView, WindowView } from '../../remote/types';
import { Icon } from './Icon';
import { t } from './strings';
import { isSameTerminal, type OpenTerminal } from './usePlace';
import { WindowSection } from './Windows';

/** The window can give its output. */
export const canShow = ({ show }: TerminalView): boolean =>
  show === 'screen' || show === 'commands';

/** Attribute of the button that gets the focus back. */
export const terminalSelector = ({
  windowId,
  terminalId,
}: Pick<OpenTerminal, 'windowId' | 'terminalId'>): string =>
  `[data-terminal="${CSS.escape(`${windowId}/${terminalId}`)}"]`;

/** All terminals, one card for each window that has some. */
export function Terminals(props: {
  windows: WindowView[];
  openTerminal: OpenTerminal | undefined;
  onOpen: (window: WindowView, terminal: TerminalView) => void;
  onClose: (window: WindowView, terminal: TerminalView) => void;
}) {
  const { windows, openTerminal, onOpen, onClose } = props;
  const shown = windows.filter(({ terminals }) => terminals.length > 0);
  if (shown.length === 0) {
    return <p className="empty">{t('No terminals are open.')}</p>;
  }
  return shown.map((window) => {
    const { id: windowId, terminals } = window;
    const { length } = terminals;
    return (
      <WindowSection
        key={windowId}
        window={window}
        detail={length === 1 ? t('1 terminal') : t('{0} terminals', length)}
      >
        <ul className="group">
          {terminals.map((terminal) => (
            <TerminalRow
              key={terminal.id}
              terminal={terminal}
              rowKey={`${windowId}/${terminal.id}`}
              isOpen={isSameTerminal(openTerminal, { windowId, terminalId: terminal.id })}
              onOpen={() => {
                onOpen(window, terminal);
              }}
              onClose={() => {
                onClose(window, terminal);
              }}
            />
          ))}
        </ul>
      </WindowSection>
    );
  });
}

function detailOf(terminal: TerminalView): string | undefined {
  const { agent, command, show } = terminal;
  if (!canShow(terminal)) {
    return t('Cannot be shown');
  }
  return agent ?? command ?? (show === 'commands' ? t('Waiting for the next command') : undefined);
}

function TerminalRow(props: {
  terminal: TerminalView;
  rowKey: string;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { terminal, rowKey, isOpen, onOpen, onClose } = props;
  const { name, agent, isRunning } = terminal;
  const detail = detailOf(terminal);
  return (
    <li className={isOpen ? 'row is-open' : 'row'}>
      <button className="row-main" data-terminal={rowKey} onClick={onOpen}>
        <Icon name={agent === undefined ? 'terminal' : 'sparkle'} />
        <span className="row-text">
          <span className="cut is-active">{name}</span>
          {detail !== undefined && <span className="dim cut">{detail}</span>}
        </span>
      </button>
      {isRunning && canShow(terminal) && <Live isRunning />}
      <button className="icon-button" aria-label={t('Close {0}', name)} onClick={onClose}>
        <Icon name="close" />
      </button>
    </li>
  );
}

/** A program runs and its output can be shown. It does not say that an agent works. */
export function Live({ isRunning }: { isRunning: boolean }) {
  return (
    <span className={isRunning ? 'live' : 'live is-idle'}>{isRunning ? t('Live') : t('Idle')}</span>
  );
}
