// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { readAppFiles } from '../src/apps/appFiles';
import { feedbackText } from '../src/apps/feedback';
import {
  MAX_PENDING_REVIEWS,
  MAX_REVIEW_ROUNDS,
  MAX_STATUS_CALLS,
  REVIEW_MAX_AGE_MS,
  REVIEWS_KEY,
  decide,
  openReviews,
  pruneReviews,
  readReviews,
  readStatus,
  submitRound,
  unblock,
  type Review,
  type Reviews,
} from '../src/apps/reviewStore';
import { resolveSubmittedFolder, snapshotSubmissionAt } from '../src/apps/submission';

const NOW = 1_800_000_000_000;
const ENV = 'file:///home/ana/env';
let counter = 0;
const newId = (): string => `id-${String(++counter)}`;

function submit(reviews: Reviews, appName = 'my-app', message?: string, now = NOW) {
  const result = submitRound(reviews, ENV, appName, message, now, newId);
  if ('error' in result) {
    throw new Error(result.error);
  }
  return result;
}

/** A review that was closed by the round limit (blocked). */
function blockedReviews(): { reviews: Reviews; id: string } {
  let current = submit({}, 'my-app');
  for (let round = 2; round <= MAX_REVIEW_ROUNDS + 1; round++) {
    const decided = decide(current.reviews, current.review.id, 'changesRequested', 'x', NOW);
    const next = submitRound(decided, ENV, 'my-app', undefined, NOW + 1, newId);
    if ('error' in next) {
      return { reviews: next.reviews, id: current.review.id };
    }
    current = next;
  }
  throw new Error('The limit did not close the review.');
}

