// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { findProduct } from './products';

export interface CartItem {
  productId: number;
  quantity: number;
}

export function total(items: CartItem[]): number {
  let sum = 0;
  for (const item of items) {
    const product = findProduct(item.productId);
    sum += product.price * item.quantity;
  }
  return sum;
}
