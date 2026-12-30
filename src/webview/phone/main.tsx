// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { createClient, takeCode } from './client';

const root = document.getElementById('root');
if (root) {
  const code = takeCode();
  createRoot(root).render(
    <StrictMode>
      <App client={createClient()} {...(code !== undefined && { code })} />
    </StrictMode>,
  );
}
