// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import {
  type FocusEvent,
  type KeyboardEvent,
  memo,
  type MouseEvent,
  type Ref,
  type RefObject,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { ApiEndpoint, ApiInfo } from '../../api/types';
import { t } from '../strings';
import { countText, groupsOf } from './endpointSearch';
import { placePopup } from './popup';

const LIST_HEIGHT = 440;
const PAGE = 10;
/** Longer than a slow double-click (500 ms): its second click must not hit what is below the list. */
const CLOSE_DELAY_MS = 600;

export interface EndpointBarHandle {
  open(): void;
}

interface Props {
  info: ApiInfo;
  endpointId: string | undefined;
  isDetailsOpen: boolean;
  /** A click may replace the text of the request. */
  canReplace: () => boolean;
  onSelect: (id: string) => void;
  onFill: (id: string) => void;
  /** Ctrl+Enter or Cmd+Enter right after a click filled this endpoint. */
  onSubmit: (id: string) => void;
  onToggleDetails: () => void;
  ref?: Ref<EndpointBarHandle>;
}

export function Method({ method }: { method: string }) {
  return (
    <span className={'method is-' + method.toLowerCase()} title={method}>
      {method}
    </span>
  );
}

export function EndpointBar(props: Props) {
  const { info, endpointId, isDetailsOpen, onToggleDetails, ref } = props;
  const [isOpen, setIsOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element>(null);
  const endpoint = info.endpoints.find(({ id }) => id === endpointId);

  const open = (): void => {
    if (!isOpen) {
      opener.current = document.activeElement;
      setIsOpen(true);
    }
  };
  useImperativeHandle(ref, () => ({ open }));

  const close = (hasFocusBack: boolean): void => {
    setIsOpen(false);
    if (hasFocusBack) {
      const last = opener.current;
      const target = last instanceof HTMLElement && last.isConnected && last !== document.body;
      (target ? last : button.current)?.focus();
    }
  };

  return (
    <div className="endpoint-bar">
      <button
        ref={button}
        type="button"
        className="endpoint-button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={() => {
          if (isOpen) {
            close(true);
          } else {
            open();
          }
        }}
      >
        <i className="codicon codicon-search" aria-hidden="true" />
        {endpoint ? (
          <>
            <Method method={endpoint.method} />
            <span className="endpoint-text">
              <span className="path">{endpoint.path}</span>{' '}
              <span className="dim">{endpoint.title}</span>
            </span>
          </>
        ) : (
          <span className="endpoint-text dim">{t('Search endpoints')}</span>
        )}{' '}
        <span className="dim">
          {info.endpoints.length === 0 ? t('{0} endpoints', 0) : countText(info.endpoints.length)}
        </span>
        <i className="codicon codicon-chevron-down" aria-hidden="true" />
      </button>
      {isOpen && <EndpointList {...props} button={button} onClose={close} />}
      <button
        type="button"
        className="icon-button"
        title={t('Show Details')}
        aria-label={t('Show Details')}
        aria-expanded={isDetailsOpen}
        disabled={!endpoint}
        onClick={onToggleDetails}
      >
        <i className="codicon codicon-info" aria-hidden="true" />
      </button>
    </div>
  );
}

interface ListProps extends Props {
  button: RefObject<HTMLButtonElement | null>;
  onClose: (hasFocusBack: boolean) => void;
}

