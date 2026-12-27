// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { type CSSProperties, useEffect, useEffectEvent, useReducer, useRef, useState } from 'react';

import { type ApiFromWebview, type ApiToWebview, MAX_TEXT_LENGTH } from '../../api/protocol';
import type { CodeEditorHandle } from '../shared/CodeEditor';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import { Detail } from './Detail';
import { EndpointBar, type EndpointBarHandle } from './EndpointBar';
import { EndpointDetails } from './EndpointDetails';
import { Header, type Mode } from './Header';
import { History } from './History';
import { leaveField } from './leaveField';
import { isInCodeEditor, pageKey } from './pageKeys';
import { RequestPane } from './RequestPane';
import { RequestText } from './requestText';
import { ResponsePane } from './ResponsePane';
import { Splitter, useIsNarrow } from './Splitter';
import { dotenvFileOf, type MessageOf, reduce, START_STATE } from './viewState';
import { stepOfRequest } from './workflows/newSteps';
import { useWorkflows, type WorkflowsKept } from './workflows/useWorkflows';
import { runNow, Workflows } from './workflows/Workflows';

export { EDIT_DELAY_MS } from './requestText';

/** Kept by VS Code for this tab. Of the user, it has only typed texts of workflows that are not saved. */
export interface PageState extends WorkflowsKept {
  /** Percent. */
  requestShare: number;
  historyShare: number;
  isRaw: boolean;
  mode: Mode;
  /** What is open in the workflows. */
  runShare?: number;
}

const START_PAGE: PageState = {
  requestShare: 50,
  historyShare: 24,
  isRaw: false,
  mode: 'requests',
};

const share = (value: number) => ({ '--share': value }) as CSSProperties;

