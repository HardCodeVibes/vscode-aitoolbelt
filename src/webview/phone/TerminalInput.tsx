// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { cleanForPaste, startsShellMode } from '../../prompts/cleanText';
import type { RemoteString } from '../../remote/protocol';
import {
  MAX_IMAGES,
  MAX_INPUT_LENGTH,
  type TerminalKey,
  type TerminalView,
} from '../../remote/types';
import { Icon } from './Icon';
import { Problem } from './Problem';
import { Sheet } from './Sheet';
import { t } from './strings';
import type { Picture, TerminalInputState } from './terminalInputs';
import { useFieldHeight } from './useFieldHeight';
import { useKeyboard } from './useKeyboard';

const KEYS: { key: TerminalKey; name: RemoteString; icon?: string }[] = [
  { key: 'escape', name: 'Esc' },
  { key: 'tab', name: 'Tab' },
  { key: 'up', name: 'Up', icon: 'arrow-up' },
  { key: 'down', name: 'Down', icon: 'arrow-down' },
  { key: 'enter', name: 'Enter' },
  { key: 'interrupt', name: 'Ctrl+C' },
];

/** A tap on a button must not open or close the keyboard of the phone. */
const keepFocus = (event: MouseEvent): void => {
  event.preventDefault();
};

/** Text, pictures and keys for a terminal. It must be there also without a view: it closes a lost question. */
export function TerminalInput(props: {
  input: TerminalInputState;
  /** Missing: closed, or the user cannot see its output. */
  view: TerminalView | undefined;
  /** Changes with the parts that take room from the output, for example its notes. */
  above: string;
  isAllowed: boolean;
  isAsking: boolean;
  onAsk: () => void;
  onAnswered: () => void;
}) {
  const { input, view, above, isAllowed, isAsking, onAsk, onAnswered } = props;
  const state = useSyncExternalStore(input.subscribe, input.current);
  const { text, problem, isRunning, isFull, pictures, pictureProblem, isSendingPictures } = state;
  const [hasKeys, setHasKeys] = useState(false);
  const keysId = useId();
  const lengthId = useId();
  useKeyboard();

  const isShown = view !== undefined;
  const canType = view?.canType === true && isAllowed;
  const agent = view?.agent;
  // Known limit: as in the window, an emoji counts as two or more.
  const isTooLong = text.length > MAX_INPUT_LENGTH;
  const canAttach = view?.canAttach === true;
  /** Those that a tap on "Send" sends. The others wait until the terminal takes pictures again. */
  const outgoing = canAttach ? pictures : [];
  const isReady = outgoing.every(({ ready }) => ready !== undefined);
  const hasContent = outgoing.length > 0 || cleanForPaste(text).trim() !== '';
  const canSend = canType && !isRunning && !isTooLong && isReady && hasContent;
  const isStuck = !canAttach && pictures.length > 0;
  const needsQuestion = agent !== undefined && startsShellMode(text);
  const files = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const field = useFieldHeight(
    ...[text, canType, hasKeys, problem, isTooLong, above],
    ...[pictures.length, pictureProblem, isSendingPictures, isStuck, canAttach],
  );

  useEffect(() => input.show(), [input]);
  useEffect(() => {
    if (!canType) {
      input.dropKeys();
      if (isShown) {
        input.forgetRefusal();
      }
    }
  }, [input, isShown, canType, problem]);

  // Input was turned off meanwhile, or the browser loaded the page again and the text is gone.
  const isLost = isAsking && !(canType && needsQuestion);
  useEffect(() => {
    if (isLost) {
      onAnswered();
    }
  }, [isLost, onAnswered]);

  const submit = (): void => {
    if (!canSend) {
      return;
    }
    // Now, because iOS opens the keyboard only during a tap. A sheet gives the focus back to it.
    field.current?.focus({ preventScroll: true });
    if (needsQuestion) {
      onAsk();
    } else {
      input.sendText(canAttach);
    }
  };

  if (!view) {
    return null;
  }
  if (!canType) {
    return (
      <p className="input-off" role="status">
        {isAllowed
          ? t('This terminal cannot take input right now.')
          : t(
              'Input is off. To allow it, open the page "Remote Control" in VS Code on your computer.',
            )}
      </p>
    );
  }
  const name = agent === undefined ? t('Command') : t('Message to the agent');
  return (
    <div className="term-input">
      {problem !== undefined && <Problem text={problem} isBar />}
      {isTooLong && (
        <p className="input-note" id={lengthId}>
          {t('This text is too long: {0} of {1} characters.', text.length, MAX_INPUT_LENGTH)}
        </p>
      )}
      {pictureProblem !== undefined && (
        <p className="input-note" role="alert">
          {pictureProblem}
        </p>
      )}
      {isStuck && (
        <p className="input-note" role="status">
          {t('This terminal does not take pictures.')}
        </p>
      )}
      {isSendingPictures && (
        <p className="input-note is-quiet" role="status">
          {t('Pictures are being sent ...')}
        </p>
      )}
      {hasKeys && (
        <div className="keys" role="group" aria-label={t('Keys')} id={keysId}>
          {KEYS.map(({ key, name: keyName, icon }) => (
            <TapButton
              key={key}
              isOff={isFull}
              label={t(keyName)}
              onTap={() => {
                input.sendKey(key);
              }}
            >
              {icon === undefined ? t(keyName) : <Icon name={icon} />}
            </TapButton>
          ))}
        </div>
      )}
      <div className="ask">
        {pictures.length > 0 && (
          <Previews
            pictures={pictures}
            isOff={!canAttach || isSendingPictures}
            onRemove={(id) => {
              input.removePicture(id);
            }}
            onLast={() => {
              (addButton.current ?? field.current)?.focus({ preventScroll: true });
            }}
          />
        )}
        <button
          className="icon-button"
          aria-label={t('Keys')}
          aria-expanded={hasKeys}
          {...(hasKeys && { 'aria-controls': keysId })}
          onMouseDown={keepFocus}
          onClick={() => {
            setHasKeys(!hasKeys);
          }}
        >
          <Icon name="keyboard" />
        </button>
        {canAttach && (
          <>
            <button
              className="icon-button"
              aria-label={t('Add picture')}
              ref={addButton}
              onMouseDown={keepFocus}
              onClick={() => {
                if (pictures.length < MAX_IMAGES) {
                  files.current?.click();
                } else {
                  input.refusePicture();
                }
              }}
            >
              <Icon name="file-media" />
            </button>
            <input
              type="file"
              accept="image/*"
              multiple
              hidden
              ref={files}
              onChange={({ target }) => {
                input.addPictures([...(target.files ?? [])]);
                target.value = ''; // Else the same picture cannot be added again.
              }}
            />
          </>
        )}
        <textarea
          className="field"
          rows={1}
          ref={field}
          value={text}
          placeholder={name}
          aria-label={name}
          {...(isTooLong && { 'aria-describedby': lengthId })}
          {...(agent === undefined && {
            autoCapitalize: 'off',
            autoCorrect: 'off',
            spellCheck: false,
          })}
          onChange={(event) => {
            input.setText(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              // Held down, it would send the text again after each error.
              if (!event.repeat && !event.nativeEvent.isComposing) {
                submit();
              }
            }
          }}
        />
        <TapButton className="send" isOff={!canSend} label={t('Send')} onTap={submit}>
          <Icon name="send" />
        </TapButton>
      </div>
      {isAsking &&
        needsQuestion &&
        // The rest of the page is inert.
        createPortal(
          <Sheet title={t('Send this text?')} onClose={onAnswered}>
            <p>{t('This text starts with "!". {0} can run it as a shell command.', agent)}</p>
            <button
              className="button is-main"
              onClick={() => {
                onAnswered();
                input.sendText(canAttach);
              }}
            >
              {t('Send')}
            </button>
            <button className="button" onClick={onAnswered}>
              {t('Cancel')}
            </button>
          </Sheet>,
          document.body,
        )}
    </div>
  );
}

