// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { MouseEvent } from 'react';

import type { ArchiveString } from '../../archives/protocol';
import type { Mark, Row } from '../../archives/types';
import { t } from '../strings';
import { fileIcon, formatSize, formatTime, visibleText } from './format';

const MARK_TEXTS: Readonly<Record<NonNullable<Mark>, ArchiveString>> = {
  A: 'Added',
  M: 'Changed',
  D: 'Deleted',
  contains: 'Contains changes',
};

export interface ArchiveRowProps {
  row: Row;
  /** Place in the list, from 0. */
  place: number;
  top: number;
  selected: boolean;
  /** The one row in the tab order. */
  active: boolean;
  write: boolean;
  /** Search results show their folder. */
  showFolder: boolean;
  onSelect: (event: MouseEvent) => void;
  /** An action of this row was used. */
  onActivate: () => void;
  onOpen: () => void;
  onExtract: () => void;
  onDelete: () => void;
  onRestore: () => void;
}

/** One file or folder in the list. */
export function ArchiveRow(props: ArchiveRowProps) {
  const { row, active } = props;
  const name = visibleText(row.name);
  const folder = props.showFolder ? visibleText(row.parent) : '';
  const mark = row.mark === undefined ? '' : t(MARK_TEXTS[row.mark]);
  const size = row.folder ? '' : formatSize(row.size);
  const modified = formatTime(row.modified);
  const kind = row.folder
    ? t('Folder')
    : row.link === undefined
      ? ''
      : row.link === ''
        ? t('Link')
        : t('Link to {0}', visibleText(row.link));

  const action = (label: ArchiveString, icon: string, run: () => void) => (
    <button
      type="button"
      className="icon-button"
      tabIndex={active ? 0 : -1}
      title={t(label)}
      aria-label={t(label)}
      onClick={run}
    >
      <span className={`codicon codicon-${icon}`} aria-hidden="true" />
    </button>
  );
  const stop = (event: MouseEvent): void => {
    event.stopPropagation();
  };

  return (
    <div
      className={`row mark-${row.mark ?? 'none'}${props.selected ? ' selected' : ''}`}
      role="row"
      aria-rowindex={props.place + 2}
      aria-selected={props.selected}
      aria-label={[name, folder, kind, mark, size, modified]
        .filter((text) => text !== '')
        .join(', ')}
      tabIndex={active ? 0 : -1}
      style={{ top: props.top }}
      onClick={props.onSelect}
      onDoubleClick={props.onOpen}
    >
      <span className="name" role="gridcell">
        <span className={`codicon codicon-${fileIcon(row)}`} aria-hidden="true" />
        {/* Always left to right, so that the ending of a name stays at the end. */}
        <span
          className="label"
          dir="ltr"
          title={row.link === undefined ? name : `${name}\n${kind}`}
        >
          {name}
        </span>
        {folder !== '' && (
          <span className="parent" dir="ltr" title={folder}>
            {folder}
          </span>
        )}
      </span>
      <span className="badge" role="gridcell" title={mark}>
        {row.mark === 'contains' ? (
          <span className="codicon codicon-circle-filled" aria-hidden="true" />
        ) : (
          row.mark
        )}
      </span>
      <span className="meta number" role="gridcell">
        {size}
      </span>
      <span className="meta modified" role="gridcell">
        {modified}
      </span>
      <span
        className="actions"
        role="gridcell"
        onClick={(event) => {
          stop(event);
          props.onActivate();
        }}
        onDoubleClick={stop}
      >
        {row.mark !== 'D' && action('Extract', 'desktop-download', props.onExtract)}
        {props.write && row.mark !== 'D' && action('Delete', 'trash', props.onDelete)}
        {props.write && row.mark === 'D' && action('Restore', 'discard', props.onRestore)}
      </span>
    </div>
  );
}
