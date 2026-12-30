// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { Extension } from '@codemirror/state';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import type { TabText, TabView, WindowView } from '../../remote/types';
import { RemoteRequestError, type RemoteClient } from './client';
import { filesProblem } from './Files';
import { Icon } from './Icon';
import { Pictures } from './pictures';
import { Pending, Problem } from './Problem';
import { problemText } from './problems';
import type { ReaderSettings } from './readerSettings';
import { t } from './strings';
import { useLoaded } from './useLoaded';
import { isSameTab, type LanguageQuestion, type OpenTab } from './usePlace';
import type { Listen } from './useRemote';
import { windowNameOf } from './Windows';

/** A part of the page itself did not load. After an update of the extension, its name can be old. */
class PagePartError extends Error {}

function part<T>(loading: Promise<T>): Promise<T> {
  return loading.catch(() => {
    throw new PagePartError();
  });
}

type LanguagesModule = typeof import('./languages');

interface Content {
  text: TabText;
  TextView: (typeof import('./TextView'))['TextView'];
  languages: LanguagesModule;
}

async function loadContent(client: RemoteClient, tab: OpenTab): Promise<Content> {
  const [text, { TextView }, languages] = await Promise.all([
    client.text(tab.windowId, tab.tabId),
    part(import('./TextView')),
    part(import('./languages')),
  ]);
  return { text, TextView, languages };
}

/** The name of the file on the computer. The ids of windows and tabs do not stay the same. */
const fileOf = (window: WindowView, { description = '', label }: TabView): string =>
  [windowNameOf(window), description, label].join('\n');

interface ReaderProps {
  client: RemoteClient;
  tab: OpenTab;
  windows: WindowView[];
  isConnected: boolean;
  settings: ReaderSettings;
  onSettings: (next: ReaderSettings) => void;
  listen: Listen;
  onLanguage: (question: LanguageQuestion) => void;
  /** A link to a file: as it is written in the text, and the name of the file. */
  onLink: (src: string, name: string) => void;
  /** The Mermaid text of a diagram, to show it on the full screen. */
  onDiagram: (text: string) => void;
  onBack: () => void;
  onClose: (window: WindowView, tab: TabView) => void;
  onSignedOut: () => void;
}

/** The text of one tab. It needs a `key`, so another tab starts from the beginning. */
export function Reader(props: ReaderProps) {
  const { client, tab, windows, isConnected, settings, onSettings, listen } = props;
  const { onLanguage, onLink, onDiagram, onBack, onClose, onSignedOut } = props;
  const window = windows.find(({ id }) => id === tab.windowId);
  const view = window?.groups.flat().find(({ id }) => id === tab.tabId);
  const isListed = view !== undefined;

  const { value, error, retry } = useText(client, tab, isListed, listen, onSignedOut);
  const file = useLast(window && view && fileOf(window, view));
  const automatic =
    value && value.languages.languageNameFor(value.text.language, value.text.fileName);
  const picked = settings.languages.find(([other]) => other === file)?.[1];
  const name =
    picked !== undefined && value?.languages.LANGUAGE_NAMES.includes(picked) ? picked : automatic;
  const colors = useLanguage(value?.languages, name, listen);
  const isMarkdown = automatic === 'Markdown';
  const isPreview = isMarkdown && settings.isPreview;
  const preview = usePreview(isPreview);
  const pictures = usePictures(client, tab, listen);

  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    // The button "Close Tab" goes away, also when it has the focus.
    if (!isListed && document.activeElement === document.body) {
      title.current?.focus({ preventScroll: true });
    }
  }, [isListed]);

  const problem = error ?? (isPreview ? preview.error : colors.error);
  const tryAgain = (): void => {
    if (isConnected && problem instanceof PagePartError) {
      // Browsers can keep the failed file, and an old page asks for old names.
      location.reload();
      return;
    }
    retry();
    colors.retry();
    preview.retry();
  };
  const problemBox = problem !== undefined && (
    <Problem
      text={readerProblem(problem)}
      isBar={value !== undefined}
      action={
        canTryAgain(problem)
          ? { name: t('Try Again'), run: tryAgain }
          : { name: t('Back'), run: onBack }
      }
    />
  );
  const label = view?.label ?? tab.label;
  return (
    <section className="reader" aria-labelledby={titleId}>
      <header className="top">
        <button className="icon-button" aria-label={t('Back')} onClick={onBack}>
          <Icon name="chevron-left" />
        </button>
        <div className="reader-name">
          <h2 className="cut" id={titleId} tabIndex={-1} ref={title}>
            {label}
          </h2>
          {window && <div className="dim cut">{t('{0}, read-only', windowNameOf(window))}</div>}
        </div>
        {isMarkdown && (
          <button
            className="icon-button"
            aria-label={settings.isPreview ? t('Show Source') : t('Show Preview')}
            onClick={() => {
              onSettings({ ...settings, isPreview: !settings.isPreview });
            }}
          >
            <Icon name={settings.isPreview ? 'code' : 'open-preview'} />
          </button>
        )}
        {window && view && (
          <button
            className="icon-button"
            aria-label={t('Close Tab')}
            onClick={() => {
              onClose(window, view);
            }}
          >
            <Icon name="close" />
          </button>
        )}
      </header>
      {value?.text.isCut && <p className="cut-note dim">{t('Only the first 2 MB are shown.')}</p>}
      <div className="reader-text">
        {value && isPreview && preview.value ? (
          <preview.value.Preview
            text={value.text.text}
            isLarge={settings.isLarge}
            label={label}
            onLink={onLink}
            onDiagram={onDiagram}
            {...pictures}
          />
        ) : value && isPreview && preview.error === undefined ? (
          <Pending>{t('Loading')}</Pending>
        ) : value ? (
          <value.TextView
            text={value.text.text}
            language={colors.extension}
            isWrapped={settings.isWrapped}
            isLarge={settings.isLarge}
            label={label}
          />
        ) : (
          problemBox || <Pending>{t('Loading')}</Pending>
        )}
      </div>
      {value && problemBox}
      {value && name !== undefined && automatic !== undefined && (
        <div className="tools">
          {isPreview ? (
            <span className="language" />
          ) : (
            <>
              <button
                className="language"
                disabled={file === undefined}
                onClick={() => {
                  if (file !== undefined) {
                    onLanguage({ file, automatic, current: name });
                  }
                }}
              >
                <Icon name="file-code" />
                <span className="cut">{value.languages.shownName(name)}</span>
              </button>
              <button
                className="icon-button"
                aria-label={t('Wrap Long Lines')}
                aria-pressed={settings.isWrapped}
                onClick={() => {
                  onSettings({ ...settings, isWrapped: !settings.isWrapped });
                }}
              >
                <Icon name="word-wrap" />
              </button>
            </>
          )}
          <button
            className="icon-button"
            aria-label={t('Large Text')}
            aria-pressed={settings.isLarge}
            onClick={() => {
              onSettings({ ...settings, isLarge: !settings.isLarge });
            }}
          >
            <Icon name="text-size" />
          </button>
        </div>
      )}
    </section>
  );
}