describe('review store', () => {
  it('uses a key with the aitoolbelt. prefix and the limits of the plan', () => {
    expect(REVIEWS_KEY).toBe('aitoolbelt.apps.reviews');
    expect(MAX_REVIEW_ROUNDS).toBe(20);
    expect(MAX_STATUS_CALLS).toBe(3);
    expect(REVIEW_MAX_AGE_MS).toBe(7 * 24 * 3600 * 1000);
  });

  it('first submit starts a pending review in round 1', () => {
    const { reviews, review } = submit({}, 'my-app', 'Hello');
    expect(review).toMatchObject({
      environment: ENV,
      appName: 'my-app',
      round: 1,
      state: 'pending',
      message: 'Hello',
      updatedAt: NOW,
      statusCalls: 0,
    });
    expect(reviews[review.id]).toEqual(review);
  });

  it('submit while pending is refused', () => {
    const first = submit({});
    const second = submitRound(first.reviews, ENV, 'my-app', 'v2', NOW + 5, newId);
    expect('error' in second).toBe(true);
    if (!('error' in second)) {
      return;
    }
    expect(second.error).toContain('The review of round 1 is still open. Do not submit again.');
    expect(second.error).toContain('The result comes into your terminal.');
    // Nothing changes: still round 1, the old message.
    expect(second.reviews).toBe(first.reviews);
  });

  it('submit after changes were requested is the next round, without the old comment', () => {
    const first = submit({});
    const decided = decide(first.reviews, first.review.id, 'changesRequested', 'Bigger font', NOW);
    const second = submit(decided);
    expect(second.review.id).toBe(first.review.id);
    expect(second.review.round).toBe(2);
    expect(second.review.state).toBe('pending');
    expect(second.review.comment).toBeUndefined();
  });

  it('submit after approval starts a new review', () => {
    const first = submit({});
    const approved = decide(
      first.reviews,
      first.review.id,
      'approved',
      undefined,
      NOW,
      'User / my-app',
    );
    const second = submit(approved);
    expect(second.review.id).not.toBe(first.review.id);
    expect(second.review.round).toBe(1);
    expect(second.reviews[first.review.id]?.state).toBe('approved');
  });

  it('submit after rejection starts a new review', () => {
    const first = submit({});
    const rejected = decide(first.reviews, first.review.id, 'rejected', 'No', NOW);
    expect(submit(rejected).review.id).not.toBe(first.review.id);
  });

  it('other app names and other environments get their own review', () => {
    const first = submit({});
    expect(submit(first.reviews, 'other').review.id).not.toBe(first.review.id);
    const other = submitRound(first.reviews, 'file:///other', 'my-app', undefined, NOW, newId);
    expect('review' in other && other.review.id).not.toBe(first.review.id);
  });

  it('round 21 is refused and closes the review', () => {
    let current = submit({});
    for (let round = 2; round <= MAX_REVIEW_ROUNDS; round++) {
      const decided = decide(current.reviews, current.review.id, 'changesRequested', 'More', NOW);
      current = submit(decided);
    }
    expect(current.review.round).toBe(MAX_REVIEW_ROUNDS);
    const last = decide(current.reviews, current.review.id, 'changesRequested', 'More', NOW);
    const refused = submitRound(last, ENV, 'my-app', undefined, NOW + 1, newId);
    expect('error' in refused).toBe(true);
    if (!('error' in refused)) {
      return;
    }
    expect(refused.error).toContain('20');
    expect(refused.error).toContain('Stop working on this app');
    expect(refused.closed).toMatchObject({ id: current.review.id, blocked: true });
    const closed = refused.reviews[current.review.id];
    expect(closed?.state).toBe('rejected');
    expect(closed?.blocked).toBe(true);
    expect(closed?.comment).toContain('too many rounds');
    expect(closed?.round).toBe(MAX_REVIEW_ROUNDS);
  });

  it('after the limit closure a submit does not start round 1', () => {
    const blocked = blockedReviews();
    const again = submitRound(blocked.reviews, ENV, 'my-app', undefined, NOW + 2, newId);
    expect('error' in again).toBe(true);
    if (!('error' in again)) {
      return;
    }
    expect(again.error).toContain(
      'Ask the user to allow new submissions in VS Code. Do not submit again.',
    );
    expect(again.error).not.toContain('unless the user asks');
    expect(again.reviews).toBe(blocked.reviews);
    expect(Object.keys(again.reviews)).toEqual([blocked.id]);
    // Other apps are not blocked.
    expect(submit(blocked.reviews, 'other').review.round).toBe(1);
  });

  it('a new app name is refused while 3 reviews of the environment are pending', () => {
    let reviews: Reviews = {};
    for (const name of ['a', 'b', 'c']) {
      reviews = submit(reviews, name).reviews;
    }
    expect(MAX_PENDING_REVIEWS).toBe(3);
    const fourth = submitRound(reviews, ENV, 'd', undefined, NOW, newId);
    expect('error' in fourth && fourth.error).toContain(
      "Three apps are waiting for the user's review. Do not submit again. The results come into your terminal.",
    );
    expect('error' in fourth && fourth.reviews).toBe(reviews);
    // Other environments are not limited.
    expect('review' in submitRound(reviews, 'file:///other', 'd', undefined, NOW, newId)).toBe(
      true,
    );
    // The next round of an app with changes requested is not a new app name.
    const decided = decide(reviews, Object.keys(reviews)[0] ?? '', 'changesRequested', 'x', NOW);
    expect('review' in submitRound(decided, ENV, 'a', undefined, NOW, newId)).toBe(true);
    // With only 2 pending, a new name is fine again.
    const approved = decide(reviews, Object.keys(reviews)[1] ?? '', 'approved', undefined, NOW);
    expect('review' in submitRound(approved, ENV, 'd', undefined, NOW, newId)).toBe(true);
  });

  it('unblock allows a new review', () => {
    const blocked = blockedReviews();
    const unblocked = unblock(blocked.reviews, blocked.id, NOW + 3);
    expect(unblocked[blocked.id]?.blocked).toBeUndefined();
    expect(unblocked[blocked.id]?.updatedAt).toBe(NOW + 3);
    expect(unblocked[blocked.id]?.state).toBe('rejected');
    const next = submit(unblocked);
    expect(next.review.id).not.toBe(blocked.id);
    expect(next.review.round).toBe(1);
    expect(unblock(unblocked, 'unknown', NOW)).toBe(unblocked);
  });

  it('blocked reviews expire after 7 days', () => {
    const blocked = blockedReviews();
    expect(pruneReviews(blocked.reviews, NOW + 2 + REVIEW_MAX_AGE_MS)).toEqual({});
  });

  it('pending status says do not call again', () => {
    const { reviews, review } = submit({});
    const status = readStatus(reviews, review.id);
    expect(status.isError).toBe(false);
    expect(status.text).toContain(
      'Do not call this tool again. The result comes into your terminal.',
    );
    expect(status.reviews[review.id]?.statusCalls).toBe(1);
  });

  it('fourth status call in one round is an error', () => {
    const first = submit({});
    const id = first.review.id;
    let reviews = first.reviews;
    for (let call = 1; call <= MAX_STATUS_CALLS; call++) {
      const status = readStatus(reviews, id);
      expect(status.isError).toBe(false);
      reviews = status.reviews;
    }
    const fourth = readStatus(reviews, id);
    expect(fourth.isError).toBe(true);
    expect(fourth.text).toContain(
      'Do not call this tool again. The result comes into your terminal.',
    );
    // No new data: the same error also after more calls.
    expect(readStatus(fourth.reviews, id)).toMatchObject({ isError: true, text: fourth.text });
  });

  it('a new round resets the call counter', () => {
    let { reviews } = submit({});
    const id = Object.keys(reviews)[0] ?? '';
    for (let call = 0; call <= MAX_STATUS_CALLS; call++) {
      reviews = readStatus(reviews, id).reviews;
    }
    reviews = decide(reviews, id, 'changesRequested', 'More', NOW);
    reviews = submit(reviews).reviews;
    expect(readStatus(reviews, id).isError).toBe(false);
  });

  it('decide resets the call counter', () => {
    const first = submit({});
    const review = first.review;
    let reviews = first.reviews;
    reviews = readStatus(reviews, review.id).reviews;
    reviews = readStatus(reviews, review.id).reviews;
    expect(reviews[review.id]?.statusCalls).toBe(2);
    reviews = decide(reviews, review.id, 'changesRequested', 'Use a table', NOW + 9);
    expect(reviews[review.id]).toMatchObject({
      state: 'changesRequested',
      comment: 'Use a table',
      statusCalls: 0,
      updatedAt: NOW + 9,
    });
    const status = readStatus(reviews, review.id);
    expect(status.isError).toBe(false);
    expect(status.text).toContain('Use a table');
    expect(status.text).toContain('vscode_submit_app');
  });

  it('decide changes only pending reviews and ignores unknown ids', () => {
    const { reviews, review } = submit({});
    const approved = decide(reviews, review.id, 'approved', undefined, NOW, 'User / my-app');
    expect(decide(approved, review.id, 'rejected', 'late', NOW)).toBe(approved);
    expect(decide(approved, 'unknown', 'rejected', undefined, NOW)).toBe(approved);
  });

  it('status of an unknown id is an error that says to stop', () => {
    const status = readStatus({}, 'nope');
    expect(status.isError).toBe(true);
    expect(status.text).toContain('nope');
    expect(status.text).toContain('Do not call this tool again');
  });

  it('reviews older than 7 days are removed', () => {
    const old = submit({}, 'old', undefined, NOW - REVIEW_MAX_AGE_MS - 1);
    const fresh = submit(old.reviews, 'fresh', undefined, NOW - REVIEW_MAX_AGE_MS + 1);
    const pruned = pruneReviews(fresh.reviews, NOW);
    expect(Object.keys(pruned)).toEqual([fresh.review.id]);
  });

  it('reads only valid reviews from the stored value', () => {
    const { reviews, review } = submit({});
    expect(readReviews(reviews)).toEqual(reviews);
    expect(readReviews(undefined)).toEqual({});
    expect(readReviews('x')).toEqual({});
    expect(readReviews({ a: { id: 'a' }, [review.id]: review })).toEqual(reviews);
    expect(readReviews({ [review.id]: { ...review, blocked: 'yes' } })).toEqual({});
    expect(readReviews({ [review.id]: { ...review, blocked: true } })[review.id]?.blocked).toBe(
      true,
    );
  });
});

