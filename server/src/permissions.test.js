import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getRoomRole,
  isRoomModerator,
  isRoomOwner,
  roomRoleCapabilities,
} from './permissions.js';

const room = {
  ownerId: 'owner-1',
  adminUserIds: ['admin-1'],
};

test('room owner receives owner role and owner-only capabilities', () => {
  const user = { id: 'owner-1', role: 'default' };
  assert.equal(getRoomRole(room, user), 'owner');
  assert.equal(isRoomOwner(room, user), true);
  assert.equal(roomRoleCapabilities('owner').canCloseRoom, true);
  assert.equal(roomRoleCapabilities('owner').canAssignAdmins, true);
});

test('only users assigned in this room receive admin role', () => {
  const user = { id: 'admin-1', role: 'default' };
  assert.equal(getRoomRole(room, user), 'admin');
  assert.equal(isRoomModerator(room, user), true);
  assert.equal(roomRoleCapabilities('admin').canEditWhiteboard, true);
  assert.equal(roomRoleCapabilities('admin').canPublishMedia, true);
  assert.equal(roomRoleCapabilities('admin').canCloseRoom, false);
  assert.equal(roomRoleCapabilities('admin').canAssignAdmins, false);
});

test('platform administrators stay default in rooms where they were not assigned', () => {
  const platformAdmin = { id: 'platform-admin', role: 'admin' };
  assert.equal(getRoomRole(room, platformAdmin), 'default');
  assert.equal(isRoomModerator(room, platformAdmin), false);
  assert.equal(roomRoleCapabilities('default').canPublishMedia, false);
  assert.equal(roomRoleCapabilities('default').canEditWhiteboard, false);
});

test('unknown roles fall back to the least-privileged policy', () => {
  assert.deepEqual(roomRoleCapabilities('unexpected-role'), roomRoleCapabilities('default'));
});
