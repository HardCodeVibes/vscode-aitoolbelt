// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import {
  VscodeButton,
  VscodeCheckbox,
  VscodeOption,
  VscodeSingleSelect,
  VscodeTextarea,
} from '@vscode-elements/react-elements';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  DEFAULT_ORIENTATION,
  DEVICE_SIZES,
  type MockupDevice,
  type MockupSize,
} from '../../mockups/devices';
import {
  MAX_COMMENT_LENGTH,
  type ExportFormat,
  type MockupFromWebview,
  type MockupString,
  type MockupToWebview,
  type MockupView,
} from '../../mockups/protocol';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';
import { ExportMenu } from './ExportMenu';
import { ExtensionRequests, exportMockup } from './exports';
import { isFromFrame } from './frame';
import type { FrameClient } from './frameClient';
import { MockupFrame } from './MockupFrame';

const DEVICE_LABELS: Record<MockupDevice, MockupString> = {
  smartphone: 'Smartphone',
  tablet: 'Tablet',
  desktop: 'Desktop',
  custom: 'Custom',
};

interface PanelState {
  view: MockupView;
  /** What the user sees now. It starts with the values of the design. */
  device: MockupDevice;
  size: MockupSize;
  chosen: boolean;
  comment: string;
  updated: boolean;
}

/**
 * The next state after a "state" message. `synced`: the extension knows all changes of the user. If
 * not, the text that the user typed stays, and the next message brings both together.
 */
function nextState(old: PanelState | undefined, view: MockupView, synced: boolean): PanelState {
  const updated = old !== undefined && view.revision !== old.view.revision;
  return {
    view,
    ...(old === undefined || updated
      ? { device: view.device, size: view.size }
      : { device: old.device, size: old.size }),
    ...(old === undefined || synced
      ? { chosen: view.chosen, comment: view.comment }
      : { chosen: old.chosen, comment: old.comment }),
    updated: updated || (old?.updated ?? false),
  };
}

