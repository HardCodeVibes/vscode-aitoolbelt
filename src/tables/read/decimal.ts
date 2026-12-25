// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// hyparquet makes a JavaScript number of a decimal, which keeps only about 16 digits. So it gets a schema
// without the decimals and gives the stored whole numbers. They become text here.

import type { SchemaElement, SchemaTree } from 'hyparquet' with { 'resolution-mode': 'import' };

import { MAX_DECIMAL_SCALE } from '../limits';

export interface SchemaTools {
  isListLike: (node: SchemaTree) => boolean;
  isMapLike: (node: SchemaTree) => boolean;
}

/** Changes a value that hyparquet has read. */
type Convert = (value: unknown) => unknown;

function isDecimal({ converted_type, logical_type }: SchemaElement): boolean {
  return converted_type === 'DECIMAL' || logical_type?.type === 'DECIMAL';
}

function scaleOf({ scale, logical_type }: SchemaElement): number {
  const result = scale ?? (logical_type?.type === 'DECIMAL' ? logical_type.scale : 0);
  if (!(result >= 0 && result <= MAX_DECIMAL_SCALE)) {
    throw new Error(`Invalid scale of a decimal: ${result}`);
  }
  return result;
}

/** The stored whole number. Bytes have the highest one first. */
function unscaled(value: unknown): bigint | undefined {
  if (value instanceof Uint8Array) {
    const hex = Buffer.from(value).toString('hex');
    return BigInt.asIntN(value.length * 8, BigInt(`0x${hex || '0'}`));
  }
  return typeof value === 'number' || typeof value === 'bigint' ? BigInt(value) : undefined;
}

/** (-1230n, 3) -> '-1.230' */
export function decimalText(value: unknown, scale: number): unknown {
  const number = unscaled(value);
  if (number === undefined) {
    return value;
  }
  const digits = (number < 0n ? -number : number).toString().padStart(scale + 1, '0');
  const point = digits.length - scale;
  const text = scale === 0 ? digits : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return number < 0n ? `-${text}` : text;
}

/** The schema for hyparquet, and for each column what must be done with its values. */
export function withoutDecimals(
  schema: readonly SchemaElement[],
  root: SchemaTree,
  { isListLike, isMapLike }: SchemaTools,
): { schema: SchemaElement[]; converts: (Convert | undefined)[] } {
  const changed = new Map<SchemaElement, SchemaElement>();

  const leaf = (element: SchemaElement, isKey: boolean): Convert | undefined => {
    if (isDecimal(element) && !isKey) {
      const scale = scaleOf(element);
      const plain = { ...element };
      delete plain.converted_type;
      delete plain.logical_type;
      changed.set(element, plain);
      return (value) => decimalText(value, scale);
    }
    const { type, converted_type } = element;
    if (type === 'BYTE_ARRAY' && (converted_type === undefined || converted_type === 'ENUM')) {
      // The bytes of decimals must stay bytes, so hyparquet must know which columns are text.
      changed.set(element, { ...element, converted_type: 'UTF8' });
    }
    return undefined;
  };

  /** The same steps as in hyparquet/src/assemble.js. */
  const defined = (node: SchemaTree, unwrap: boolean, isKey: boolean): Convert | undefined => {
    const { children, element } = node;
    const [first] = children;
    if (first === undefined) {
      return leaf(element, isKey);
    }
    if (element.logical_type?.type === 'VARIANT') {
      return undefined; // hyparquet needs its own types there
    }
    if ((unwrap && children.length === 1) || isListLike(node)) {
      return converter(first, !(unwrap && children.length === 1), isKey);
    }
    if (isMapLike(node)) {
      const [key, value] = first.children;
      if (key !== undefined) {
        converter(key, false, true); // a key is always a number or a text
      }
      const convert = value && converter(value, false, false);
      return convert && ((map) => mapObject(map, () => convert));
    }
    const fields = new Map(
      children.map((child) => [child.element.name, converter(child, false, isKey)]),
    );
    return [...fields.values()].some((convert) => convert !== undefined)
      ? (group) => mapObject(group, (name) => fields.get(name))
      : undefined;
  };

  const converter = (node: SchemaTree, unwrap: boolean, isKey: boolean): Convert | undefined => {
    const convert = defined(node, unwrap, isKey);
    if (convert === undefined) {
      return undefined;
    }
    const one: Convert = (value) =>
      value === null || value === undefined ? value : convert(value);
    return node.element.repetition_type === 'REPEATED'
      ? (list) => (Array.isArray(list) ? list.map(one) : list)
      : one;
  };

  const converts = root.children.map((child) => converter(child, false, false));
  return { schema: schema.map((element) => changed.get(element) ?? element), converts };
}

function mapObject(value: unknown, convertOf: (name: string) => Convert | undefined): unknown {
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([name, item]) => [
      name,
      convertOf(name)?.(item) ?? item,
    ]),
  );
}
