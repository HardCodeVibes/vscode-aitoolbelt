// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { drawDiagram } from './diagrams';
import { Icon } from './Icon';
import { Problem } from './Problem';
import { problemText } from './problems';
import { t } from './strings';

const DARK = '(prefers-color-scheme: dark)';
const ZOOM_STEP = 1.25;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 5;
/** The space on the left and the right of the diagram together. */
const SHEET_PADDING = 32;

type Shown = { url: string; width: number } | { problem: string } | { hasFailed: true };

function onDarkChange(listener: () => void): () => void {
  const query = matchMedia(DARK);
  query.addEventListener('change', listener);
  return () => {
    query.removeEventListener('change', listener);
  };
}
const isDarkNow = (): boolean => matchMedia(DARK).matches;

/**
 * The diagram is only ever an `<img>`: scripts, links and files from outside do not work in it. The last
 * one stays until the next one is there.
 */
function useDiagram(text: string): { shown: Shown | undefined; retry: () => void } {
  const isDark = useSyncExternalStore(onDarkChange, isDarkNow);
  const [shown, setShown] = useState<Shown>();
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let isOld = false;
    let url: string | undefined;
    drawDiagram(text, isDark).then(
      (drawn) => {
        if (isOld) {
          return;
        }
        if ('problem' in drawn) {
          setShown(drawn);
        } else {
          url = URL.createObjectURL(new Blob([drawn.svg], { type: 'image/svg+xml' }));
          setShown({ url, width: drawn.width });
        }
      },
      () => {
        if (!isOld) {
          setShown({ hasFailed: true });
        }
      },
    );
    return () => {
      isOld = true;
      if (url !== undefined) {
        URL.revokeObjectURL(url);
      }
    };
  }, [text, isDark, tries]);

  const retry = (): void => {
    setTries((count) => count + 1);
  };
  return { shown, retry };
}

function LoadProblem({ retry }: { retry: () => void }) {
  return (
    <Problem isBar text={problemText(undefined)} action={{ name: t('Try Again'), run: retry }} />
  );
}

/** In the text. */
export function DiagramView({ text, onOpen }: { text: string; onOpen: () => void }) {
  const { shown, retry } = useDiagram(text);
  if (shown && 'url' in shown) {
    return (
      <button className="diagram" aria-label={t('Open Diagram')} onClick={onOpen}>
        <img src={shown.url} width={shown.width} alt={t('Diagram')} />
        <Icon name="screen-full" />
      </button>
    );
  }
  return (
    <div className="diagram">
      {shown && 'problem' in shown && <p>{shown.problem}</p>}
      {shown && 'hasFailed' in shown && <LoadProblem retry={retry} />}
      <pre tabIndex={0}>
        <code>{text}</code>
      </pre>
    </div>
  );
}

/** On the full screen. It scrolls in both directions. */
export function DiagramSheet({ text, onClose }: { text: string; onClose: () => void }) {
  const { shown, retry } = useDiagram(text);
  const [zoom, setZoom] = useState(1);
  const sheet = useRef<HTMLDivElement>(null);

  useEffect(() => {
    sheet.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const zoomBy = (factor: number): void => {
    setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * factor)));
  };
  // Never smaller than drawn, so the text can be read. A small one grows, but not over the screen.
  const widthOf = (drawn: number): number =>
    Math.max(drawn, Math.min(drawn * 2, window.innerWidth - SHEET_PADDING)) * zoom;
  return (
    <div
      className="full"
      role="dialog"
      aria-modal="true"
      aria-label={t('Diagram')}
      tabIndex={-1}
      ref={sheet}
    >
      <header className="top">
        <div className="reader-name">
          <h2>{t('Diagram')}</h2>
        </div>
        <button className="icon-button" aria-label={t('Close')} onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <div className="full-area">
        {shown && 'url' in shown && (
          <img src={shown.url} style={{ width: widthOf(shown.width) }} alt={t('Diagram')} />
        )}
        {shown && 'problem' in shown && <p>{shown.problem}</p>}
        {shown && 'hasFailed' in shown && <LoadProblem retry={retry} />}
      </div>
      <div className="tools is-centered">
        <button
          className="icon-button"
          aria-label={t('Smaller')}
          onClick={() => {
            zoomBy(1 / ZOOM_STEP);
          }}
        >
          <Icon name="zoom-out" />
        </button>
        <button
          className="icon-button"
          aria-label={t('Larger')}
          onClick={() => {
            zoomBy(ZOOM_STEP);
          }}
        >
          <Icon name="zoom-in" />
        </button>
      </div>
    </div>
  );
}