export function App(props: { api: VsCodeApi<MockupFromWebview, unknown> }) {
  const { api } = props;
  const [state, setState] = useState<PanelState | undefined>();
  const [content, setContent] = useState<{ revision: number; srcdoc: string } | undefined>();
  const [reloads, setReloads] = useState(0);
  const [fit, setFit] = useState(true);
  const [running, setRunning] = useState<
    { format: ExportFormat; abort: AbortController } | undefined
  >();
  const busy = running !== undefined;
  const [linkBlocked, setLinkBlocked] = useState(false);
  const [space, setSpace] = useState<MockupSize | undefined>();
  const [requests] = useState(
    () =>
      new ExtensionRequests((message) => {
        api.postMessage(message);
      }),
  );
  const current = useRef<{ client: FrameClient; frame: HTMLIFrameElement } | undefined>(undefined);

  /** Number of the last "setFeedback" message. undefined = no state yet. */
  const lastSeq = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      // A sandboxed frame has the origin "null". The mockup must not play the extension.
      if (event.origin === 'null') {
        if (
          event.source === current.current?.frame.contentWindow &&
          isFromFrame(event.data) &&
          event.data.type === 'linkBlocked'
        ) {
          setLinkBlocked(true);
        }
        return;
      }
      const message = event.data as MockupToWebview | null;
      switch (message?.type) {
        case 'state': {
          const { view } = message;
          lastSeq.current ??= view.feedbackSeq;
          const synced = lastSeq.current === view.feedbackSeq;
          setState((old) => nextState(old, view, synced));
          break;
        }
        case 'content':
          setContent({ revision: message.revision, srcdoc: message.srcdoc });
          setLinkBlocked(false);
          break;
        case 'exportLibrary':
        case 'zipDesigns':
          requests.handle(message);
          break;
        default:
          // Other messages (for example from VS Code itself) are ignored.
          break;
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [api, requests]);

  const onClient = useCallback((client: FrameClient, frame: HTMLIFrameElement) => {
    current.current = { client, frame };
  }, []);

  const observeStage = useCallback((stage: HTMLDivElement | null) => {
    if (!stage) {
      return undefined;
    }
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) {
        setSpace({ width: box.width, height: box.height });
      }
    });
    observer.observe(stage);
    return () => {
      observer.disconnect();
    };
  }, []);

  if (!state) {
    return null;
  }
  const { view, device, size, chosen, comment } = state;

  const change = (part: Partial<PanelState>): void => {
    setState((old) => (old ? { ...old, ...part } : old));
  };
  const sendFeedback = (part: { chosen?: boolean; comment?: string }): void => {
    change(part);
    const seq = (lastSeq.current ?? 0) + 1;
    lastSeq.current = seq;
    api.postMessage({ type: 'setFeedback', chosen, comment, ...part, seq });
  };
  const startExport = (format: ExportFormat): void => {
    const client = current.current?.client;
    if (!client || busy) {
      return;
    }
    const abort = new AbortController();
    setRunning({ format, abort });
    void exportMockup(format, { id: view.id, size, client }, requests, abort.signal).then(
      (message) => {
        setRunning(undefined);
        if (message) {
          api.postMessage(message);
        }
      },
    );
  };

  // Hidden tabs have no size: then the mockup keeps its own size.
  const scale =
    fit && space && space.width > 0 && space.height > 0
      ? Math.min(1, space.width / size.width, space.height / size.height)
      : 1;
  const devices = (Object.keys(DEVICE_LABELS) as MockupDevice[]).filter(
    (id) => id !== 'custom' || view.device === 'custom',
  );

  return (
    <main className="mockup-app" aria-label={t('Design Mockup')}>
      <header className="head">
        <div className="text">
          <h1>{view.title}</h1>
          {view.description !== undefined && <p className="description">{view.description}</p>}
        </div>
        <div className="toolbar">
          <VscodeSingleSelect
            className="device-select"
            aria-label={t('Device')}
            value={device}
            onChange={(event) => {
              const id = (event.target as HTMLSelectElement).value as MockupDevice;
              change({
                device: id,
                size: id === 'custom' ? view.size : DEVICE_SIZES[id][DEFAULT_ORIENTATION[id]],
              });
            }}
          >
            {devices.map((id) => (
              <VscodeOption key={id} value={id} selected={id === device}>
                {t(DEVICE_LABELS[id])}
              </VscodeOption>
            ))}
          </VscodeSingleSelect>
          <span className="size">
            {size.width} x {size.height}
          </span>
          <VscodeButton
            secondary
            onClick={() => {
              change({ size: { width: size.height, height: size.width } });
            }}
          >
            {t('Rotate')}
          </VscodeButton>
          <VscodeButton
            secondary
            onClick={() => {
              setFit(!fit);
            }}
          >
            {fit ? t('100%') : t('Fit')}
          </VscodeButton>
          <VscodeButton
            secondary
            disabled={busy}
            onClick={() => {
              setLinkBlocked(false);
              setReloads(reloads + 1);
            }}
          >
            {t('Reload')}
          </VscodeButton>
          <ExportMenu
            busy={busy}
            onExport={startExport}
            onCancel={
              running?.format === 'zip'
                ? () => {
                    running.abort.abort();
                  }
                : undefined
            }
          />
        </div>
      </header>

      {view.message !== undefined && (
        // Plain text: the message comes from the agent and is never rendered as HTML.
        <p className="message" role="note" aria-label={t('Message from the Agent')}>
          {view.message}
        </p>
      )}
      <div role="status">
        {state.updated && <p className="note">{t('The agent updated this design.')}</p>}
        {linkBlocked && (
          <p className="note">{t('Links to other pages do not work in a mockup.')}</p>
        )}
      </div>

      <div className="stage" ref={observeStage}>
        {content && (
          <MockupFrame
            key={`${content.revision}-${reloads}`}
            title={view.title}
            srcdoc={content.srcdoc}
            size={size}
            scale={scale}
            getLibrary={requests.getLibrary}
            onClient={onClient}
          />
        )}
      </div>

      <footer className="feedback">
        <VscodeCheckbox
          checked={chosen}
          label={t('Choose this design')}
          onChange={(event) => {
            sendFeedback({ chosen: (event.target as HTMLInputElement).checked });
          }}
        />
        <VscodeTextarea
          className="comment"
          aria-label={t('Comment')}
          placeholder={t('What should the agent change?')}
          maxlength={MAX_COMMENT_LENGTH}
          rows={2}
          value={comment}
          onInput={(event) => {
            sendFeedback({ comment: (event.target as HTMLTextAreaElement).value });
          }}
        />
        <VscodeButton
          disabled={!view.canSend}
          onClick={() => {
            api.postMessage({ type: 'sendFeedback' });
          }}
        >
          {view.designCount === 1
            ? t('Send Feedback')
            : t('Send Feedback for All {0} Designs', view.designCount)}
        </VscodeButton>
      </footer>
    </main>
  );
}