/** The value before, while there is none: a tab can leave the list for a moment. */
function useLast<T>(value: T | undefined): T | undefined {
  const [last, setLast] = useState(value);
  if (value !== undefined && value !== last) {
    setLast(value);
  }
  return value ?? last;
}

function useText(
  client: RemoteClient,
  tab: OpenTab,
  isListed: boolean,
  listen: Listen,
  onSignedOut: () => void,
) {
  const { windowId, tabId, label } = tab;
  const load = useCallback(
    () => loadContent(client, { windowId, tabId, label }),
    [client, windowId, tabId, label],
  );
  const loaded = useLoaded(load, onSignedOut);
  const { reload, loadNow, error } = loaded;

  useEffect(
    () =>
      listen((news) => {
        if (news.kind === 'connected') {
          loadNow(); // Nobody told the page what changed before.
        } else if (news.kind === 'text' && isSameTab(news, { windowId, tabId })) {
          reload();
        }
      }),
    [listen, reload, loadNow, windowId, tabId],
  );

  // A tab that goes away is closed, or has a new id. The answer of its window tells it for sure. When a
  // tab of the list has a problem, it can be over.
  const wasListed = useRef(isListed);
  const hasProblem = error !== undefined;
  useEffect(() => {
    if (wasListed.current !== isListed && (!isListed || hasProblem)) {
      reload();
    }
    wasListed.current = isListed;
  }, [isListed, hasProblem, reload]);
  return loaded;
}

const loadPreview = () => part(import('./Preview'));
const loadNothing = () => Promise.resolve(undefined);
const never = (): void => undefined;

/** The preview is large, so it loads only when it is shown. */
const usePreview = (isShown: boolean) => useLoaded(isShown ? loadPreview : loadNothing, never);

function usePictures(client: RemoteClient, { windowId, tabId }: OpenTab, listen: Listen) {
  const [pictures] = useState(() => new Pictures((src) => client.picture(windowId, tabId, src)));
  const [pictureTry, setPictureTry] = useState(0);
  useEffect(
    () => () => {
      pictures.dispose();
    },
    [pictures],
  );
  useEffect(
    () =>
      listen(({ kind }) => {
        if (kind === 'connected') {
          pictures.retry();
          setPictureTry((count) => count + 1);
        }
      }),
    [listen, pictures],
  );
  return { pictures, pictureTry };
}

/** The colors come after the text, so the text never waits for them. */
function useLanguage(
  languages: LanguagesModule | undefined,
  name: string | undefined,
  listen: Listen,
) {
  const [state, setState] = useState<{ extension?: Extension; error?: PagePartError }>({});
  const [tries, setTries] = useState(0);
  const hasProblem = state.error !== undefined;

  useEffect(
    () =>
      listen(({ kind }) => {
        if (kind === 'connected' && hasProblem) {
          setTries((count) => count + 1);
        }
      }),
    [listen, hasProblem],
  );

  useEffect(() => {
    if (!languages || name === undefined) {
      return undefined;
    }
    let isOld = false;
    languages.loadLanguage(name).then(
      (extension) => {
        if (!isOld) {
          setState(extension === undefined ? {} : { extension });
        }
      },
      () => {
        if (!isOld) {
          setState({ error: new PagePartError() });
        }
      },
    );
    return () => {
      isOld = true;
    };
  }, [languages, name, tries]);

  const retry = (): void => {
    setTries((count) => count + 1);
  };
  return { ...state, retry };
}

const kindOf = (error: unknown) => (error instanceof RemoteRequestError ? error.error : undefined);

/** The others stay the same with a new try: the tab or its file is not there. */
const canTryAgain = (error: unknown): boolean => {
  const kind = kindOf(error);
  return kind === undefined || kind === 'offline' || kind === 'no-answer';
};

function readerProblem(error: unknown): string {
  switch (kindOf(error)) {
    case 'gone':
      return t('This tab is closed.');
    case 'no-text':
      return t('No text to show');
    case 'not-found':
      return filesProblem(error);
    default:
      return problemText(error);
  }
}
