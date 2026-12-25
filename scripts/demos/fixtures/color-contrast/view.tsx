// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useState } from 'react';
import '@vscode-aitoolbelt/base.css';
import './style.css';

/** Brightness of a color like "#d97757", as WCAG 2 defines it. */
function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((start) => {
    const value = parseInt(color.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [dark = 0, light = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

const isColor = (text: string): boolean => /^#[0-9a-f]{6}$/i.test(text);

export default function View() {
  const [text, setText] = useState('#8a94a6');
  const [background, setBackground] = useState('#ffffff');
  const ratio = isColor(text) && isColor(background) ? contrast(text, background) : 0;

  return (
    <main>
      <h1>Color Contrast</h1>
      <div className="colors">
        <label>
          Text
          <input
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </label>
        <label>
          Background
          <input
            value={background}
            onChange={(event) => {
              setBackground(event.target.value);
            }}
          />
        </label>
      </div>
      <div className="sample" style={{ color: text, background }}>
        Free delivery for orders over 50
      </div>
      <div className="result">
        <strong>{ratio.toFixed(2)} : 1</strong>
        <span className={ratio >= 4.5 ? 'good' : 'bad'}>
          AA {ratio >= 4.5 ? 'passed' : 'failed'}
        </span>
        <span className={ratio >= 7 ? 'good' : 'bad'}>AAA {ratio >= 7 ? 'passed' : 'failed'}</span>
      </div>
    </main>
  );
}
