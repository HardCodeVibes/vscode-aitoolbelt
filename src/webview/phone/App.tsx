// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import type { TabView, TerminalView, WindowView } from '../../remote/types';
import { Agents, isWaiting } from './Agents';
import { SignedOutError, type RemoteClient } from './client';
import { CloseSheet } from './CloseSheet';
import { DiagramSheet } from './Diagram';
import { Files, filesOf, filesProblem, nameOf, type FileToOpen } from './Files';
import { Icon } from './Icon';
import { LanguageSheet } from './LanguageSheet';
import { problemText, terminalProblem } from './problems';
import { Reader } from './Reader';
import { setLanguage, useReaderSettings } from './readerSettings';
import { Sheet } from './Sheet';
import { SignIn } from './SignIn';
import { signIn } from './signInFlow';
import { t } from './strings';
import { Terminal } from './Terminal';
import { TerminalInputs } from './terminalInputs';
import { Terminals, terminalSelector } from './Terminals';
import { useNewCode } from './useNewCode';
import {
  isSameTab,
  isSameTerminal,
  usePlace,
  type CloseQuestion,
  type OpenFolder,
  type OpenTab,
  type OpenTerminal,
  type Place,
  type TerminalQuestion,
} from './usePlace';
import { useRemote } from './useRemote';
import { filesSelector, rowSelector, windowNameOf, Windows } from './Windows';

const TOAST_MS = 5000;

/** `code` is the one-time code of the QR code. */
export function App({ client, code: firstCode }: { client: RemoteClient; code?: string }) {
  const [code, setCode] = useState(
    firstCode === undefined ? undefined : { text: firstCode, number: 0 },
  );
  const takeNewCode = useCallback((text: string) => {
    setCode((old) => ({ text, number: (old?.number ?? 0) + 1 }));
  }, []);
  const onDone = useCallback(() => {
    setCode(undefined);
  }, []);

  return code === undefined ? (
    <Remote client={client} onCode={takeNewCode} />
  ) : (
    // With the number, the same code can be tried again after a lost connection.
    <CodeSignIn
      key={code.number}
      client={client}
      code={code.text}
      onCode={takeNewCode}
      onDone={onDone}
    />
  );
}

function CodeSignIn(props: {
  client: RemoteClient;
  code: string;
  onCode: (code: string) => void;
  onDone: () => void;
}) {
  const { client, code, onCode, onDone } = props;
  const [problem, setProblem] = useState<string>();
  /** React runs effects two times during development, but the code works only once. */
  const isSent = useRef(false);
  useNewCode(onCode);

  useEffect(() => {
    if (isSent.current) {
      return;
    }
    isSent.current = true;
    void signIn(client, { code }).then((result) => {
      if (result) {
        setProblem(result.problem);
      } else {
        onDone();
      }
    });
  }, [client, code, onDone]);

  return problem === undefined ? (
    <Waiting text={t('Loading')} />
  ) : (
    <SignIn client={client} problem={problem} onDone={onDone} />
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <main className="waiting-page" role="status">
      <span className="codicon codicon-sync is-turning" aria-hidden="true" />
      {text}
    </main>
  );
}

