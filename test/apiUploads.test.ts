// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { expect, it, type Mock, vi } from 'vitest';

import { readUploads, uploadNames } from '../src/api/uploads';
import { UploadError, type UploadFile } from '../src/prompts/resolver';

const MB = 1024 * 1024;
const FORM = 'POST https://a.b\nContent-Type: multipart/form-data\n\n';

function fileOf(
  fileName: string,
  size = 1,
): Omit<UploadFile, 'read'> & { read: Mock<() => Promise<Uint8Array>> } {
  return {
    fileName,
    size,
    hostPath: '/host/' + fileName,
    read: vi.fn(() => Promise.resolve(Uint8Array.of(0, 255))),
    tooBig: () => new UploadError(fileName + ' is too big'),
  };
}

it('names each upload field once', () => {
  const text = "a=${p:upload}\nb=${p:upload}\nc=${t}\nd=$${x:upload}\ne=${q:upload:'./q.png'}";
  expect(uploadNames(FORM + text)).toEqual(['p', 'q']);
});

it('reads each file once, also when two parts use it', async () => {
  const photo = fileOf('a.png');
  const names = uploadNames(FORM + 'a=${p:upload}\nb=${p:upload}\nc=${empty:upload}');
  expect(await readUploads(names, new Map([['p', photo]]))).toEqual({
    ok: true,
    files: new Map([['p', { fileName: 'a.png', bytes: Uint8Array.of(0, 255) }]]),
  });
  expect(photo.read).toHaveBeenCalledTimes(1);
});

it('reads nothing when all files together are too big', async () => {
  const files = [fileOf('a.bin', 30 * MB), fileOf('b.bin', 20 * MB), fileOf('c.bin', 1)] as const;
  const [a, b, c] = files;
  const uploads = new Map<string, UploadFile>([
    ['a', a],
    ['b', b],
    ['c', c],
  ]);
  const result = await readUploads(['a', 'b', 'c'], uploads);
  expect(result).toMatchObject({ ok: false, name: 'c', error: { message: 'c.bin is too big' } });
  for (const { read } of files) {
    expect(read).not.toHaveBeenCalled();
  }
  // Exactly the limit is allowed.
  expect(await readUploads(['a', 'b'], uploads)).toMatchObject({ ok: true });
});

it('names the field of a file that is gone', async () => {
  const gone = fileOf('b.png');
  const error = new UploadError('Cannot read the file.');
  gone.read.mockRejectedValue(error);
  const last = fileOf('c.png');
  const uploads = new Map<string, UploadFile>([
    ['a', fileOf('a.png')],
    ['b', gone],
    ['c', last],
  ]);
  expect(await readUploads(['a', 'b', 'c'], uploads)).toEqual({ ok: false, name: 'b', error });
  expect(last.read).not.toHaveBeenCalled();
});
