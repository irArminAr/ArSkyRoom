import assert from 'node:assert/strict';
import test from 'node:test';
import { createRegistrationQueue, normalizeUsername } from './registration.js';

test('usernames are normalized case-insensitively and with unicode compatibility normalization', () => {
  assert.equal(normalizeUsername('  Armin_Ar  '), 'armin_ar');
  assert.equal(normalizeUsername('ＡＲＭＩＮ＿ＡＲ'), 'armin_ar');
});

test('concurrent registrations cannot create two accounts with the same username', async () => {
  const runExclusive = createRegistrationQueue();
  const users = [];
  let created = 0;
  const register = (passwordHash) => runExclusive(async () => {
    const username = normalizeUsername('Armin_Ar');
    if (users.some((entry) => entry.username === username)) return 'duplicate';
    await new Promise((resolve) => setTimeout(resolve, 5));
    users.push({ username, passwordHash });
    created += 1;
    return 'created';
  });
  const result = await Promise.all([register('hash-one'), register('hash-two')]);
  assert.equal(created, 1);
  assert.equal(users.length, 1);
  assert.equal(result.filter((item) => item === 'created').length, 1);
  assert.equal(result.filter((item) => item === 'duplicate').length, 1);
});

test('registration queue continues after a failed registration task', async () => {
  const runExclusive = createRegistrationQueue();
  await assert.rejects(runExclusive(async () => { throw new Error('test failure'); }), /test failure/);
  assert.equal(await runExclusive(async () => 'next registration'), 'next registration');
});