describe('feedback texts', () => {
  const base: Review = {
    id: 'r1',
    environment: ENV,
    appName: 'my-app',
    round: 2,
    state: 'changesRequested',
    updatedAt: NOW,
    statusCalls: 0,
  };

  it('changes requested: the comment and how to go on', () => {
    const text = feedbackText({ ...base, comment: 'Add a dark mode.' });
    expect(text).toContain('Add a dark mode.');
    expect(text).toContain('my-app');
    expect(text).toContain('call vscode_submit_app again');
    expect(text).toContain('round 3');
  });

  it('changes requested in the last round: stop', () => {
    const text = feedbackText({ ...base, round: MAX_REVIEW_ROUNDS, comment: 'More.' });
    expect(text).toContain('More.');
    expect(text).not.toContain('call vscode_submit_app again');
    expect(text).toContain('Stop working on this app');
  });

  it('rejected: the reason and stop', () => {
    const text = feedbackText({ ...base, state: 'rejected', comment: 'Not needed.' });
    expect(text).toContain('Not needed.');
    expect(text).toContain('Stop working on this app');
    expect(feedbackText({ ...base, state: 'rejected' })).toContain('no reason');
  });

  it('approved ends with "Nothing more to do."', () => {
    const text = feedbackText({
      ...base,
      state: 'approved',
      savedAs: '/workspace/.aitools/apps/my-app',
    });
    expect(text).toContain('saved as /workspace/.aitools/apps/my-app.');
    expect(text.endsWith('Nothing more to do.')).toBe(true);
    expect(feedbackText({ ...base, state: 'approved' }).endsWith('Nothing more to do.')).toBe(true);
  });

  it('approved without a container path says the app is on the host', () => {
    const text = feedbackText({ ...base, state: 'approved' });
    expect(text).toContain('saved on the host, outside the container.');
    expect(text).not.toContain('/home');
  });

  it('pending: do not call again', () => {
    expect(feedbackText({ ...base, state: 'pending' })).toContain(
      'Do not call this tool again. The result comes into your terminal.',
    );
  });
});