function EndpointList(props: ListProps) {
  const { info, endpointId, button, canReplace, onSelect, onFill, onSubmit, onClose } = props;
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  /** The endpoint of the last click: it is filled, and the list closes soon. */
  const closing = useRef<{ id: string; timer: ReturnType<typeof setTimeout> }>(undefined);
  const [query, setQuery] = useState('');
  const shownQuery = useDeferredValue(query);
  const groups = useMemo(() => groupsOf(info.endpoints, shownQuery), [info, shownQuery]);
  const rows = useMemo(() => groups.flatMap(({ items }) => items), [groups]);
  const [chosen, setActive] = useState(() => rows.findIndex((row) => row.id === endpointId));
  const active = Math.min(Math.max(chosen, 0), rows.length - 1);

  useLayoutEffect(() => {
    const place = (): void => {
      if (popup.current && button.current) {
        placePopup(popup.current, button.current, { maxHeight: LIST_HEIGHT, hasAnchorWidth: true });
      }
    };
    place();
    search.current?.focus();
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      clearTimeout(closing.current?.timer);
    };
  }, [button]);

  useLayoutEffect(() => {
    document.getElementById(rowId(id, active))?.scrollIntoView({ block: 'nearest' });
  }, [id, active, rows]);

  const onOutside = useEffectEvent(({ target }: Event) => {
    const isInside =
      target instanceof Node &&
      (popup.current?.contains(target) === true || button.current?.contains(target) === true);
    if (!isInside) {
      onClose(false);
    }
  });
  useEffect(() => {
    const listener = (event: Event): void => {
      onOutside(event);
    };
    document.addEventListener('pointerdown', listener);
    return () => {
      document.removeEventListener('pointerdown', listener);
    };
  }, []);

  const fillAndClose = (row: ApiEndpoint | undefined): void => {
    if (row) {
      if (row.id !== closing.current?.id) {
        onFill(row.id);
      }
      onClose(true);
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    const { length } = rows;
    const next = {
      ArrowDown: (active + 1) % length,
      ArrowUp: (active - 1 + length) % length,
      PageDown: Math.min(active + PAGE, length - 1),
      PageUp: Math.max(active - PAGE, 0),
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      if (length > 0) {
        setActive(next);
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) {
        return;
      }
      if (closing.current && (event.ctrlKey || event.metaKey)) {
        onClose(true);
        onSubmit(closing.current.id);
      } else {
        fillAndClose(rows[active]);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose(true);
    }
  };

  const rowOf = ({ target }: MouseEvent): number =>
    target instanceof Element
      ? Number(target.closest<HTMLElement>('[data-row]')?.dataset['row'] ?? -1)
      : -1;

  const onClick = (event: MouseEvent): void => {
    const index = rowOf(event);
    const row = rows[index];
    const isClosing = closing.current !== undefined;
    if (!row || row.id === closing.current?.id || (event.detail > 1 && !isClosing)) {
      return;
    }
    setActive(index);
    onSelect(row.id);
    // After the first click, the text is the one of an endpoint, or it will be.
    if (isClosing || canReplace()) {
      onFill(row.id);
      clearTimeout(closing.current?.timer);
      const timer = setTimeout(() => {
        onClose(true);
      }, CLOSE_DELAY_MS);
      closing.current = { id: row.id, timer };
    }
  };

  const onDoubleClick = (event: MouseEvent): void => {
    fillAndClose(rows[rowOf(event)]);
  };

  let index = 0;
  return (
    <div
      ref={popup}
      className="popup endpoint-list"
      role="dialog"
      aria-label={t('Endpoints')}
      onBlur={({ relatedTarget }: FocusEvent) => {
        if (
          relatedTarget instanceof Node &&
          popup.current?.contains(relatedTarget) === false &&
          relatedTarget !== button.current
        ) {
          onClose(false);
        }
      }}
    >
      <div className="search-row">
        <i className="codicon codicon-search" aria-hidden="true" />
        <input
          ref={search}
          type="text"
          role="combobox"
          aria-label={t('Search endpoints')}
          placeholder={t('Search endpoints')}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={id}
          aria-activedescendant={rows.length > 0 ? rowId(id, active) : undefined}
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <span className="dim" role="status">
          {countText(new Set(rows).size)}
        </span>
      </div>
      <div
        className="endpoint-rows"
        // The focus stays in the search.
        onMouseDown={(event) => {
          event.preventDefault();
        }}
      >
        <div
          id={id}
          role="listbox"
          aria-label={t('Endpoints')}
          onClick={onClick}
          onDoubleClick={onDoubleClick}
        >
          {groups.map(({ tag, items }) => (
            <div key={tag} role="group" aria-label={tag}>
              <div className="tag" aria-hidden="true">
                {tag}
              </div>
              {items.map((item) => {
                const row = index++;
                return (
                  <EndpointRow
                    key={item.id}
                    id={rowId(id, row)}
                    index={row}
                    endpoint={item}
                    isActive={row === active}
                  />
                );
              })}
            </div>
          ))}
        </div>
        {info.problems.length > 0 && (
          <div className="note">
            <p>{t('Some endpoints are not in the list.')}</p>
            <ul>
              {info.problems.map((problem, key) => (
                <li key={key}>{problem}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <p className="hint">{t('Double-click or press Enter to fill the request.')}</p>
    </div>
  );
}

const rowId = (id: string, index: number): string => id + '-' + String(index);

interface RowProps {
  id: string;
  index: number;
  endpoint: ApiEndpoint;
  isActive: boolean;
}

const EndpointRow = memo(function EndpointRow({ id, index, endpoint, isActive }: RowProps) {
  const { method, path, title, deprecated } = endpoint;
  return (
    <div
      id={id}
      role="option"
      aria-selected={isActive}
      className="endpoint-row"
      data-row={index}
      title={path + (title === '' ? '' : '\n' + title)}
    >
      <Method method={method} />
      <span className="path">{path}</span>
      <span className="row-title">{title}</span>
      {deprecated && <span className="chip">{t('Deprecated')}</span>}
    </div>
  );
});
