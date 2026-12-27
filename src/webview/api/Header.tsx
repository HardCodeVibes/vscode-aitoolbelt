// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { type FocusEvent, useId, useRef, useState } from 'react';

import { stopStepKeys } from '../board/selectKeys';
import { t } from '../strings';
import { Detail } from './Detail';
import type { MessageOf } from './viewState';

/** No address: they have no spaces. */
const OTHER = ' other';

type Api = MessageOf<'api'>;

interface Props {
  api: Api;
  onServer: (url: string) => void;
  onEnvironment: (name: string) => void;
}

export type Mode = 'requests' | 'workflows';

interface HeaderProps extends Props {
  mode: Mode;
  onMode: (mode: Mode) => void;
}

export function Header({ api, mode, onMode, onServer, onEnvironment }: HeaderProps) {
  const { info, trusted, stale } = api;
  return (
    <>
      <header className="top">
        <span className="title">
          <i className="codicon codicon-globe" aria-hidden="true" />
          <h1 title={info.title}>{info.title}</h1>
          <span className="dim version">
            {[info.version, info.spec].filter(Boolean).join(' · ')}
          </span>
        </span>
        <nav className="segments" aria-label={t('Requests or workflows')}>
          {(['requests', 'workflows'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => {
                onMode(value);
              }}
            >
              {value === 'requests' ? t('Requests') : t('Workflows')}
            </button>
          ))}
        </nav>
        <span className="choices">
          <ServerChoice api={api} onServer={onServer} />
          {api.environments.names.some((name) => name !== '') && (
            <EnvironmentChoice api={api} onEnvironment={onEnvironment} />
          )}
        </span>
      </header>
      {!trusted && <p className="note">{t('Trust this folder to send requests.')}</p>}
      {stale && (
        <div className="note is-error">
          <p>{t('The file has an error. The list shows the last version that could be read.')}</p>
          <Detail {...stale} />
        </div>
      )}
    </>
  );
}

/** A choice counts at once, until the extension says what is true. */
function useChoice(api: Api, value: string | undefined) {
  const [choice, setChoice] = useState<{ api: Api; value: string }>();
  return [
    choice?.api === api ? choice.value : value,
    (next: string) => {
      setChoice({ api, value: next });
    },
  ] as const;
}

const focusNew = (element: HTMLElement | null): void => {
  element?.focus();
};

function ServerChoice({ api, onServer }: Omit<Props, 'onEnvironment'>) {
  const id = useId();
  const { servers } = api.info;
  const [server, setServer] = useChoice(api, api.server);
  const [mode, setMode] = useState<'list' | 'typing' | 'back'>('list');
  const isLeft = useRef(false);

  const choose = (url: string): void => {
    setServer(url);
    // The first server follows the file.
    onServer(url === servers[0]?.url ? '' : url);
  };
  const leave = (next: 'list' | 'back', text: string): void => {
    // The field also loses the focus when it goes away.
    if (!isLeft.current) {
      isLeft.current = true;
      setMode(next);
      if (text !== '') {
        choose(text);
      }
    }
  };

  const remote = api.remote
    ? t('Requests start on the remote machine. localhost is that machine.')
    : undefined;
  const known = servers.some(({ url }) => url === server);
  return (
    <span className="choice">
      <label htmlFor={id}>{t('Server')}</label>
      {mode === 'typing' ? (
        <input
          id={id}
          ref={focusNew}
          type="text"
          aria-label={t('Address of the server')}
          placeholder="https://"
          defaultValue={known ? '' : server}
          spellCheck={false}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              leave('back', event.currentTarget.value.trim());
            } else if (event.key === 'Escape') {
              leave('back', '');
            }
          }}
          onBlur={(event: FocusEvent<HTMLInputElement>) => {
            // Not when only the window loses the focus.
            if (document.activeElement !== event.currentTarget) {
              leave('list', event.currentTarget.value.trim());
            }
          }}
        />
      ) : (
        <select
          id={id}
          ref={mode === 'back' ? focusNew : null}
          value={server}
          title={[server, remote].filter(Boolean).join('\n')}
          aria-describedby={remote === undefined ? undefined : id + '-remote'}
          onKeyDown={stopStepKeys}
          onChange={({ target }) => {
            if (target.value === OTHER) {
              isLeft.current = false;
              setMode('typing');
            } else {
              choose(target.value);
            }
          }}
        >
          {!known && <option value={server}>{server === '' ? t('Not set') : server}</option>}
          {servers.map(({ url, description }, index) => (
            <option key={index} value={url}>
              {description === undefined || description === ''
                ? url
                : url + ' (' + description + ')'}
            </option>
          ))}
          <option value={OTHER}>{t('Other...')}</option>
        </select>
      )}
      {remote !== undefined && (
        <span id={id + '-remote'} className="sr-only">
          {remote}
        </span>
      )}
    </span>
  );
}

function EnvironmentChoice({ api, onEnvironment }: Omit<Props, 'onServer'>) {
  const id = useId();
  const { names, selected } = api.environments;
  const [name, setName] = useChoice(api, selected);
  const all = name === undefined || names.includes(name) ? names : [...names, name];
  return (
    <span className="choice">
      <label htmlFor={id}>{t('Environment')}</label>
      <select
        id={id}
        value={name === undefined ? OTHER : name}
        onKeyDown={stopStepKeys}
        onChange={({ target }) => {
          setName(target.value);
          onEnvironment(target.value);
        }}
      >
        {name === undefined && (
          <option value={OTHER} disabled>
            {t('Choose...')}
          </option>
        )}
        {all.map((item) => (
          <option key={item} value={item}>
            {item === '' ? t('Default') : item}
          </option>
        ))}
      </select>
    </span>
  );
}
