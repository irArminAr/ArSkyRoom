import assert from 'node:assert/strict';
import test from 'node:test';
import { hydrateStoreState } from './store-state.js';

test('hydration preserves the store object reference captured by route modules', () => {
  const store = { users: [], rooms: [], temporary: true };
  const capturedByFeatureRoutes = store;
  const persisted = {
    users: [{ id: 'user-1', username: 'armin' }],
    rooms: [{ id: 'room-1', address: 'class-room' }],
    attendance: [],
  };

  const result = hydrateStoreState(store, persisted);

  assert.strictEqual(result, capturedByFeatureRoutes);
  assert.strictEqual(store, capturedByFeatureRoutes);
  assert.deepEqual(store, persisted);
  assert.equal(Object.hasOwn(store, 'temporary'), false);
});

test('hydration rejects invalid state objects', () => {
  assert.throws(() => hydrateStoreState(null, {}), /target must be an object/);
  assert.throws(() => hydrateStoreState({}, null), /Persisted store must be an object/);
  assert.throws(() => hydrateStoreState([], {}), /target must be an object/);
  assert.throws(() => hydrateStoreState({}, []), /Persisted store must be an object/);
});
