import assert from 'node:assert/strict';
import test from 'node:test';
import { canFitSharedStorage, sharedStorageBytes } from './storage-quota.js';

test('combined storage includes shared media and presentations from every room', () => {
  const rooms = [
    { mediaFiles: [{ size: 10 }, { size: 20 }], presentations: [{ size: 30 }] },
    { mediaFiles: [{ size: 40 }], presentations: [{ size: 50 }] },
  ];
  assert.equal(sharedStorageBytes(rooms), 150);
});

test('rejects uploads that exceed the combined quota even when category quota remains', () => {
  const rooms = [
    { mediaFiles: [{ size: 200 }], presentations: [{ size: 180 }] },
  ];
  assert.equal(canFitSharedStorage(rooms, 20, 400), true);
  assert.equal(canFitSharedStorage(rooms, 21, 400), false);
});

test('invalid sizes do not produce negative or non-finite quota values', () => {
  const rooms = [{ mediaFiles: [{ size: -40 }, { size: 'bad' }], presentations: [{ size: 10 }] }];
  assert.equal(sharedStorageBytes(rooms), 10);
  assert.equal(canFitSharedStorage(rooms, -1, 400), false);
});
