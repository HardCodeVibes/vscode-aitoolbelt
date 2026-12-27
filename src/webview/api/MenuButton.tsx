// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import {
  type ComponentRef,
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { placePopup } from './popup';

export interface MenuItem {
  key: string;
  label: string;
  detail?: string;
  onChoose: () => void;
}

interface Props {
  label: string;
  icon: string;
  disabled?: boolean;
  /** A group without a label has no heading. */
  groups: { label?: string; items: MenuItem[] }[];
  onOpen?: () => void;
}

export function MenuButton({ label, icon, disabled = false, groups, onOpen }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const button = useRef<ComponentRef<typeof VscodeButton>>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!isOpen || !menu.current || !button.current) {
      return undefined;
    }
    const popup = menu.current;
    const anchor = button.current;
    const place = (): void => {
      placePopup(popup, anchor);
    };
    place();
    itemsOf(popup)[0]?.focus();
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
    };
  }, [isOpen]);

  // The items can come while the menu is open.
  const count = groups.reduce((sum, { items }) => sum + items.length, 0);
  useLayoutEffect(() => {
    if (menu.current && button.current) {
      placePopup(menu.current, button.current);
    }
  }, [count]);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const onPointerDown = ({ target }: Event): void => {
      if (!(
        target instanceof Node &&
        (menu.current?.contains(target) || button.current?.contains(target))
      )) {
        setIsOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [isOpen]);

  const close = (): void => {
    setIsOpen(false);
    button.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const items = itemsOf(event.currentTarget);
    const index = items.findIndex((item) => item === document.activeElement);
    const next = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      items[next]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      close();
    } else if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      // The key that opened the menu is still down.
      event.preventDefault();
    }
  };

  return (
    <>
      <VscodeButton
        ref={button}
        secondary
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        // The text is hidden when there is little space.
        aria-label={label}
        title={label}
        onClick={() => {
          if (!isOpen) {
            onOpen?.();
          }
          setIsOpen(!isOpen);
        }}
      >
        <i className={'codicon codicon-' + icon} aria-hidden="true" />
        <span className="menu-label">{label}</span>
        <i className="codicon codicon-chevron-down" aria-hidden="true" />
      </VscodeButton>
      {isOpen && (
        <div ref={menu} className="popup menu" role="menu" aria-label={label} onKeyDown={onKeyDown}>
          {groups.map((group, index) => (
            <div
              key={group.label ?? index}
              className="menu-group"
              {...(group.label === undefined ? {} : { role: 'group', 'aria-label': group.label })}
            >
              {group.label !== undefined && (
                <div className="menu-heading" aria-hidden="true">
                  {group.label}
                </div>
              )}
              {group.items.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => {
                    close();
                    item.onChoose();
                  }}
                >
                  <span>{item.label}</span>
                  {item.detail !== undefined && <code>{item.detail}</code>}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

const itemsOf = (menu: HTMLElement): HTMLElement[] => [
  ...menu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
];
