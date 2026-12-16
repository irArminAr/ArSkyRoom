import assert from 'node:assert/strict';
import test from 'node:test';
import { createSerialWriteQueue } from './persistence.js';

test('serial write queue runs only one operation at a time', async () => {
  const enqueue = createSerialWriteQueue();
  let active = 0;
  let maxActive = 0;
  const makeTask = (value) => async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active -= 1;
    return value;
  };
  const results = await Promise.all([
    enqueue(makeTask('one')),
    enqueue(makeTask('two')),
    enqueue(makeTask('three')),
  ]);
  assert.deepEqual(results, ['one', 'two', 'three']);
  assert.equal(maxActive, 1);
});

test('a failed persistence operation does not poison later writes', async () => {
  const enqueue = createSerialWriteQueue();
  await assert.rejects(
    enqueue(async () => { throw new Error('disk full'); }),
    /disk full/,
  );
  assert.equal(await enqueue(async () => 'saved'), 'saved');
});
