// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useState } from 'react';

import type { FolderView, WindowView } from '../../remote/types';
import { RemoteRequestError, type RemoteClient } from './client';
import { Icon } from './Icon';
import { Pending, Problem } from './Problem';
import { problemText } from './problems';
import { t } from './strings';
import { useLoaded } from './useLoaded';
import type { Crumb, OpenFolder } from './usePlace';
import type { Listen } from './useRemote';
import { windowNameOf } from './Windows';

const MIN_QUERY = 2;
/** The server refuses longer ones. */
const MAX_QUERY = 200;
const PAUSE_MS = 300;

export interface FileToOpen {
  folder: number;
  path: string;
}

/** The first screen of the files of a window: its folder, or the list when it has several ones. */
export function filesOf(window: WindowView): OpenFolder {
  const name = windowNameOf(window);
  return {
    windowId: window.id,
    windowName: name,
    crumbs: [{ name, path: '', ...(window.folders.length === 1 && { folder: 0 }) }],
  };
}

export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const join = (folder: string, name: string): string => (folder === '' ? name : `${folder}/${name}`);

/** Also for a file that does not open. */
export function filesProblem(error: unknown): string {
  switch (error instanceof RemoteRequestError ? error.error : undefined) {
    case 'gone':
      return t('This window is closed.');
    case 'not-found':
      return t('This file or folder is not there any more.');
    default:
      return problemText(error);
  }
}

/** A new try cannot bring back a closed window or a deleted folder. */
function actionFor(
  error: unknown,
  retry: () => void,
  { onBack, onLeave }: Pick<Shared, 'onBack' | 'onLeave'>,
): { name: string; run: () => void } {
  switch (error instanceof RemoteRequestError ? error.error : undefined) {
    case 'gone':
      return { name: t('Back'), run: onLeave };
    case 'not-found':
      return { name: t('Back'), run: onBack };
    default:
      return { name: t('Try Again'), run: retry };
  }
}

interface Shared {
  client: RemoteClient;
  windowId: string;
  /** One folder up. */
  onBack: () => void;
  /** To the windows. */
  onLeave: () => void;
  onOpen: (file: FileToOpen, from: HTMLElement) => void;
  onSignedOut: () => void;
}

