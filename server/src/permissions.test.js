import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getRoomRole,
  isRoomModerator,
  isRoomOwner,
  roomRoleCapabilities,
  getRoomPublishPolicy,
  mediaSourcesForPermission,
  trackMatchesMediaSource,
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

test('default users can publish only individually approved media sources', () => {
  const roomWithGrants = {
    ...room,
    mediaGrantsByUserId: { 'guest-1': [2, 3, 3, 999] },
  };
  assert.deepEqual(getRoomPublishPolicy(roomWithGrants, { id: 'guest-1' }), {
    canPublish: true,
    canPublishSources: [2, 3],
  });
});

test('owner and assigned admin can publish all supported sources', () => {
  assert.deepEqual(getRoomPublishPolicy(room, { id: 'owner-1' }), {
    canPublish: true,
    canPublishSources: [1, 2, 3, 4],
  });
  assert.deepEqual(getRoomPublishPolicy(room, { id: 'admin-1' }), {
    canPublish: true,
    canPublishSources: [1, 2, 3, 4],
  });
});

test('owner media restrictions survive reconnects and apply to admin roles', () => {
  const restrictedRoom = {
    ...room,
    mediaRestrictionsByUserId: { 'admin-1': [2, 1] },
  };
  assert.deepEqual(getRoomPublishPolicy(restrictedRoom, { id: 'admin-1' }), {
    canPublish: true,
    canPublishSources: [3, 4],
  });
});

test('a default user with no grant or all granted sources muted cannot publish', () => {
  const restrictedRoom = {
    ...room,
    mediaGrantsByUserId: { 'guest-1': [2] },
    mediaRestrictionsByUserId: { 'guest-1': [2] },
  };
  assert.deepEqual(getRoomPublishPolicy(restrictedRoom, { id: 'guest-1' }), {
    canPublish: false,
    canPublishSources: [],
  });
});

test('media permission names map to the intended LiveKit source IDs', () => {
  assert.deepEqual(mediaSourcesForPermission('microphone'), [2]);
  assert.deepEqual(mediaSourcesForPermission('camera'), [1]);
  assert.deepEqual(mediaSourcesForPermission('screen'), [3, 4]);
  assert.deepEqual(mediaSourcesForPermission('unknown'), []);
});

test('a banned former admin loses moderator access in that room', () => {
  const bannedRoom = { ...room, bannedUserIds: ['admin-1'] };
  assert.equal(isRoomModerator(bannedRoom, { id: 'admin-1', role: 'admin' }), false);
  assert.equal(isRoomModerator(bannedRoom, { id: 'owner-1' }), true);
});

test('media track matching recognizes LiveKit numeric and named sources', () => {
  assert.equal(trackMatchesMediaSource({ source: 2 }, 2), true);
  assert.equal(trackMatchesMediaSource({ source: 'microphone' }, 2), true);
  assert.equal(trackMatchesMediaSource({ source: 1 }, 1), true);
  assert.equal(trackMatchesMediaSource({ source: 'camera' }, 1), true);
  assert.equal(trackMatchesMediaSource({ source: 3 }, 2), false);
  assert.equal(trackMatchesMediaSource({ source: 'screen_share' }, 1), false);
});
