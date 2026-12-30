// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { highlightCode } from '@lezer/highlight';
import { useEffect, useState } from 'react';

import { languageNameFor, loadParser } from './languages';
import { codeColors } from './TextView';

/** Longer code stays without colors: the page would hang. */
const MAX_COLORED = 100_000;

interface Part {
  text: string;
  classes: string;
}

async function colorsOf(code: string, language: string): Promise<Part[] | undefined> {
  const ending = language.toLowerCase();
  const parser = await loadParser(languageNameFor(ending, `code.${ending}`));
  if (!parser) {
    return undefined;
  }
  const parts: Part[] = [];
  highlightCode(
    code,
    parser.parse(code),
    codeColors,
    (text, classes) => parts.push({ text, classes }),
    () => parts.push({ text: '\n', classes: '' }),
  );
  return parts;
}

/** Has the colors of the source view. They come a moment after the text. */
export function CodeBlock({ code, language }: { code: string; language: string }) {
  const [colored, setColored] = useState<{ code: string; language: string; parts: Part[] }>();

  useEffect(() => {
    if (language === '' || code.length > MAX_COLORED) {
      return undefined;
    }
    let isOld = false;
    colorsOf(code, language).then(
      (parts) => {
        if (!isOld && parts) {
          setColored({ code, language, parts });
        }
      },
      () => undefined, // The code is there, only without colors.
    );
    return () => {
      isOld = true;
    };
  }, [code, language]);

  const isCurrent = colored?.code === code && colored.language === language;
  return (
    <pre tabIndex={0}>
      <code>
        {isCurrent
          ? colored.parts.map(({ text, classes }, index) =>
              classes === '' ? (
                text
              ) : (
                <span className={classes} key={index}>
                  {text}
                </span>
              ),
            )
          : code}
      </code>
    </pre>
  );
}
