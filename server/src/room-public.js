const PRIVATE_ROOM_FIELDS = Object.freeze([
  'livekitRoomName',
  'permissionRequests',
  'mediaGrantsByIdentity',
  'mediaGrantsByUserId',
  'mediaRestrictionsByUserId',
  'adminUserIds',
  'bannedUserIds',
  'moderationLog',
  'chatMessages',
  'mediaFiles',
  'presentations',
  'whiteboardStrokes',
  'whiteboardRevision',
  'activePresentationId',
  'activePresentationPage',
  'privateInviteToken',
]);

export function toPublicRoom(room) {
  const result = { ...room };
  for (const field of PRIVATE_ROOM_FIELDS) delete result[field];
  return result;
}
