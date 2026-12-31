// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { ReactNode } from 'react';

import type { TabView, WindowView } from '../../remote/types';
import { Icon } from './Icon';
import { t } from './strings';
import { isSameTab, type OpenTab } from './usePlace';

const ICONS: Record<TabView['icon'], string> = {
  code: 'file-code',
  text: 'file',
  terminal: 'terminal',
  other: 'preview',
};

export const windowNameOf = ({ name }: WindowView): string => name ?? t('No folder');

interface TabActions {
  onOpen: (window: WindowView, tab: TabView) => void;
  onClose: (window: WindowView, tab: TabView) => void;
}

interface WindowActions extends TabActions {
  onFiles: (window: WindowView) => void;
}

/** Attributes of the buttons that get the focus back. */
export const rowSelector = ({ windowId, tabId }: Pick<OpenTab, 'windowId' | 'tabId'>): string =>
  `[data-tab="${CSS.escape(`${windowId}/${tabId}`)}"]`;
export const filesSelector = (windowId: string): string => `[data-files="${CSS.escape(windowId)}"]`;

export function Windows(
  props: WindowActions & { windows: WindowView[]; openTab: OpenTab | undefined },
) {
  const { windows, ...rest } = props;
  if (windows.length === 0) {
    return <p className="empty">{t('No windows are open. Open VS Code on your computer.')}</p>;
  }
  return windows.map((window) => <WindowCard key={window.id} window={window} {...rest} />);
}

/** The card of a window. */
export function WindowSection(props: {
  window: WindowView;
  /** Below the name. */
  detail: string | undefined;
  /** At the end of the head. */
  action?: ReactNode;
  children: ReactNode;
}) {
  const { window, detail, action, children } = props;
  const name = windowNameOf(window);
  return (
    <section className="window" aria-label={name}>
      <div className="window-head">
        <div className="window-name">
          <h2>{name}</h2>
          {detail && <div className="dim cut">{detail}</div>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function WindowCard(props: WindowActions & { window: WindowView; openTab: OpenTab | undefined }) {
  const { window, openTab, onOpen, onClose, onFiles } = props;
  const { folders, groups } = window;
  const name = windowNameOf(window);
  const [folder] = folders;
  const place = folders.length === 1 ? folder?.path : folders.map((item) => item.name).join(', ');
  return (
    <WindowSection
      window={window}
      detail={place}
      action={
        folders.length > 0 && (
          <button
            className="icon-button"
            aria-label={t('Files of {0}', name)}
            data-files={window.id}
            onClick={() => {
              onFiles(window);
            }}
          >
            <Icon name="folder" />
          </button>
        )
      }
    >
      {groups.map((tabs, index) => (
        // A group has no id. Its tabs have one.
        <ul
          key={index}
          className="group"
          {...(groups.length > 1 && { 'aria-label': t('Group {0}', index + 1) })}
        >
          {tabs.map((tab) => (
            <TabRow
              key={tab.id}
              tab={tab}
              rowKey={`${window.id}/${tab.id}`}
              isOpen={isSameTab(openTab, { windowId: window.id, tabId: tab.id })}
              onOpen={() => {
                onOpen(window, tab);
              }}
              onClose={() => {
                onClose(window, tab);
              }}
            />
          ))}
        </ul>
      ))}
    </WindowSection>
  );
}

function detailOf({ hasText, icon, close, description }: TabView): string | undefined {
  if (!hasText) {
    return icon === 'terminal' ? t('Terminal, no text to show') : t('No text to show');
  }
  return close === 'untitled' ? t('Not saved to a file') : description;
}

function TabRow(props: {
  tab: TabView;
  rowKey: string;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { tab, rowKey, isOpen, onOpen, onClose } = props;
  const { label, hasText, isActive, isUnsaved } = tab;
  const detail = detailOf(tab);
  const content = (
    <>
      <Icon name={ICONS[tab.icon]} />
      <span className="row-text">
        <span className={isActive ? 'cut is-active' : 'cut'}>{label}</span>
        {detail && <span className="dim cut">{detail}</span>}
      </span>
    </>
  );
  return (
    <li className={isOpen ? 'row is-open' : 'row'}>
      {hasText ? (
        <button className="row-main" data-tab={rowKey} onClick={onOpen}>
          {content}
        </button>
      ) : (
        <div className="row-main is-off">{content}</div>
      )}
      {isUnsaved && <span className="dot" role="img" aria-label={t('Unsaved')} />}
      <button className="icon-button" aria-label={t('Close {0}', label)} onClick={onClose}>
        <Icon name="close" />
      </button>
    </li>
  );
}
