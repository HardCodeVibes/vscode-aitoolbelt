// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

export interface Product {
  id: number;
  name: string;
  price: number;
}

const PRODUCTS: Product[] = [
  { id: 1041, name: 'Desk lamp', price: 39 },
  { id: 1042, name: 'Notebook', price: 6 },
];

export function findProduct(id: number): Product {
  return PRODUCTS.find((product) => product.id === id) as Product;
}