function Remote(props: { client: RemoteClient; onCode: (code: string) => void }) {
  const { client, onCode } = props;
  const { phase, state, reload, listen } = useRemote(client);
  const { place, push, replace, back } = usePlace();
  const [toast, setToast] = useToast();
  const [settings, setSettings] = useReaderSettings();
  /** Gets the focus back after the sheet. */
  const opener = useRef<Element>(null);
  const { area, files, tab, terminal, sheet } = place;
  /** What covers the list on a phone. */
  const top: Pick<Place, 'tab' | 'terminal'> | undefined = tab ? { tab } : terminal && { terminal };
  const shownFiles = area === 'windows' ? files : undefined;
  /** For answers that come later: the user can be somewhere else then. */
  const latest = useRef({ place, state });
  useEffect(() => {
    latest.current = { place, state };
  }, [place, state]);

  const [inputs] = useState(
    () => new TerminalInputs(client, { changed: reload, failed: setToast }),
  );
  const windows = state?.windows;
  useEffect(() => {
    if (windows) {
      inputs.forgetClosed(windows);
    }
  }, [inputs, windows]);

  const isSignedIn = state !== undefined;
  const onNewCode = useCallback(
    (code: string) => {
      if (isSignedIn) {
        back(); // To the entry before this address.
      } else {
        onCode(code);
      }
    },
    [isSignedIn, back, onCode],
  );
  useNewCode(onNewCode);

  const closeSheet = useCallback(() => {
    back();
  }, [back]);
  const hasSheet = sheet !== undefined;
  useEffect(() => {
    if (!hasSheet && opener.current instanceof HTMLElement) {
      opener.current.focus();
      opener.current = null;
    }
  }, [hasSheet]);
  const tookFileFrom = useFocus(place, state !== undefined);

  if (phase === 'signed-out') {
    return <SignIn client={client} onDone={reload} />;
  }
  if (!state) {
    return <Waiting text={phase === 'loading' ? t('Loading') : t('Connecting again')} />;
  }

  const openSheet = (next: NonNullable<Place['sheet']>): void => {
    opener.current = document.activeElement;
    push({ ...place, sheet: next });
  };
  const askClose = (window: WindowView, { id, label, close }: TabView): void => {
    openSheet({
      windowId: window.id,
      tabId: id,
      label,
      kind: close,
      windowName: windowNameOf(window),
    });
  };
  const openTab = (window: WindowView, { id, label }: TabView): void => {
    showTab({ windowId: window.id, tabId: id, label });
  };
  const showTab = (next: OpenTab): void => {
    showOnTop({ tab: next });
  };
  const showOnTop = (next: Pick<Place, 'tab' | 'terminal'>): void => {
    const { area, files, tab, terminal } = latest.current.place;
    const to: Place = { area, ...(files && { files }), ...next };
    // On a wide screen, one can be open already. Going back must not show all of them again.
    if (tab ?? terminal) {
      replace(to);
    } else {
      push(to);
    }
  };
  const openTerminal = (window: WindowView, { id, name }: TerminalView): void => {
    showOnTop({ terminal: { windowId: window.id, terminalId: id, label: name } });
  };
  const askCloseTerminal = (window: WindowView, { id, name }: TerminalView): void => {
    openSheet({
      windowId: window.id,
      terminalId: id,
      label: name,
      windowName: windowNameOf(window),
    });
  };
  /** Opens a file on the computer. `show` gets its tab, and decides if the user still waits for it. */
  const openOnComputer = async (
    { windowId, windowName, label }: { windowId: string; windowName: string; label: string },
    open: () => Promise<{ tabId: string }>,
    show: (opened: OpenTab, now: Place) => void,
  ): Promise<void> => {
    // VS Code can report the new tab before the answer comes.
    const before = latest.current.state;
    let tabId: string;
    try {
      ({ tabId } = await open());
    } catch (error) {
      if (error instanceof SignedOutError) {
        reload();
      } else {
        setToast(filesProblem(error));
      }
      return;
    }
    const wasOpen = before?.windows.some(
      ({ id, groups }) => id === windowId && groups.flat().some((other) => other.id === tabId),
    );
    if (!wasOpen) {
      setToast(t('{0} is open in the window {1}.', label, windowName));
      reload();
    }
    show({ windowId, tabId, label }, latest.current.place);
  };
  const openFile = (from: OpenFolder, file: FileToOpen, row: HTMLElement): Promise<void> => {
    const { windowId, windowName } = from;
    return openOnComputer(
      { windowId, windowName, label: nameOf(file.path) },
      () => client.open(windowId, file.folder, file.path),
      (opened, now) => {
        if (now.area === 'windows' && now.files === from && !now.sheet) {
          tookFileFrom(row);
          showTab(opened);
        }
      },
    );
  };
  /** The linked file takes the place of the shown one: only one tab is in the history. */
  const openLink = (from: OpenTab, src: string, label: string): Promise<void> => {
    const { windowId, tabId } = from;
    const window = state.windows.find(({ id }) => id === windowId);
    return openOnComputer(
      { windowId, windowName: window ? windowNameOf(window) : '', label },
      () => client.openLink(windowId, tabId, src),
      (opened, now) => {
        if (isSameTab(now.tab, from) && !now.sheet) {
          showTab(opened);
        }
      },
    );
  };
  const onClosed = (
    closed: CloseQuestion | TerminalQuestion,
    isShown: boolean,
    error?: unknown,
  ): void => {
    const isTab = 'tabId' in closed;
    if (isShown) {
      // The text of a closed tab goes away together with the sheet, and so does a terminal.
      const isOnTop = isTab ? isSameTab(tab, closed) : isSameTerminal(terminal, closed);
      back(error === undefined && isOnTop ? 2 : 1);
    }
    if (!(error instanceof SignedOutError)) {
      const problem = isTab ? problemText : terminalProblem;
      setToast(error === undefined ? t('{0} is closed.', closed.label) : problem(error));
    }
    reload();
  };
  const signOut = async (): Promise<void> => {
    back();
    try {
      await client.signOut();
      inputs.clear();
    } catch (error) {
      if (error instanceof SignedOutError) {
        inputs.clear(); // The session had already ended.
      } else {
        setToast(problemText(error));
      }
    }
    reload();
  };
  // The order of the entries is always: windows, files, terminals or agents, tab or terminal, sheet. So
  // "back" closes what is on top, and an open tab goes on top of the new entry.
  const goInto = (next: Place): void => {
    if (top) {
      replace(next);
      push({ ...next, ...top });
    } else {
      push(next);
    }
  };
  const goUp = (steps: number, to: Place): void => {
    if (top) {
      back(steps + 1, { ...to, ...top });
    } else {
      back(steps);
    }
  };
  /** -1 leaves the files. */
  const goUpTo = ({ crumbs, ...rest }: OpenFolder, index: number): void => {
    goUp(crumbs.length - 1 - index, {
      area,
      ...(index >= 0 && { files: { ...rest, crumbs: crumbs.slice(0, index + 1) } }),
    });
  };
  const goTo = (next: Place['area']): void => {
    if (next !== area) {
      const to: Place = { area: next, ...(files && { files }) };
      if (area === 'windows') {
        goInto(to);
      } else if (next === 'windows') {
        goUp(1, to);
      } else if (top) {
        back(2, to, { ...to, ...top });
      } else {
        replace(to);
      }
    } else if (shownFiles) {
      goUpTo(shownFiles, -1);
    }
  };

  const waiting = state.cards.filter(isWaiting).length;
  return (
    <>
      <div className={top ? 'page has-tab' : 'page'} inert={hasSheet}>
        <div className="list">
          <header className="top">
            {shownFiles && (
              <button
                className="icon-button"
                aria-label={t('Back')}
                onClick={() => {
                  goUpTo(shownFiles, shownFiles.crumbs.length - 2);
                }}
              >
                <Icon name="chevron-left" />
              </button>
            )}
            <h1 tabIndex={-1}>
              {area === 'agents'
                ? t('Agents')
                : area === 'terminals'
                  ? t('Terminals')
                  : shownFiles
                    ? t('Files')
                    : t('Windows')}
            </h1>
            {!shownFiles && (
              <button
                className="icon-button"
                aria-label={t('Menu')}
                onClick={() => {
                  openSheet('menu');
                }}
              >
                <Icon name="ellipsis" />
              </button>
            )}
          </header>
          <main className="scroll" key={listKey(place)}>
            {area === 'agents' ? (
              <Agents cards={state.cards} />
            ) : area === 'terminals' ? (
              <Terminals
                windows={state.windows}
                openTerminal={terminal}
                onOpen={openTerminal}
                onClose={askCloseTerminal}
              />
            ) : shownFiles ? (
              <Files
                client={client}
                files={shownFiles}
                windows={state.windows}
                listen={listen}
                onEnter={(crumb) => {
                  goInto({
                    area,
                    files: { ...shownFiles, crumbs: [...shownFiles.crumbs, crumb] },
                  });
                }}
                onUp={(index) => {
                  goUpTo(shownFiles, index);
                }}
                onOpen={(file, row) => void openFile(shownFiles, file, row)}
                onSignedOut={reload}
              />
            ) : (
              <Windows
                windows={state.windows}
                openTab={tab}
                onOpen={openTab}
                onClose={askClose}
                onFiles={(window) => {
                  goInto({ area, files: filesOf(window) });
                }}
              />
            )}
          </main>
          <nav className="nav">
            <NavButton
              isOn={area === 'windows'}
              icon="window"
              onClick={() => {
                goTo('windows');
              }}
            >
              {t('Windows')}
            </NavButton>
            <NavButton
              isOn={area === 'terminals'}
              icon="terminal"
              onClick={() => {
                goTo('terminals');
              }}
            >
              {t('Terminals')}
            </NavButton>
            <NavButton
              isOn={area === 'agents'}
              icon="checklist"
              onClick={() => {
                goTo('agents');
              }}
            >
              {t('Agents')}
              {waiting > 0 && (
                <span className="badge">
                  {' '}
                  {waiting} <span className="for-readers">{t('waiting')}</span>
                </span>
              )}
            </NavButton>
          </nav>
        </div>
        {tab ? (
          <Reader
            key={`${tab.windowId}/${tab.tabId}`}
            client={client}
            tab={tab}
            windows={state.windows}
            isConnected={phase === 'ready'}
            settings={settings}
            onSettings={setSettings}
            listen={listen}
            onLanguage={openSheet}
            onLink={(src, name) => void openLink(tab, src, name)}
            onDiagram={(diagram) => {
              openSheet({ diagram });
            }}
            onBack={closeSheet}
            onClose={askClose}
            onSignedOut={reload}
          />
        ) : terminal ? (
          <Terminal
            key={`${terminal.windowId}/${terminal.terminalId}`}
            client={client}
            terminal={terminal}
            windows={state.windows}
            isConnected={phase === 'ready'}
            settings={settings}
            onSettings={setSettings}
            listen={listen}
            onBack={closeSheet}
            onSignedOut={reload}
            input={inputs.of(terminal)}
            isInputAllowed={state.isInputAllowed}
            isAsking={sheet === 'shell-text'}
            onAsk={() => {
              openSheet('shell-text');
            }}
          />
        ) : (
          <div className="no-tab dim">
            {area === 'terminals'
              ? t('Select a terminal to see its output.')
              : t('Select a tab to read its text.')}
          </div>
        )}
      </div>
      {sheet === 'menu' && (
        <Sheet title={t('Remote Control')} onClose={closeSheet}>
          <p>{t('You are signed in on this device.')}</p>
          <button className="button is-danger" onClick={() => void signOut()}>
            {t('Sign Out')}
          </button>
        </Sheet>
      )}
      {typeof sheet === 'object' && 'diagram' in sheet && (
        <DiagramSheet text={sheet.diagram} onClose={closeSheet} />
      )}
      {typeof sheet === 'object' && 'automatic' in sheet && (
        <LanguageSheet
          question={sheet}
          onPick={(name) => {
            const picked = name === sheet.automatic ? undefined : name;
            setSettings(setLanguage(settings, sheet.file, picked));
            back();
          }}
          onClose={closeSheet}
        />
      )}
      {typeof sheet === 'object' && 'windowName' in sheet && (
        <CloseSheet
          client={client}
          question={sheet}
          onClose={closeSheet}
          onDone={(isShown, error) => {
            onClosed(sheet, isShown, error);
          }}
        />
      )}
      <div className={hasSheet ? 'messages is-top' : 'messages'} role="status">
        {phase === 'connecting' && <div className="toast">{t('Connecting again')}</div>}
        {toast !== '' && <div className="toast">{toast}</div>}
      </div>
    </>
  );
}