function Previews(props: {
  pictures: readonly Picture[];
  /** They do not go out with the next text, or they are on their way. */
  isOff: boolean;
  onRemove: (id: number) => void;
  /** The last one goes away, and it has the focus. */
  onLast: () => void;
}) {
  const { pictures, isOff, onRemove, onLast } = props;
  const list = useRef<HTMLUListElement>(null);
  const remove = (id: number, index: number): void => {
    const buttons = [...(list.current?.querySelectorAll('button') ?? [])];
    if (document.activeElement === buttons[index]) {
      const next = buttons[index + 1] ?? buttons[index - 1];
      if (next) {
        next.focus({ preventScroll: true });
      } else {
        onLast();
      }
    }
    onRemove(id);
  };
  return (
    <ul className={isOff ? 'previews is-off' : 'previews'} ref={list}>
      {pictures.map(({ id, ready }, index) => (
        <li key={id}>
          {ready ? (
            <img src={ready.url} alt={t('Picture {0}', index + 1)} />
          ) : (
            <span
              className="codicon codicon-sync is-turning"
              role="img"
              aria-label={t('Loading')}
            />
          )}
          <TapButton
            isOff={false}
            label={t('Remove picture {0}', index + 1)}
            onTap={() => {
              remove(id, index);
            }}
          >
            <Icon name="close" />
          </TapButton>
        </li>
      ))}
    </ul>
  );
}

/** Not `disabled` when it is off: a tap on it would then close the keyboard. */
function TapButton(props: {
  label: string;
  isOff: boolean;
  onTap: () => void;
  className?: string;
  children: ReactNode;
}) {
  const { label, isOff, onTap, className, children } = props;
  return (
    <button
      className={className}
      aria-label={label}
      aria-disabled={isOff}
      onMouseDown={keepFocus}
      onKeyDown={(event) => {
        // A browser clicks again and again while Enter is held down.
        if (event.repeat) {
          event.preventDefault();
        }
      }}
      onClick={() => {
        if (!isOff) {
          onTap();
        }
      }}
    >
      {children}
    </button>
  );
}
