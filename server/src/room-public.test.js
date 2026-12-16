import assert from 'node:assert/strict';
import test from 'node:test';
import { toPublicRoom } from './room-public.js';

test('public room keeps fields needed by dashboards and clients', () => {
  const room = {
    id: 'room-1',
    code: 'math-class',
    address: 'math-class',
    title: 'Math',
    ownerId: 'owner-1',
    ownerName: 'Owner',
    visibility: 'private',
    createdAt: '2026-01-01T00:00:00.000Z',
    description: 'Lesson',
    maxParticipants: 20,
  };
  assert.deepEqual(toPublicRoom(room), room);
});

test('public room omits internal identifiers, permission maps and private content', () => {
  const room = {
    id: 'room-1',
    code: 'room-1',
    title: 'Lesson',
    livekitRoomName: 'internal-livekit-room',
    permissionRequests: [{ id: 'request-secret' }],
    mediaGrantsByIdentity: { identity: [2] },
    mediaGrantsByUserId: { user: [2] },
    mediaRestrictionsByUserId: { user: [1] },
    adminUserIds: ['admin-id'],
    bannedUserIds: ['banned-id'],
    moderationLog: [{ action: 'ban' }],
    chatMessages: [{ message: 'private chat' }],
    mediaFiles: [{ storageName: '/private/path/file.mp4' }],
    presentations: [{ storageName: 'private.pptx' }],
    whiteboardStrokes: [{ points: [] }],
    whiteboardRevision: 9,
    activePresentationId: 'presentation-secret',
    activePresentationPage: 12,
    privateInviteToken: 'invite-secret',
  };
  const exposed = toPublicRoom(room);
  assert.equal(exposed.id, 'room-1');
  for (const key of [
    'livekitRoomName', 'permissionRequests', 'mediaGrantsByIdentity',
    'mediaGrantsByUserId', 'mediaRestrictionsByUserId', 'adminUserIds',
    'bannedUserIds', 'moderationLog', 'chatMessages', 'mediaFiles',
    'presentations', 'whiteboardStrokes', 'whiteboardRevision',
    'activePresentationId', 'activePresentationPage', 'privateInviteToken',
  ]) {
    assert.equal(Object.hasOwn(exposed, key), false, `${key} must not be public`);
  }
});
