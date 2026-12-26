// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { announce } from '@atlaskit/pragmatic-drag-and-drop-live-region';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import type { Target } from '../../boards/cardDraft';
import type { BoardFromWebview, BoardToWebview } from '../../boards/protocol';
import {
  boardRows,
  cardsById,
  dropOperation,
  epicOf,
  moveCard,
  orderOf,
  replayMoves,
  type BoardFilter,
  type BoardRow,
  type PendingMove,
} from '../../boards/tree';
import {
  LIMITS,
  STATUS_LABELS,
  type Board,
  type BoardOperation,
  type CardStatus,
  type MoveOperation,
} from '../../boards/types';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import type { DropPlace } from './dragAndDrop';
import { CardDialog, NoticeBox } from './CardDialog';
import { createDialogState, type BoardState, type Dialog, type Notice } from './dialogState';
import { Header } from './Header';
import { isLost, useKeptFocus } from './keptFocus';
import { focusMoved } from './MoveMenu';
import { createRequests, type Applied } from './requests';
import { cardsIn, foundText, Rows } from './Rows';
import { useViewState } from './viewState';

type State = Extract<BoardToWebview, { type: 'board' | 'error' }>;
type ErrorState = Extract<BoardToWebview, { type: 'error' }>;
type Api = VsCodeApi<BoardFromWebview, unknown>;

const NO_FILTER: BoardFilter = { text: '', types: [], priorities: [], blocked: false };
const isActive = ({ text, types, priorities, blocked }: BoardFilter): boolean =>
  text.trim() !== '' || types.length > 0 || priorities.length > 0 || blocked;

/** The text for screen readers. */
function movedText(board: Board, operation: MoveOperation): string {
  const card = board.cards.find((other) => other.id === operation.id);
  if (!card) {
    return '';
  }
  if (card.type === 'epic') {
    return operation.before === undefined
      ? t('#{0} moved down.', card.id)
      : t('#{0} moved up.', card.id);
  }
  const row = epicOf(board, card)?.title ?? t('Without epic');
  return t('#{0} moved to {1}, {2}.', card.id, t(STATUS_LABELS[card.status]), row);
}

/** The cards of a row that match the filter. The epic is in no cell, but it can match too. */
const foundIn = (row: BoardRow): number => cardsIn(row) + (row.isEpicFound ? 1 : 0);