/** Another list starts at its top. */
const listKey = ({ area, files }: Place): string =>
  area === 'windows' && files ? JSON.stringify([files.windowId, files.crumbs.at(-1)]) : area;

/**
 * The part that had the focus can go away with a screen. Then the focus goes to the row or the button that
 * opened the screen, else to the title of the list. Returns how to tell the row of a file.
 */
function useFocus(place: Place, isReady: boolean): (row: HTMLElement) => void {
  const { tab, terminal, sheet } = place;
  const files = place.area === 'windows' ? place.files : undefined;
  const list = listKey(place);
  const before = useRef<{
    list: string;
    tab?: OpenTab | undefined;
    terminal?: OpenTerminal | undefined;
    files?: OpenFolder | undefined;
  }>(undefined);
  const fileRow = useRef<HTMLElement>(undefined);

  useEffect(() => {
    if (!isReady || sheet !== undefined) {
      return;
    }
    const old = before.current;
    before.current = { list, tab, terminal, files };
    const find = (selector: string) => document.querySelector<HTMLElement>(selector);
    const isLost = (): boolean =>
      document.activeElement === null || document.activeElement === document.body;
    const isClosed = !tab && !terminal;
    if (old?.terminal && isClosed) {
      (find(terminalSelector(old.terminal)) ?? find('h1'))?.focus();
    } else if (old?.tab && isClosed) {
      const row = fileRow.current?.isConnected ? fileRow.current : undefined;
      (find(rowSelector(old.tab)) ?? row ?? find('h1'))?.focus();
      fileRow.current = undefined;
    } else if (old && old.list !== list && isLost()) {
      const opener = old.files && !files ? find(filesSelector(old.files.windowId)) : undefined;
      (opener ?? find('h1'))?.focus();
    }
  }, [isReady, sheet, list, tab, terminal, files]);

  return useCallback((row: HTMLElement) => {
    fileRow.current = row;
  }, []);
}

function NavButton(props: {
  isOn: boolean;
  icon: string;
  onClick: () => void;
  children: ReactNode;
}) {
  const { isOn, icon, onClick, children } = props;
  return (
    <button {...(isOn && { 'aria-current': 'page' as const })} onClick={onClick}>
      <Icon name={icon} />
      <span>{children}</span>
    </button>
  );
}

function useToast(): [string, (text: string) => void] {
  const [toast, setToast] = useState({ text: '' });
  useEffect(() => {
    if (toast.text === '') {
      return undefined;
    }
    const timer = setTimeout(() => {
      setToast({ text: '' });
    }, TOAST_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [toast]);
  const show = useCallback((text: string) => {
    setToast({ text });
  }, []);
  return [toast.text, show];
}
