// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useRef, useState } from 'react';

import type { SaveChoice } from '../../api/responseView';
import { API_PLACEHOLDER_TYPES, parseTemplate } from '../../prompts/template';
import { formatSize } from '../archive/format';
import { CodeEditor, type CodeEditorHandle } from '../shared/CodeEditor';
import { t } from '../strings';
import { statusClass } from './historyText';
import { MenuButton } from './MenuButton';
import { useKeptFocus } from './useKeptFocus';
import type { MessageOf, ViewState } from './viewState';

export interface EntryActions {
  onOpenResponse: (id: string) => void;
  onSave: (id: string, choice: SaveChoice) => void;
  onUse: (id: string) => void;
  onDelete: (id: string) => void;
}

interface Props extends EntryActions {
  state: ViewState;
  isRaw: boolean;
  onRaw: (isRaw: boolean) => void;
  onToggleSent: () => void;
  onSubmit: () => void;
  onOpenList: () => void;
}

type Entry = MessageOf<'entry'>;
type Answer = Pick<Entry, 'head' | 'body'>;

export function ResponsePane(props: Props) {
  const { state, isRaw, onRaw, onToggleSent, onSubmit, onOpenList } = props;
  const { entry, entryNumber, isSending, isSentOpen } = state;
  const { onOpenResponse, onSave, onUse, onDelete } = props;
  const id = entry?.line.id ?? '';
  const isStored = id !== '';
  const hasResponse = entry !== undefined && entry.head !== '';
  const hasText = entry?.body?.kind === 'json' || entry?.body?.kind === 'text';
  const keys = { onSubmit, onOpenList };
  const pane = useRef<HTMLElement>(null);
  const editor = useRef<CodeEditorHandle>(null);
  /** The whole area has the focus, and the user did not click into it. */
  const [hasMark, setHasMark] = useState(false);
  const keptFocus = useKeptFocus((area) => {
    const isEditor = area === 'response' && editor.current !== null;
    (isEditor ? editor.current : pane.current)?.focus();
    setHasMark(!isEditor);
  });

  return (
    <section
      ref={pane}
      className={hasMark ? 'pane response has-mark' : 'pane response'}
      aria-label={t('Response')}
      aria-busy={isSending}
      tabIndex={-1}
      {...keptFocus}
      onBlur={(event) => {
        keptFocus.onBlur(event);
        // When only the window loses the focus, the area stays the active element.
        if (document.activeElement !== event.target) {
          setHasMark(false);
        }
      }}
    >
      <div className="bar">
        <h2>{t('Response')}</h2>
        <span className="status-slot" role="status">
          {isSending ? (
            <span className="dim">{t('Sending...')}</span>
          ) : (
            entry && <Status {...entry} />
          )}
        </span>
        <span className="actions">
          {hasText && <FormatSwitch isRaw={isRaw} onRaw={onRaw} />}
          {hasResponse && isStored && (
            <ResponseActions
              bodyEnding={entry.bodyEnding}
              onOpen={() => {
                onOpenResponse(id);
              }}
              onSave={(choice) => {
                onSave(id, choice);
              }}
            />
          )}
        </span>
      </div>
      {isSending && <div className="progress" aria-hidden="true" />}
      {entry ? (
        <>
          <div className="entry-bar">
            <button
              type="button"
              className="text-button"
              aria-expanded={isSentOpen}
              onClick={onToggleSent}
            >
              <i
                className={'codicon codicon-chevron-' + (isSentOpen ? 'down' : 'right')}
                aria-hidden="true"
              />
              {t('Sent Request')}
            </button>
            <span className="grow" />
            {isStored && (
              <>
                <VscodeButton
                  secondary
                  onClick={() => {
                    onUse(id);
                  }}
                >
                  {t('Use This Request')}
                </VscodeButton>
                <button
                  type="button"
                  className="icon-button"
                  title={t('Delete')}
                  aria-label={t('Delete')}
                  onClick={() => {
                    onDelete(id);
                  }}
                >
                  <i className="codicon codicon-trash" aria-hidden="true" />
                </button>
              </>
            )}
          </div>
          {isStored && hasUpload(entry.request) && (
            <p className="note is-info">
              {t('The files are not in the history. Use This Request reads them again.')}
            </p>
          )}
          {isSentOpen && (
            <div className="editor-area is-sent">
              <CodeEditor
                key={entryNumber}
                text={entry.request}
                language="http-request"
                readOnly
                label={t('Sent Request')}
                {...keys}
              />
            </div>
          )}
          <BodyNote {...entry} />
          {entry.error !== undefined && (
            <p
              className={
                'text ' + (entry.line.error?.id === 'cancelled' ? 'empty-state' : 'response-error')
              }
              role="alert"
            >
              {entry.error}
            </p>
          )}
          {hasResponse && (
            <div className="editor-area" data-focus="response">
              <CodeEditor
                ref={editor}
                key={String(entryNumber) + String(isRaw)}
                text={responseText(entry, isRaw)}
                language="http-response"
                readOnly
                label={t('Response')}
                {...keys}
              />
            </div>
          )}
        </>
      ) : (
        <p className="empty-state">{t('Send a request to see the response.')}</p>
      )}
    </section>
  );
}