export function App({ api: vscode }: { api: VsCodeApi<ApiFromWebview, PageState> }) {
  const [state, dispatch] = useReducer(reduce, START_STATE);
  const [page, setPage] = useState<PageState>(() => ({ ...START_PAGE, ...vscode.getState() }));
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const [text] = useState(
    () =>
      new RequestText((typed) => {
        if (typed.length <= MAX_TEXT_LENGTH) {
          vscode.postMessage({ type: 'edit', text: typed });
        }
      }),
  );
  const editor = useRef<CodeEditorHandle>(null);
  const endpointBar = useRef<EndpointBarHandle>(null);
  const isNarrow = useIsNarrow();
  /** The endpoint of the last "fill", when its text is there. */
  const filledId = useRef<string>(undefined);
  /** The request of this endpoint goes out as soon as its text is there. */
  const sendId = useRef<string>(undefined);
  const { api, startText, failure, endpointId, operation, entry } = state;

  /** Typed text goes first: the extension works with its newest text. */
  const post = (message: ApiFromWebview): void => {
    sendId.current = undefined;
    text.flush();
    if (['fill', 'setServer', 'useEntry'].includes(message.type)) {
      text.expect();
    }
    vscode.postMessage(message);
  };

  const send = (allowEmpty: boolean): void => {
    if (api?.trusted === true && !state.isSending && !state.isTooLong) {
      leaveField();
      dispatch({ type: 'sendClicked' });
      post({ type: 'send', text: text.current, allowEmpty });
    }
  };

  /** Right after a click in the list, the text of the endpoint can still be on its way. */
  const sendEndpoint = (id: string): void => {
    if (filledId.current === id) {
      send(false);
    } else {
      sendId.current = id;
    }
  };

  // The newest state, not the one of this render: it has the drafts.
  const keep = (change: Partial<PageState>): void => {
    vscode.setState({ ...START_PAGE, ...vscode.getState(), ...change });
  };
  const changePage = (change: Partial<PageState>): void => {
    setPage((before) => ({ ...before, ...change }));
    keep(change);
  };

  const [workflows, workflowsState] = useWorkflows(
    (message) => {
      vscode.postMessage({ type: 'workflows', message });
    },
    page,
    changePage,
    (drafts) => {
      keep({ drafts });
    },
  );
  const { mode } = page;
  const hasApi = api !== undefined;
  // Texts of the last page must reach the file, also when the user does not open the workflows.
  const hasDrafts = Object.keys(workflowsState.drafts).length > 0;
  useEffect(() => {
    if (hasApi && (mode === 'workflows' || hasDrafts)) {
      workflows.open();
    }
  }, [workflows, hasApi, mode, hasDrafts]);

  /** The title of the endpoint is the title of the step, when the request still fits. */
  const addToWorkflow = (workflow: string | undefined): void => {
    const endpoint = api?.info.endpoints.find(({ id }) => id === endpointId);
    const isSame =
      endpoint &&
      text.current
        .trimStart()
        .toUpperCase()
        .startsWith(endpoint.method.toUpperCase() + ' ');
    changePage({ mode: 'workflows' });
    workflows.addRequest(
      workflow,
      stepOfRequest(text.current, isSame ? endpoint.title : undefined),
    );
  };

  const fill = (id: string): void => {
    filledId.current = undefined;
    post({ type: 'fill', endpointId: id });
  };

  const openEntry = (id: string): void => {
    dispatch({ type: 'opening', id });
    post({ type: 'openEntry', id });
  };

  const deleteEntry = (id: string): void => {
    dispatch({ type: 'deleting', id });
    post({ type: 'deleteEntry', id });
  };

  const openList = (): void => {
    endpointBar.current?.open();
  };

  const onMessage = useEffectEvent((message: ApiToWebview) => {
    if (message.type === 'workflows') {
      workflows.receive(message.message);
      return;
    }
    if (message.type === 'draft' || message.type === 'filled') {
      text.take(message.text, message.type === 'filled' || message.isFilled === true);
      editor.current?.replaceAll(message.text);
    }
    dispatch(message);
    if (message.type === 'filled') {
      filledId.current = message.endpointId;
      if (sendId.current === message.endpointId) {
        send(false);
      }
    }
  });

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const key = pageKey(event);
    if (key === undefined) {
      return;
    }
    event.stopPropagation();
    // The code editor knows its own keys. On a Mac, Ctrl+K deletes there.
    if (event.defaultPrevented || isInCodeEditor(event)) {
      return;
    }
    if (key === 'enter') {
      event.preventDefault();
      if (!event.repeat && mode === 'workflows') {
        runNow(workflows);
      } else if (!event.repeat) {
        send(false);
      }
    } else if (key === 'k') {
      event.preventDefault();
      if (mode === 'requests') {
        openList();
      }
    }
  });

  useEffect(() => {
    const listener = ({ data }: MessageEvent<ApiToWebview>): void => {
      onMessage(data);
    };
    // After the code editor, and before VS Code, which listens on the window.
    const keyListener = (event: KeyboardEvent): void => {
      onKeyDown(event);
    };
    const flush = (): void => {
      text.flush();
    };
    window.addEventListener('message', listener);
    window.addEventListener('blur', flush);
    document.addEventListener('keydown', keyListener);
    vscode.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', listener);
      window.removeEventListener('blur', flush);
      document.removeEventListener('keydown', keyListener);
    };
  }, [vscode, text]);

  const info = api?.info;
  useEffect(() => {
    if (isDetailsOpen && info && endpointId !== undefined) {
      vscode.postMessage({ type: 'info', endpointId });
    }
  }, [vscode, isDetailsOpen, info, endpointId]);

  if (!api) {
    return failure ? (
      <FileProblem
        failure={failure}
        onOpenText={() => {
          post({ type: 'openText' });
        }}
      />
    ) : null;
  }
  if (startText === undefined) {
    return null;
  }

  const hasDetails = isDetailsOpen && operation && operation.endpoint.id === endpointId;
  return (
    <div className="api-app">
      <Header
        api={api}
        mode={mode}
        onMode={(next) => {
          text.flush();
          workflows.flush();
          changePage({ mode: next });
        }}
        onServer={(url) => {
          post({ type: 'setServer', url });
        }}
        onEnvironment={(name) => {
          post({ type: 'setEnvironment', name });
        }}
      />
      <div className="requests" hidden={mode === 'workflows'}>
        <EndpointBar
          ref={endpointBar}
          info={api.info}
          endpointId={endpointId}
          isDetailsOpen={isDetailsOpen}
          canReplace={() => text.canReplace()}
          onSelect={(id) => {
            dispatch({ type: 'select', endpointId: id });
          }}
          onFill={fill}
          onSubmit={sendEndpoint}
          onToggleDetails={() => {
            setIsDetailsOpen(!isDetailsOpen);
          }}
        />
        {hasDetails && (
          <EndpointDetails
            operation={operation}
            onFill={() => {
              fill(operation.endpoint.id);
            }}
          />
        )}
        <main className="work" style={share(page.historyShare)}>
          <div className="panes" style={share(page.requestShare)}>
            <RequestPane
              state={state}
              api={api}
              startText={startText}
              editor={editor}
              workflows={workflowsState}
              addActions={{
                onLoad: () => {
                  workflows.open();
                },
                onAdd: addToWorkflow,
                onShow: () => {
                  changePage({ mode: 'workflows' });
                },
              }}
              fieldActions={{
                onValue: (name, value) => {
                  post({ type: 'setValue', name, value });
                },
                onChoose: (name) => {
                  post({ type: 'choosePath', name });
                },
                onRun: (name) => {
                  post({ type: 'runScript', name });
                },
                onCancel: (name) => {
                  post({ type: 'cancelScript', name });
                },
                onApprove: () => {
                  post({ type: 'approveScripts' });
                },
                onSendAnyway: () => {
                  send(true);
                },
              }}
              onChange={(typed) => {
                sendId.current = undefined;
                text.type(typed);
                dispatch({ type: 'typed', isTooLong: typed.length > MAX_TEXT_LENGTH });
              }}
              onSend={() => {
                send(false);
              }}
              onCancel={() => {
                post({ type: 'cancel' });
              }}
              onCopy={(format) => {
                leaveField();
                post({ type: 'copyAs', format, text: text.current });
              }}
              onOpenList={openList}
            />
            <Splitter
              label={t('Size of the request')}
              orientation={isNarrow ? 'horizontal' : 'vertical'}
              value={page.requestShare}
              start={START_PAGE.requestShare}
              onChange={(requestShare) => {
                changePage({ requestShare });
              }}
            />
            <ResponsePane
              state={state}
              isRaw={page.isRaw}
              onRaw={(isRaw) => {
                changePage({ isRaw });
              }}
              onToggleSent={() => {
                dispatch({ type: 'toggleSent' });
              }}
              onSubmit={() => {
                send(false);
              }}
              onOpenList={openList}
              onOpenResponse={(id) => {
                post({ type: 'openResponse', id });
              }}
              onSave={(id, choice) => {
                post({ type: 'save', id, choice });
              }}
              onUse={(id) => {
                post({ type: 'useEntry', id });
              }}
              onDelete={deleteEntry}
            />
          </div>
          <Splitter
            label={t('Size of the history')}
            orientation="horizontal"
            value={page.historyShare}
            start={START_PAGE.historyShare}
            isReversed
            onChange={(historyShare) => {
              changePage({ historyShare });
            }}
          />
          <History
            lines={state.lines}
            selectedId={entry?.line.id}
            focusRow={state.focusRow}
            onOpen={openEntry}
            onDelete={deleteEntry}
            onClear={() => {
              dispatch({ type: 'clearing' });
              post({ type: 'clearHistory' });
            }}
          />
        </main>
      </div>
      {mode === 'workflows' && (
        <Workflows
          controller={workflows}
          state={workflowsState}
          look={page}
          onLook={changePage}
          dotenvFile={dotenvFileOf(api)}
        />
      )}
    </div>
  );
}

const REASONS = {
  notOpenApi: 'This is not an OpenAPI file.',
  syntax: 'The file has an error.',
  tooBig: 'The file is too big.',
} as const;

interface ProblemProps {
  failure: MessageOf<'error'>;
  onOpenText: () => void;
}

function FileProblem({ failure, onOpenText }: ProblemProps) {
  const { reason, message, line } = failure;
  return (
    <main className="file-problem">
      <h1>{t(REASONS[reason])}</h1>
      {message !== '' && <Detail message={message} {...(line === undefined ? {} : { line })} />}
      <VscodeButton onClick={onOpenText}>{t('Open as Text')}</VscodeButton>
    </main>
  );
}
