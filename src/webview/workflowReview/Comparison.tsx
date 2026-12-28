// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useMemo } from 'react';

import { type ComparedLine, compareTexts } from '../../workflows/compare';
import { t } from '../strings';

/** The browser skips the layout of blocks that are not on the screen, so big workflows stay fast. */
const BLOCK_LINES = 200;
const SIGNS = { same: ' ', added: '+', removed: '-' };

function blocksOf(lines: readonly ComparedLine[]): ComparedLine[][] {
  return Array.from({ length: Math.ceil(lines.length / BLOCK_LINES) }, (_, index) =>
    lines.slice(index * BLOCK_LINES, (index + 1) * BLOCK_LINES),
  );
}

interface ComparisonProps {
  before: string;
  after: string;
  /** What both sides are. */
  sides: string;
}

export function Comparison({ before, after, sides }: ComparisonProps) {
  const lines = useMemo(() => compareTexts(before, after), [before, after]);
  const blocks = useMemo(() => blocksOf(lines), [lines]);
  return (
    <>
      <div className="bar">
        <h1>{t('Comparison')}</h1>
        <span className="dim">{sides}</span>
      </div>
      {lines.every(({ kind }) => kind === 'same') && (
        <div className="note">
          {t(
            'No line is different. Only the form in the file changed, for example a request as one text and not as a list of lines.',
          )}
        </div>
      )}
      <div className="diff" role="region" aria-label={t('Comparison')} tabIndex={0}>
        {blocks.map((blockLines, block) => (
          <div className="diff-block" key={block}>
            {blockLines.map(({ kind, text }, index) => (
              <div className={'diff-line is-' + kind} key={index}>
                <span
                  role={kind === 'same' ? undefined : 'img'}
                  aria-label={
                    kind === 'same' ? undefined : t(kind === 'added' ? 'Added: ' : 'Removed: ')
                  }
                >
                  {SIGNS[kind]}
                </span>
                <bdi>{text}</bdi>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
