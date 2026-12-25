// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton, VscodeIcon, VscodeTextfield } from '@vscode-elements/react-elements';
import { useMemo, useRef, useState } from 'react';

import {
  MAX_SEARCH_LENGTH,
  READ_ONLY_TEXTS,
  type ArchiveFromWebview,
  type ReadyArchiveView,
} from '../../archives/protocol';
import type { Row } from '../../archives/types';
import { t } from '../strings';
import { AddMenu } from './AddMenu';
import { ArchiveList, type ArchiveListHandle } from './ArchiveList';
import { formatSize, parentOf, visibleLines, visibleText } from './format';
import { startList, updateList, type ListState } from './selection';

/** Parts of the path bar behind the archive name. An archive can have thousands of levels. */
const MAX_PATH_PARTS = 8;

export interface ArchiveBrowserProps {
  view: ReadyArchiveView;
  /** The text in the search field. It can be newer than `view.search`. */
  search: string;
  /** The last message was refused, because it was too large. */
  tooLarge: boolean;
  onSearch: (text: string) => void;
  onOpenFolder: (path: string) => void;
  send: (message: ArchiveFromWebview) => void;
}

/** An open archive: toolbar, path bar, list and totals. */
export function ArchiveBrowser(props: ArchiveBrowserProps) {
  const { view, send, onOpenFolder } = props;
  const [state, setState] = useState<ListState>(() => startList(view));
  let list = state;
  if (state.view !== view) {
    list = updateList(state, view);
    setState(list);
  }
  const listElement = useRef<ArchiveListHandle>(null);
  const selected = useMemo(
    () => (list.selected.size === 0 ? [] : view.rows.filter(({ path }) => list.selected.has(path))),
    [list.selected, view.rows],
  );
  const usable = selected.filter((row) => row.mark !== 'D');
  const paths = usable.map((row) => row.path);

  const deleteRows = (rows: readonly Row[]): void => {
    const found = rows.filter((row) => row.mark !== 'D').map((row) => row.path);
    if (found.length > 0) {
      send({ type: 'delete', paths: found });
    }
  };
  const openRow = (row: Row): void => {
    if (row.folder) {
      onOpenFolder(row.path);
    } else if (row.mark !== 'D') {
      send({ type: 'openFile', path: row.path });
    }
  };

  const reason = view.readOnlyReason && t(READ_ONLY_TEXTS[view.readOnlyReason], view.typeLabel);
  const writeTitle =
    view.readOnlyReason === 'format' ? t('7-Zip cannot write {0} files.', view.typeLabel) : reason;
  const onlyDeleted = selected.length > 0 && usable.length === 0;
  const extractText =
    selected.length === 0
      ? t('Extract All...')
      : usable.length === 1
        ? t('Extract 1 Item...')
        : t('Extract {0} Items...', usable.length);
  const totals = [
    view.typeLabel,
    view.fileCount === 1 ? t('1 file') : t('{0} files', view.fileCount),
    formatSize(view.totalSize),
    ...(selected.length === 0 ? [] : [t('{0} selected', selected.length)]),
  ];

  return (
    <main className="archive-app">
      <header className="toolbar">
        <VscodeTextfield
          className="search"
          type="search"
          label={t('Search files')}
          placeholder={t('Search files')}
          maxLength={MAX_SEARCH_LENGTH}
          value={props.search}
          onInput={(event) => {
            props.onSearch((event.target as HTMLInputElement).value);
          }}
        >
          <VscodeIcon slot="content-before" name="search" />
        </VscodeTextfield>
        {view.write && (
          <AddMenu
            onAdd={(type) => {
              send({ type });
            }}
          />
        )}
        {view.write && usable.length > 0 && (
          <VscodeButton
            className="delete"
            secondary
            title={t('Delete')}
            onClick={() => {
              // This button goes away with the selection.
              listElement.current?.focus();
              deleteRows(usable);
            }}
          >
            <span className="codicon codicon-trash" aria-hidden="true" />{' '}
            <span className="text">{t('Delete')}</span>
          </VscodeButton>
        )}
        {/* A disabled vscode-button gets no mouse events, so the title is around it. */}
        <span title={onlyDeleted ? t('Deleted items cannot be extracted.') : extractText}>
          <VscodeButton
            className="extract"
            secondary
            disabled={onlyDeleted}
            onClick={() => {
              send({ type: 'extract', paths });
            }}
          >
            <span className="codicon codicon-desktop-download" aria-hidden="true" />{' '}
            <span className="text">{extractText}</span>
          </VscodeButton>
        </span>
        <div className="mode" role="group" aria-label={t('Mode')}>
          <button
            type="button"
            aria-pressed={!view.write}
            title={t('Read-only')}
            onClick={() => {
              if (view.write) {
                send({ type: 'setWrite', write: false });
              }
            }}
          >
            <span className="codicon codicon-lock" aria-hidden="true" />
            <span className="text">{t('Read-only')}</span>
          </button>
          <button
            type="button"
            className="write"
            aria-pressed={view.write}
            disabled={reason !== undefined}
            title={writeTitle ?? t('Add and delete files')}
            onClick={() => {
              if (!view.write) {
                send({ type: 'setWrite', write: true });
              }
            }}
          >
            <span className="codicon codicon-edit" aria-hidden="true" />
            <span className="text">{t('Write')}</span>
          </button>
        </div>
      </header>

      {props.tooLarge && (
        <p className="note" role="alert">
          <span className="codicon codicon-warning" aria-hidden="true" />
          {t('You selected too many items, or a name is too long. Select fewer items.')}
        </p>
      )}
      {[view.note, reason].map(
        (text) =>
          text !== undefined && (
            <p key={text} className="note" role="status">
              <span className="codicon codicon-info" aria-hidden="true" />
              <span>{visibleLines(text)}</span>
            </p>
          ),
      )}

      {view.search === '' && (
        <PathBar fileName={view.fileName} folder={view.folder} onOpenFolder={onOpenFolder} />
      )}

      <ArchiveList
        ref={listElement}
        list={list}
        onChange={setState}
        onOpen={openRow}
        onUp={() => {
          if (view.folder !== '' && view.search === '') {
            onOpenFolder(parentOf(view.folder));
          }
        }}
        onExtract={(row) => {
          send({ type: 'extract', paths: [row.path] });
        }}
        onDelete={deleteRows}
        onRestore={(row) => {
          send({ type: 'restore', paths: [row.path] });
        }}
      />

      <footer className="totals">
        <span>{totals.join(' · ')}</span>
        {view.changeCount > 0 && (
          <span className="changes">
            {view.changeCount === 1
              ? t('1 unsaved change')
              : t('{0} unsaved changes', view.changeCount)}
          </span>
        )}
      </footer>
    </main>
  );
}

function PathBar(props: {
  fileName: string;
  folder: string;
  onOpenFolder: (path: string) => void;
}) {
  const folders: string[] = [];
  let path = props.folder;
  while (path !== '' && folders.length < MAX_PATH_PARTS) {
    folders.unshift(path);
    path = parentOf(path);
  }
  const part = (target: string, text: string, title = text) => (
    <button
      type="button"
      dir="ltr"
      title={visibleText(title)}
      aria-current={target === props.folder ? 'location' : undefined}
      onClick={() => {
        props.onOpenFolder(target);
      }}
    >
      {visibleText(text)}
    </button>
  );
  const arrow = <span className="codicon codicon-chevron-right" aria-hidden="true" />;
  return (
    <nav className="path-bar" aria-label={t('Folder path')}>
      {part('', props.fileName)}
      {path !== '' && (
        <span className="path-part">
          {arrow}
          {part(path, '...', path)}
        </span>
      )}
      {folders.map((folder) => {
        const parent = parentOf(folder);
        return (
          <span key={folder} className="path-part">
            {arrow}
            {part(folder, parent === '' ? folder : folder.slice(parent.length + 1))}
          </span>
        );
      })}
    </nav>
  );
}
