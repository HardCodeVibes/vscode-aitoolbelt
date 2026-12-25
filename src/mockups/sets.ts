// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the open design mockups and the feedback of the user. The designs of one call are a set;
// the feedback of a set goes to the agent together. No function changes its input.

import type { MockupInput } from '../bridge/tools';
import { MAX_SET_DESIGNS } from './protocol';

export type LoadedMockup = MockupInput & { html: string };

export interface MockupDesign extends LoadedMockup {
  id: string;
  /** The message of the last call that had this design. */
  message?: string;
  /** Starts at 1, one more for each update of the agent. */
  revision: number;
  /** The design has a tab. */
  open: boolean;
  chosen: boolean;
  comment: string;
  /** The user changed the choice or the comment since the last send. */
  dirty: boolean;
}

export interface MockupSet {
  id: string;
  /** URI of the environment folder. */
  environment: string;
  designs: MockupDesign[];
}

/**
 * Adds the designs of a call. A path that a set already has updates that design, and the other
 * designs of the call join this set. Several sets with paths of the call become one.
 */
export function applyCall(
  sets: readonly MockupSet[],
  environment: string,
  call: { message?: string; designs: readonly LoadedMockup[] },
  newId: () => string,
): { ok: true; sets: MockupSet[]; designIds: string[] } | { ok: false; error: string } {
  const paths = new Set(call.designs.map((design) => design.path));
  const touched = sets.filter(
    (set) => set.environment === environment && set.designs.some((d) => paths.has(d.path)),
  );
  let designs = touched.flatMap((set) => set.designs);
  const designIds: string[] = [];
  for (const input of call.designs) {
    const index = designs.findIndex((design) => design.path === input.path);
    const old = designs[index];
    // Feedback that was not sent stays. A choice that was sent belongs to the old version.
    const keep = old?.dirty === true;
    const design: MockupDesign = {
      ...input,
      ...(call.message === undefined ? {} : { message: call.message }),
      id: old?.id ?? newId(),
      revision: (old?.revision ?? 0) + 1,
      open: true,
      chosen: keep && old.chosen,
      comment: keep ? old.comment : '',
      dirty: keep,
    };
    designIds.push(design.id);
    if (old) {
      designs[index] = design;
    } else {
      designs.push(design);
    }
  }
  // Closed designs without feedback make room, the oldest first.
  let tooMany = designs.length - MAX_SET_DESIGNS;
  designs = designs.filter((design) => {
    const drop = tooMany > 0 && !design.open && !design.chosen && design.comment.trim() === '';
    tooMany -= drop ? 1 : 0;
    return !drop;
  });
  if (tooMany > 0) {
    return {
      ok: false,
      error: `These designs belong to a set that is still open, and a set has at most ${MAX_SET_DESIGNS} designs. Show fewer designs, or ask the user to close all tabs of this set.`,
    };
  }
  const first = touched[0];
  const merged: MockupSet = {
    id: first?.id ?? newId(),
    environment,
    designs,
  };
  const result = first
    ? sets
        .filter((set) => set === first || !touched.includes(set))
        .map((set) => (set === first ? merged : set))
    : [...sets, merged];
  return { ok: true, sets: result, designIds };
}

function changeDesign(
  sets: readonly MockupSet[],
  designId: string,
  change: (design: MockupDesign) => MockupDesign,
): MockupSet[] {
  return sets.map((set) =>
    set.designs.some((design) => design.id === designId)
      ? {
          ...set,
          designs: set.designs.map((design) => (design.id === designId ? change(design) : design)),
        }
      : set,
  );
}

export function setFeedback(
  sets: readonly MockupSet[],
  designId: string,
  chosen: boolean,
  comment: string,
): MockupSet[] {
  return changeDesign(sets, designId, (design) =>
    design.chosen === chosen && design.comment === comment
      ? design
      : { ...design, chosen, comment, dirty: true },
  );
}

/** The tab was closed. Its feedback stays in the set, until the last tab of the set closes. */
export function closeDesign(sets: readonly MockupSet[], designId: string): MockupSet[] {
  return changeDesign(sets, designId, (design) => ({ ...design, open: false })).filter((set) =>
    set.designs.some((design) => design.open),
  );
}

export function canSend(set: MockupSet): boolean {
  return (
    set.designs.some((design) => design.dirty) &&
    set.designs.some((design) => design.chosen || design.comment.trim() !== '')
  );
}

/**
 * Marks the feedback of the snapshot `sent` as sent. What the user changed after the snapshot (for
 * example while the agent picker was open) stays unsent.
 */
export function markSent(sets: readonly MockupSet[], sent: MockupSet): MockupSet[] {
  const old = new Map(sent.designs.map((design) => [design.id, design]));
  return sets.map((set) =>
    set.designs.some((design) => old.has(design.id))
      ? {
          ...set,
          designs: set.designs.map((design) => {
            const before = old.get(design.id);
            return before?.chosen === design.chosen && before.comment === design.comment
              ? { ...design, comment: '', dirty: false }
              : design;
          }),
        }
      : set,
  );
}
