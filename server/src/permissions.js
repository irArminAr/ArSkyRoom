export const ROOM_ROLE_CAPABILITIES = Object.freeze({
  owner: Object.freeze({
    canPublishMedia: true,
    canRequestMedia: true,
    canEditWhiteboard: true,
    canAssignAdmins: true,
    canManagePresentations: true,
    canRecord: true,
    canViewAttendance: true,
    canCloseRoom: true,
  }),
  admin: Object.freeze({
    canPublishMedia: true,
    canRequestMedia: true,
    canEditWhiteboard: true,
    canAssignAdmins: false,
    canManagePresentations: false,
    canRecord: false,
    canViewAttendance: false,
    canCloseRoom: false,
  }),
  default: Object.freeze({
    canPublishMedia: false,
    canRequestMedia: false,
    canEditWhiteboard: false,
    canAssignAdmins: false,
    canManagePresentations: false,
    canRecord: false,
    canViewAttendance: false,
    canCloseRoom: false,
  }),
});

export function getRoomRole(room, user) {
  if (!room || !user?.id) return 'default';
  if (room.ownerId === user.id) return 'owner';
  if (Array.isArray(room.adminUserIds) && room.adminUserIds.includes(user.id)) return 'admin';
  return 'default';
}

export function roomRoleCapabilities(role) {
  return ROOM_ROLE_CAPABILITIES[role] || ROOM_ROLE_CAPABILITIES.default;
}

export function isRoomModerator(room, user) {
  if (!room || !user?.id) return false;
  if (Array.isArray(room.bannedUserIds) && room.bannedUserIds.includes(user.id)) return false;
  const role = getRoomRole(room, user);
  return role === 'owner' || role === 'admin';
}

export function isRoomOwner(room, user) {
  return getRoomRole(room, user) === 'owner';
}

const ALL_MEDIA_SOURCES = Object.freeze([1, 2, 3, 4]);

export function getRoomPublishPolicy(room, user) {
  const role = getRoomRole(room, user);
  const approvedSources = role === 'owner' || role === 'admin'
    ? ALL_MEDIA_SOURCES
    : (Array.isArray(room?.mediaGrantsByUserId?.[user?.id])
      ? room.mediaGrantsByUserId[user.id]
      : []);
  const mutedSources = Array.isArray(room?.mediaRestrictionsByUserId?.[user?.id])
    ? room.mediaRestrictionsByUserId[user.id]
    : [];
  const allowedSources = [...new Set(approvedSources)]
    .filter((source) => ALL_MEDIA_SOURCES.includes(source) && !mutedSources.includes(source));
  return {
    canPublish: allowedSources.length > 0,
    canPublishSources: allowedSources,
  };
}

export function mediaSourcesForPermission(permission) {
  if (permission === 'microphone') return [2];
  if (permission === 'camera') return [1];
  if (permission === 'screen') return [3, 4];
  return [];
}

export function trackMatchesMediaSource(track, wantedSource) {
  const source = track?.source;
  const sourceName = String(source ?? '').toLowerCase();
  const wanted = Number(wantedSource);
  return wanted === 2
    ? Number(source) === 2 || sourceName.includes('microphone')
    : wanted === 1
      ? Number(source) === 1 || sourceName.includes('camera')
      : false;
}
