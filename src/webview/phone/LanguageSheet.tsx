// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useState } from 'react';

import { Icon } from './Icon';
import { Pending, Problem } from './Problem';
import { problemText } from './problems';
import { Sheet } from './Sheet';
import { t } from './strings';
import { useLoaded } from './useLoaded';
import type { LanguageQuestion } from './usePlace';

/** Not with the first load of the page: it needs CodeMirror. The reader has it already. */
const loadLanguages = () => import('./languages');
const never = (): void => undefined;

/** Not `scrollIntoView`: it could also scroll the sheet, and its title would be gone. */
function showInList(button: HTMLElement | null): void {
  const list = button?.closest('.languages');
  if (button && list) {
    const [row, box] = [button.getBoundingClientRect(), list.getBoundingClientRect()];
    list.scrollTop += row.top - box.top - (box.height - row.height) / 2;
  }
}

export function LanguageSheet(props: {
  question: LanguageQuestion;
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const { question, onPick, onClose } = props;
  const [filter, setFilter] = useState('');
  const { value: languages, error, retry } = useLoaded(loadLanguages, never);
  const wanted = filter.trim().toLowerCase();
  const names = languages?.LANGUAGE_NAMES.filter((name) =>
    languages.shownName(name).toLowerCase().includes(wanted),
  );
  return (
    <Sheet title={t('Language')} onClose={onClose}>
      <p>{t('Changes only the colors in this view.')}</p>
      <input
        className="field"
        type="search"
        aria-label={t('Find a Language')}
        placeholder={t('Find a Language')}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={filter}
        onChange={(event) => {
          setFilter(event.target.value);
        }}
      />
      <div className="languages">
        {error !== undefined && (
          <Problem text={problemText(error)} action={{ name: t('Try Again'), run: retry }} />
        )}
        {!names && error === undefined && <Pending>{t('Loading')}</Pending>}
        {names?.length === 0 && <p className="empty">{t('No languages found.')}</p>}
        <ul>
          {names?.map((name) => (
            <li className="row" key={name}>
              <button
                className="row-main"
                {...(name === question.current && {
                  'aria-current': 'true' as const,
                  ref: showInList,
                })}
                onClick={() => {
                  onPick(name);
                }}
              >
                <span className="row-text">{languages?.shownName(name)}</span>
                {name === question.current && <Icon name="check" />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Sheet>
  );
}