/** "request" is the text with its placeholders. */
function hasUpload(request: string): boolean {
  return parseTemplate(request, API_PLACEHOLDER_TYPES).placeholders.some(
    ({ type }) => type === 'upload',
  );
}

export function FormatSwitch({
  isRaw,
  onRaw,
}: {
  isRaw: boolean;
  onRaw: (isRaw: boolean) => void;
}) {
  return (
    <span className="segments" role="group" aria-label={t('Format')}>
      {[false, true].map((value) => (
        <button
          key={String(value)}
          type="button"
          aria-pressed={isRaw === value}
          onClick={() => {
            onRaw(value);
          }}
        >
          {value ? t('Raw') : t('Pretty')}
        </button>
      ))}
    </span>
  );
}

export function ResponseActions(props: {
  bodyEnding: string | undefined;
  onOpen: () => void;
  onSave: (choice: SaveChoice) => void;
}) {
  const { bodyEnding = '', onOpen, onSave } = props;
  return (
    <>
      <button
        type="button"
        className="icon-button"
        title={t('Open in Editor')}
        aria-label={t('Open in Editor')}
        onClick={onOpen}
      >
        <i className="codicon codicon-go-to-file" aria-hidden="true" />
      </button>
      <MenuButton
        label={t('Save')}
        icon="save"
        groups={[
          {
            items: (
              [
                ['all', t('Headers and body'), '.http'],
                ['headers', t('Headers only'), '.http-header'],
                ['body', t('Body only'), bodyEnding],
              ] as const
            ).map(([choice, label, detail]) => ({
              key: choice,
              label,
              detail,
              onChoose: () => {
                onSave(choice);
              },
            })),
          },
        ]}
      />
    </>
  );
}

function Status({ line, head }: Entry) {
  const duration = line.durationMs;
  const text = /^HTTP\/\S+ +(\d+[^\r\n]*)/.exec(head)?.[1]?.trim() ?? line.status;
  return (
    <>
      <span className={statusClass(line)}>
        {text ?? (line.error?.id === 'cancelled' ? t('Cancelled') : t('Failed'))}
      </span>{' '}
      {duration !== undefined && (
        <span className="dim time">{t('{0} ms', Math.round(duration))}</span>
      )}
    </>
  );
}

export function BodyNote({ head, body }: Answer) {
  if (body?.kind === 'binary') {
    const type = /^content-type:\s*([^;\r\n]+)/im.exec(head)?.[1]?.trim();
    const parts = [type, formatSize(body.size)].filter(Boolean).join(', ');
    return <p className="note is-info">{t('Binary data, {0}', parts)}</p>;
  }
  if (body?.kind === 'empty') {
    return <p className="note is-info">{t('The response has no body.')}</p>;
  }
  return body?.cut === true ? (
    <p className="note">{t('Only the first 1 MB is shown. Save the body to see all of it.')}</p>
  ) : null;
}

export function responseText({ head, body }: Answer, isRaw: boolean): string {
  const text = (isRaw ? body?.raw : body?.pretty) ?? '';
  const start = head.trimEnd().replaceAll('\r\n', '\n');
  return text === '' ? start : start + '\n\n' + text;
}