export function App({ api }: { api: Api }) {
  const [state, setState] = useState<State>();
  const [images, setImages] = useState<ReadonlyMap<string, string>>(new Map());
  const [requests] = useState(() =>
    createRequests((message) => {
      api.postMessage(message);
    }),
  );
  const { view, start, change } = useViewState(api);
  const keepFocus = useKeptFocus(state);
  // Here and not in BoardView: a text that the user typed must survive the error view.
  const [dialog, setDialog] = useState<Dialog>();
  const [notice, setNotice] = useState<Notice>();
  /** What had the focus before the dialog, and the card that gets it after. */
  const opener = useRef<Element>(null);
  const [closed, setClosed] = useState<{ card: number | undefined }>();
  const handled = useRef(closed);
  const [actions] = useState(() =>
    createDialogState({
      api,
      requests,
      show: setDialog,
      notify: setNotice,
      onEnd: (card) => {
        setClosed({ card });
      },
    }),
  );
  /** The addresses of images that the view asked for. */
  const askedImages = useRef(new Map<string, 'waiting' | 'missing' | 'shown'>());
  /** The data per file: many addresses can lead to the same one. */
  const imageFiles = useRef(new Map<number, string>());
  /** Another number lets the pictures ask again. */
  const [imageRound, setImageRound] = useState(0);
  const onLink = useCallback(
    (href: string) => {
      api.postMessage({ type: 'openLink', href });
    },
    [api],
  );
  const onImage = useCallback(
    (src: string) => {
      const asked = askedImages.current;
      if (!asked.has(src) && asked.size < LIMITS.imageLinks) {
        asked.set(src, 'waiting');
        api.postMessage({ type: 'image', src });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- A new round is a new function, so each missing picture asks again.
    [api, imageRound],
  );
  const onOpen = useCallback(
    (target: Target | number) => {
      opener.current = document.activeElement;
      setNotice(undefined);
      if (typeof target === 'number') {
        actions.openCard(target);
      } else {
        actions.open(target);
      }
    },
    [actions],
  );

  useEffect(() => {
    /** The files of missing images can be there now, so each one is asked for once more. */
    const forgetMissing = (): void => {
      const missing = [...askedImages.current].filter(([, state]) => state === 'missing');
      missing.forEach(([src]) => askedImages.current.delete(src));
      if (missing.length > 0) {
        setImageRound((round) => round + 1);
      }
    };
    const onMessage = (event: MessageEvent<unknown>): void => {
      const message = event.data as BoardToWebview | null;
      switch (message?.type) {
        case 'board':
          start(message.view);
          keepFocus();
          setState(message);
          actions.receive(message);
          forgetMissing();
          break;
        case 'error':
          setState(message);
          break;
        case 'image': {
          const { src, file } = message;
          if (file !== undefined && message.data !== undefined) {
            imageFiles.current.set(file, message.data);
          }
          const data = file === undefined ? undefined : imageFiles.current.get(file);
          askedImages.current.set(src, data === undefined ? 'missing' : 'shown');
          if (data !== undefined) {
            setImages((known) => new Map(known).set(src, data));
          }
          break;
        }
        case 'applied':
        case 'attached':
          requests.receive(message);
          break;
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [actions, api, keepFocus, requests, start]);
  useEffect(() => {
    // The same as for the view state: VS Code ends the page when its tab is hidden.
    const events = ['blur', 'pagehide'];
    events.forEach((name) => {
      window.addEventListener(name, actions.store);
    });
    return () => {
      events.forEach((name) => {
        window.removeEventListener(name, actions.store);
      });
    };
  }, [actions]);
  useLayoutEffect(() => {
    const main = document.querySelector<HTMLElement>('main');
    if (dialog || !closed || closed === handled.current || !main || state?.type !== 'board') {
      return;
    }
    handled.current = closed;
    const { board } = state;
    if (closed.card !== undefined) {
      focusMoved(main, cardsById(board), board, closed.card);
    }
    // No card, or it is deleted, or a filter hides it.
    if (isLost(document.activeElement) && opener.current instanceof HTMLElement) {
      opener.current.focus();
    }
    if (isLost(document.activeElement)) {
      main.focus();
    }
  }, [closed, dialog, state]);

  if (state?.type === 'error') {
    return (
      <ErrorView
        state={state}
        hasDialog={dialog !== undefined}
        onOpenJson={() => {
          api.postMessage({ type: 'openJson' });
        }}
      />
    );
  }
  if (!state || !view) {
    return null;
  }
  const links = { images, onLink, onImage };
  const onCloseNotice = (): void => {
    document.querySelector<HTMLElement>('dialog h2, main')?.focus();
    setNotice(undefined);
  };
  return (
    <>
      <BoardView
        state={state}
        {...links}
        view={view}
        changeView={change}
        send={requests.apply}
        onOpen={onOpen}
      >
        {notice && !dialog && <NoticeBox notice={notice} onClose={onCloseNotice} />}
      </BoardView>
      {dialog && (
        <CardDialog
          key={dialog.session}
          state={state}
          dialog={dialog}
          actions={actions}
          notice={notice}
          onCloseNotice={onCloseNotice}
          {...links}
        />
      )}
    </>
  );
}

function BoardView(props: {
  state: BoardState;
  images: ReadonlyMap<string, string>;
  onLink: (href: string) => void;
  onImage: (src: string) => void;
  view: BoardState['view'];
  changeView: ReturnType<typeof useViewState>['change'];
  send: (operations: BoardOperation[]) => Promise<Applied>;
  /** Opens the dialog of a card, of a new card or of the board. */
  onOpen: (target: Target | number) => void;
  /** What shows below the header. */
  children: ReactNode;
}) {
  const { state, images, onLink, onImage, view, changeView, send, onOpen, children } = props;
  const { readOnly } = state;
  const { filter } = view;
  const [error, setError] = useState<string>();
  /** The moves that have no answer yet. */
  const [moves, setMoves] = useState<readonly PendingMove[]>([]);
  // The result shows at once.
  const board = useMemo(() => replayMoves(state.board, moves), [state.board, moves]);
  const shown = useRef(board);
  /** The card that gets the focus after the next change, and the element that got it last. */
  const toFocus = useRef<number>(undefined);
  const focused = useRef<Element>(null);
  const main = useRef<HTMLElement>(null);

  const rows = useMemo(() => boardRows(board, filter), [board, filter]);
  const isFiltered = isActive(filter);
  const shownRows = isFiltered ? rows.filter((row) => foundIn(row) > 0) : rows;

  const apply = useCallback(
    async (operations: BoardOperation[]) => {
      // A new change takes the old error away. An answer never does: changes can run at the same
      // time, and the success of one must not hide the failure of another.
      setError(undefined);
      const answer = await send(operations);
      if (!answer.ok) {
        setError(answer.error);
      }
      return answer;
    },
    [send],
  );
  useLayoutEffect(() => {
    shown.current = board;
    const id = toFocus.current;
    toFocus.current = undefined;
    if (id !== undefined && main.current) {
      focusMoved(main.current, cardsById(board), board, id);
      focused.current = document.activeElement;
    }
    // Also after an answer without a new board: a later board must not move the focus.
  }, [board, moves]);

  const onMove = useCallback(
    (id: number, place: DropPlace) => {
      // Of the board that the user sees now, also when it came during a drag.
      const operation = dropOperation(shown.current, id, place);
      if (!operation) {
        return;
      }
      toFocus.current = id;
      const next = moveCard(shown.current, operation);
      const pending: PendingMove = { operation, result: orderOf(next) };
      // At once, so a second move before the next render starts from this one.
      shown.current = next;
      setMoves((old) => [...old, pending]);
      announce(movedText(next, operation));
      void apply([operation]).then((answer) => {
        if (!answer.ok) {
          announce(t('#{0} was not moved. {1}', id, answer.error));
        }
        // Back to the old place: the focus goes with the card, if the user did not move it.
        const active = document.activeElement;
        if (!answer.ok && (active === focused.current || active === document.body)) {
          toFocus.current = id;
        }
        setMoves((old) => old.filter((other) => other !== pending));
      });
    },
    [apply],
  );
  const onNew = useCallback(
    (status: CardStatus, parent?: number) => {
      onOpen({ kind: 'new', status, ...(parent === undefined ? {} : { parent }) });
    },
    [onOpen],
  );
  const onFilter = (part: Partial<BoardFilter>): void => {
    changeView((old) => ({ ...old, filter: { ...old.filter, ...part } }));
  };
  const onToggle = (epic: number | undefined): void => {
    changeView((old) => {
      if (epic === undefined) {
        return { ...old, withoutEpicCollapsed: !old.withoutEpicCollapsed };
      }
      // Without the epics that are gone, else the list grows for ever.
      const collapsed = old.collapsed.filter((id) => rows.some((row) => row.epic?.id === id));
      return {
        ...old,
        collapsed: collapsed.includes(epic)
          ? collapsed.filter((id) => id !== epic)
          : [...collapsed, epic],
      };
    });
  };

  return (
    <main ref={main} tabIndex={-1}>
      <Header
        state={state}
        images={images}
        filter={filter}
        onFilter={onFilter}
        onNew={() => {
          onNew('todo');
        }}
        onEdit={() => {
          onOpen({ kind: 'board' });
        }}
        onLink={onLink}
        onImage={onImage}
        apply={apply}
      />
      {error !== undefined && (
        <div className="error" role="alert">
          <span className="codicon codicon-error" aria-hidden="true" />
          <span>{error}</span>
          <button
            type="button"
            className="icon-button"
            title={t('Close')}
            aria-label={t('Close')}
            onClick={() => {
              // Before the button goes away: the keyboard focus must not get lost.
              main.current?.focus();
              setError(undefined);
            }}
          >
            <span className="codicon codicon-close" aria-hidden="true" />
          </button>
        </div>
      )}
      {children}
      <div className="sr-only" role="status">
        {isFiltered ? foundText(rows.reduce((sum, row) => sum + foundIn(row), 0)) : ''}
      </div>
      {board.cards.length === 0 ? (
        <div className="empty">
          <p>{t('This board has no cards yet.')}</p>
          <VscodeButton
            disabled={readOnly !== undefined}
            onClick={() => {
              onNew('todo');
            }}
          >
            <span className="codicon codicon-add" aria-hidden="true" />
            {t('New Card')}
          </VscodeButton>
        </div>
      ) : shownRows.length === 0 ? (
        <div className="empty">
          <p>{t('No cards found.')}</p>
          <VscodeButton
            secondary
            onClick={() => {
              main.current?.querySelector<HTMLElement>('.search')?.focus();
              onFilter(NO_FILTER);
            }}
          >
            {t('Clear Filters')}
          </VscodeButton>
        </div>
      ) : (
        <Rows
          board={board}
          rows={shownRows}
          view={view}
          isFiltered={isFiltered}
          isReadOnly={readOnly !== undefined}
          onOpen={onOpen}
          onNew={onNew}
          onToggle={onToggle}
          apply={apply}
          onMove={onMove}
        />
      )}
    </main>
  );
}

function ErrorView(props: { state: ErrorState; hasDialog: boolean; onOpenJson: () => void }) {
  const { state, hasDialog, onOpenJson } = props;
  // The extension sends the finished text. A second line is a technical detail.
  const [text, detail] = state.detail.split('\n');
  return (
    <main className="problem">
      <p>{text}</p>
      {detail !== undefined && <p className="dim">{detail}</p>}
      {hasDialog && <p>{t('Your open card comes back when the file is a valid board again.')}</p>}
      <VscodeButton secondary onClick={onOpenJson}>
        {t('Open as JSON')}
      </VscodeButton>
    </main>
  );
}