/** The files of a window. It needs a `key` for each folder. */
export function Files(
  props: Pick<Shared, 'client' | 'onOpen' | 'onSignedOut'> & {
    files: OpenFolder;
    windows: WindowView[];
    listen: Listen;
    /** One folder deeper. */
    onEnter: (crumb: Crumb) => void;
    /** Index in the crumbs, -1 leaves the files. */
    onUp: (index: number) => void;
  },
) {
  const { files, windows, listen, onEnter, onUp, ...rest } = props;
  const { windowId, crumbs } = files;
  const [text, setText] = useState('');
  const query = useQuery(text);
  const window = windows.find(({ id }) => id === windowId);
  const current = crumbs.at(-1);
  const shared: Shared = {
    ...rest,
    windowId,
    onBack: () => {
      onUp(crumbs.length - 2);
    },
    onLeave: () => {
      onUp(-1);
    },
  };
  return (
    <>
      <div className="search">
        <Icon name="search" />
        <input
          className="field"
          type="search"
          aria-label={t('Find a File')}
          placeholder={t('Find a File')}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={MAX_QUERY}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      </div>
      {query !== '' ? (
        <Found key={query} {...shared} query={query} folders={window?.folders ?? []} />
      ) : (
        <>
          <nav aria-label={t('Folder')}>
            <ol className="path">
              {crumbs.map(({ name }, index) => (
                <li key={index}>
                  {index < crumbs.length - 1 ? (
                    <button
                      onClick={() => {
                        onUp(index);
                      }}
                    >
                      {name}
                    </button>
                  ) : (
                    <span aria-current="location">{name}</span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
          {current?.folder === undefined ? (
            <Folders folders={window?.folders} onEnter={onEnter} onLeave={shared.onLeave} />
          ) : (
            <Folder
              {...shared}
              folder={current.folder}
              path={current.path}
              listen={listen}
              onEnter={onEnter}
            />
          )}
        </>
      )}
    </>
  );
}

/** The text of the field after a short pause, or "" when it is too short. */
function useQuery(text: string): string {
  const trimmed = text.trim();
  const wanted = trimmed.length >= MIN_QUERY ? trimmed : '';
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(wanted);
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [wanted]);
  return query;
}

function Folders(props: {
  folders: WindowView['folders'] | undefined;
  onEnter: (crumb: Crumb) => void;
  onLeave: () => void;
}) {
  const { folders, onEnter, onLeave } = props;
  if (!folders) {
    return (
      <Problem text={t('This window is closed.')} action={{ name: t('Back'), run: onLeave }} />
    );
  }
  return (
    <ul className="window">
      {folders.map(({ name, path }, folder) => (
        <FileRow
          key={path}
          icon="root-folder"
          name={name}
          isFolder
          onTap={() => {
            onEnter({ name, folder, path: '' });
          }}
        />
      ))}
    </ul>
  );
}

function Folder(props: Shared & FileToOpen & { listen: Listen; onEnter: (crumb: Crumb) => void }) {
  const { client, windowId, folder, path, listen, onEnter, onOpen, onSignedOut } = props;
  const load = useCallback(
    () => client.folder(windowId, folder, path),
    [client, windowId, folder, path],
  );
  const { value, error, reload, retry } = useLoaded(load, onSignedOut);
  // The marks of the open files.
  useEffect(
    () =>
      listen(({ kind }) => {
        if (kind === 'tabs') {
          reload();
        }
      }),
    [listen, reload],
  );
  const problem = error !== undefined && (
    <Problem
      text={filesProblem(error)}
      isBar={value !== undefined}
      action={actionFor(error, retry, props)}
    />
  );
  if (!value) {
    return problem || <Pending>{t('Loading')}</Pending>;
  }
  return (
    <>
      {problem}
      <Entries
        entries={value.entries}
        onTap={({ name, isFolder }, from) => {
          const below = join(path, name);
          if (isFolder) {
            onEnter({ name, folder, path: below });
          } else {
            onOpen({ folder, path: below }, from);
          }
        }}
      />
    </>
  );
}

function Entries(props: {
  entries: FolderView['entries'];
  onTap: (entry: FolderView['entries'][number], from: HTMLElement) => void;
}) {
  const { entries, onTap } = props;
  if (entries.length === 0) {
    return <p className="empty">{t('This folder is empty.')}</p>;
  }
  return (
    <ul className="window">
      {entries.map((entry) => (
        <FileRow
          key={entry.name}
          icon={entry.isFolder ? 'folder' : 'file'}
          name={entry.name}
          isFolder={entry.isFolder}
          isOpen={entry.isOpen}
          onTap={(from) => {
            onTap(entry, from);
          }}
        />
      ))}
    </ul>
  );
}

function Found(props: Shared & { query: string; folders: WindowView['folders'] }) {
  const { client, windowId, query, folders, onOpen, onSignedOut } = props;
  const load = useCallback(() => client.find(windowId, query), [client, windowId, query]);
  const { value, error, retry } = useLoaded(load, onSignedOut);
  if (error !== undefined) {
    return <Problem text={filesProblem(error)} action={actionFor(error, retry, props)} />;
  }
  if (!value) {
    return <Pending>{t('Loading')}</Pending>;
  }
  if (value.length === 0) {
    return (
      <p className="empty" role="status">
        {t('No files found.')}
      </p>
    );
  }
  return (
    <ul className="window">
      {value.map((file) => {
        const name = nameOf(file.path);
        const above = file.path.slice(0, -name.length - 1);
        const root = folders.length > 1 ? (folders[file.folder]?.name ?? '') : '';
        return (
          <FileRow
            key={`${file.folder}/${file.path}`}
            icon="file"
            name={name}
            detail={[root, above].filter((part) => part !== '').join('/')}
            onTap={(from) => {
              onOpen(file, from);
            }}
          />
        );
      })}
    </ul>
  );
}

function FileRow(props: {
  icon: string;
  name: string;
  detail?: string;
  isFolder?: boolean;
  isOpen?: boolean;
  onTap: (from: HTMLElement) => void;
}) {
  const { icon, name, detail = '', isFolder = false, isOpen = false, onTap } = props;
  return (
    <li className="row">
      <button
        className="row-main"
        onClick={(event) => {
          onTap(event.currentTarget);
        }}
      >
        <Icon name={icon} />
        <span className="row-text">
          <span className="cut">{name}</span>
          {detail !== '' && <span className="dim cut">{detail}</span>}
        </span>
        {isOpen && <span className="dim">{t('Open')}</span>}
        {isFolder && <Icon name="chevron-right" />}
      </button>
    </li>
  );
}