describe('snapshot of a submitted app', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aitoolbelt-review-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  let count = 0;

  function environment(): string {
    const env = path.join(dir, `env ${String(++count)}`);
    mkdirSync(path.join(env, 'workspace', 'apps', 'my-app', 'node_modules', 'pkg'), {
      recursive: true,
    });
    const app = path.join(env, 'workspace', 'apps', 'my-app');
    writeFileSync(path.join(app, 'view.tsx'), 'export default () => null;');
    writeFileSync(path.join(app, 'node_modules', 'pkg', 'index.js'), 'x');
    return env;
  }

  it('copies the files without node_modules', async () => {
    const env = environment();
    const dest = path.join(dir, 'dest', String(count));
    const files = await snapshotSubmissionAt(env, '/workspace/apps/my-app', dest);
    expect(files.map((f) => f.path)).toEqual(['view.tsx']);
    expect(await readFile(path.join(dest, 'view.tsx'), 'utf8')).toBe('export default () => null;');
  });

  it('adds no internal files, because the review shows and saves all files', async () => {
    const env = environment();
    const dest = path.join(dir, 'dest-clean', String(count));
    await snapshotSubmissionAt(env, '/workspace/apps/my-app', dest);
    const shown = await readAppFiles(dest, { allowLinks: false });
    expect(shown.map((f) => f.path)).toEqual(['view.tsx']);
  });

  it('snapshot refuses symbolic links', async () => {
    const env = environment();
    const app = path.join(env, 'workspace', 'apps', 'my-app');
    symlinkSync('/etc', path.join(app, 'etc'));
    await expect(
      snapshotSubmissionAt(env, '/workspace/apps/my-app', path.join(dir, 'x1')),
    ).rejects.toThrow(/symbolic link/);
  });

  it('refuses an app folder that is a link to a folder outside /workspace', async () => {
    const env = environment();
    const outside = path.join(dir, `outside ${String(count)}`);
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'view.tsx'), 'x');
    symlinkSync(outside, path.join(env, 'workspace', 'linked'));
    await expect(
      snapshotSubmissionAt(env, '/workspace/linked', path.join(dir, 'x2')),
    ).rejects.toThrow(/outside \/workspace/);
  });

  it('refuses paths outside /workspace and missing folders', async () => {
    const env = environment();
    await expect(snapshotSubmissionAt(env, '/etc', path.join(dir, 'x3'))).rejects.toThrow(
      /below \/workspace/,
    );
    await expect(
      snapshotSubmissionAt(env, '/workspace/apps/nope', path.join(dir, 'x4')),
    ).rejects.toThrow(/does not exist/);
    await expect(
      snapshotSubmissionAt(env, '/workspace/apps/my-app/view.tsx', path.join(dir, 'x5')),
    ).rejects.toThrow(/not a folder/);
  });

  it('names the app after the real folder, not after a link to it', async () => {
    const env = environment();
    symlinkSync(
      path.join(env, 'workspace', 'apps', 'my-app'),
      path.join(env, 'workspace', 'alias'),
    );
    const folder = await resolveSubmittedFolder(env, '/workspace/alias');
    expect(path.basename(folder)).toBe('my-app');
  });

  it('needs a view.tsx', async () => {
    const env = environment();
    mkdirSync(path.join(env, 'workspace', 'empty'));
    await expect(
      snapshotSubmissionAt(env, '/workspace/empty', path.join(dir, 'x6')),
    ).rejects.toThrow(/view\.tsx/);
  });
});

describe('openReviews', () => {
  const base = { round: 1, statusCalls: 0 };
  const reviews: Reviews = {
    a: {
      ...base,
      id: 'a',
      environment: 'file:///env1',
      appName: 'one',
      state: 'pending',
      updatedAt: 1,
    },
    b: {
      ...base,
      id: 'b',
      environment: 'file:///env1',
      appName: 'two',
      state: 'rejected',
      blocked: true,
      updatedAt: 3,
    },
    c: {
      ...base,
      id: 'c',
      environment: 'file:///env1',
      appName: 'three',
      state: 'approved',
      updatedAt: 4,
    },
    d: {
      ...base,
      id: 'd',
      environment: 'file:///env2',
      appName: 'four',
      state: 'pending',
      updatedAt: 5,
    },
    e: {
      ...base,
      id: 'e',
      environment: 'file:///env1',
      appName: 'five',
      state: 'changesRequested',
      updatedAt: 6,
    },
  };

  it('lists pending and blocked reviews of the given environments, newest first', () => {
    expect(openReviews(reviews, ['file:///env1']).map((r) => r.id)).toEqual(['b', 'a']);
    expect(openReviews(reviews, ['file:///env1', 'file:///env2']).map((r) => r.id)).toEqual([
      'd',
      'b',
      'a',
    ]);
  });

  it('is empty without environments', () => {
    expect(openReviews(reviews, [])).toEqual([]);
  });
});
