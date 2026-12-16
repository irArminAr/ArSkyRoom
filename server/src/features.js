import path from 'node:path';
import { createReadStream } from 'node:fs';
import { mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import multer from 'multer';
import {
  EgressClient,
  EncodedFileType,
  FileOutput,
  Output,
  S3Upload,
  StartEgressRequest,
  StorageConfig,
  TemplateSource,
  WebhookReceiver,
} from 'livekit-server-sdk';
import { S3Client, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getRoomRole, getRoomPublishPolicy, isRoomModerator, isRoomOwner, trackMatchesMediaSource } from './permissions.js';
import { sanitizeWhiteboardStroke } from './whiteboard.js';
import { createSerialWriteQueue } from './persistence.js';
import { canFitSharedStorage, sharedStorageBytes } from './storage-quota.js';
import { normalizeChatMessage } from './chat.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '../data'));
const PRESENTATION_DIR = path.join(DATA_DIR, 'presentations');
const MEDIA_FILES_DIR = path.join(DATA_DIR, 'media-files');
const MAX_ROOM_MEDIA_FILE_BYTES = 50 * 1024 * 1024;
const MAX_ROOM_MEDIA_TOTAL_BYTES = 200 * 1024 * 1024;
const MAX_ROOM_MEDIA_FILES = 40;
const LIVEKIT_URL = process.env.LIVEKIT_URL || 'ws://localhost:7880';
const LIVEKIT_HTTP_URL = LIVEKIT_URL.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:');
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || 'devkey';
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || 'secret';

const MAX_PRESENTATION_BYTES = 60 * 1024 * 1024;
const MAX_PRESENTATIONS_PER_ROOM = 20;
const MAX_TOTAL_PRESENTATION_BYTES = 350 * 1024 * 1024;
const MAX_TOTAL_SHARED_FILE_BYTES = 400 * 1024 * 1024;
const MAX_WHITEBOARD_STROKES = 500;

export async function cleanupRoomAssets(roomId, recordings = []) {
  await rm(path.join(PRESENTATION_DIR, roomId), { recursive: true, force: true }).catch((error) => {
    console.warn(`Could not remove presentation files for room ${roomId}:`, error.message);
  });
  await rm(path.join(MEDIA_FILES_DIR, roomId), { recursive: true, force: true }).catch((error) => {
    console.warn(`Could not remove shared media files for room ${roomId}:`, error.message);
  });

  if (!recordings.length) return;
  let config;
  try {
    config = getS3Config();
  } catch {
    // Local development may not have cloud recording configured.
    return;
  }
  const s3 = createS3Client(config);
  for (const recording of recordings) {
    if (!recording.storageKey) continue;
    try {
      await s3.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: recording.storageKey }));
    } catch (error) {
      console.warn(`Could not remove cloud recording ${recording.id}:`, error.message);
    }
  }
}

function normalizeAddress(value) {
  return String(value || '').normalize('NFC').trim().toLocaleLowerCase('fa-IR');
}

function safeFileName(value) {
  return String(value || 'recording')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100) || 'recording';
}

function roomFor(store, code) {
  const wanted = normalizeAddress(code);
  return store.rooms.find((room) =>
    normalizeAddress(room.address || room.code) === wanted
  );
}

const MEDIA_PERMISSION_SOURCES = {
  microphone: [2],
  camera: [1],
  screen: [3, 4],
};

const MEDIA_PERMISSION_LABELS = {
  microphone: 'میکروفون',
  camera: 'دوربین',
  screen: 'اشتراک صفحه',
};

function metadataFor(eventParticipant) {
  try {
    const value = JSON.parse(eventParticipant?.metadata || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function toIsoTimestamp(value) {
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return new Date(numeric * 1000).toISOString();
  return new Date().toISOString();
}

function safeRecording(recording) {
  return {
    id: recording.id,
    title: recording.title,
    status: recording.status,
    createdAt: recording.createdAt,
    startedAt: recording.startedAt || null,
    endedAt: recording.endedAt || null,
    durationMs: recording.durationMs || null,
    fileSize: recording.fileSize || null,
    mimeType: 'video/mp4',
    error: recording.error || null,
  };
}

function getS3Config() {
  const accessKeyId = process.env.EGRESS_S3_ACCESS_KEY;
  const secretAccessKey = process.env.EGRESS_S3_SECRET;
  const bucket = process.env.EGRESS_S3_BUCKET;
  const endpoint = process.env.EGRESS_S3_ENDPOINT;
  const region = process.env.EGRESS_S3_REGION || 'us-east-1';
  if (!accessKeyId || !secretAccessKey || !bucket || !endpoint) {
    const error = new Error('ذخیره‌سازی ضبط‌ها هنوز کامل پیکربندی نشده است.');
    error.status = 503;
    throw error;
  }
  return { accessKeyId, secretAccessKey, bucket, endpoint, region };
}

function createS3Client(config) {
  return new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
}

export function registerMeetingFeatureRoutes(app, {
  express,
  store,
  persistStore,
  auth,
  asyncRoute,
  roomService,
}) {
  store.attendance ||= [];
  store.recordings ||= [];
  store.webhookEvents ||= [];
  for (const room of store.rooms) room.mediaFiles = Array.isArray(room.mediaFiles) ? room.mediaFiles : [];

  const egressClient = new EgressClient(LIVEKIT_HTTP_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
  const webhookReceiver = new WebhookReceiver(LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
  const mediaMutationQueue = createSerialWriteQueue();

  const messageRate = new Map();

  async function canReadRoomContent(room, user) {
    if ((room.bannedUserIds || []).includes(user.id)) return false;
    if (isRoomModerator(room, user)) return true;
    const participants = await roomService.listParticipants(room.livekitRoomName);
    return participants.some((participant) => metadataFor(participant).userId === user.id);
  }

  async function requireRoomContentAccess(req, res, room) {
    const allowed = await canReadRoomContent(room, req.user);
    if (!allowed) {
      res.status((room.bannedUserIds || []).includes(req.user.id) ? 403 : 404).json({
        error: 'برای مشاهده محتوای این جلسه باید عضو حاضر در جلسه باشید.',
      });
      return false;
    }
    return true;
  }


  app.get('/api/rooms/:code/media-state', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if ((room.bannedUserIds || []).includes(req.user.id)) {
      return res.status(403).json({ error: 'دسترسی شما به رسانه‌های این جلسه مسدود شده است.' });
    }
    const role = getRoomRole(room, req.user);
    if (role === 'default') {
      const participants = await roomService.listParticipants(room.livekitRoomName);
      const isConnected = participants.some((participant) => metadataFor(participant).userId === req.user.id);
      if (!isConnected) return res.status(403).json({ error: 'برای دریافت مجوز رسانه باید به جلسه متصل باشید.' });
    }
    const policy = getRoomPublishPolicy(room, req.user);
    res.set('Cache-Control', 'no-store');
    res.json({
      role,
      canPublishSources: policy.canPublishSources,
      canPublish: policy.canPublish,
    });
  }));

  app.get('/api/rooms/:code/messages', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!await requireRoomContentAccess(req, res, room)) return;
    room.chatMessages ||= [];
    res.set('Cache-Control', 'no-store');
    res.json({ messages: room.chatMessages.slice(-150) });
  }));

  app.post('/api/rooms/:code/messages', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if ((room.bannedUserIds || []).includes(req.user.id)) {
      return res.status(403).json({ error: 'دسترسی شما به گفتگو مسدود شده است.' });
    }
    const participants = await roomService.listParticipants(room.livekitRoomName);
    const isCurrentParticipant = participants.some((participant) => metadataFor(participant).userId === req.user.id);
    if (!isRoomModerator(room, req.user) && !isCurrentParticipant) {
      return res.status(403).json({ error: 'برای ارسال پیام باید ابتدا وارد جلسه شوید.' });
    }

    let content;
    try {
      content = normalizeChatMessage(req.body?.message);
    } catch (error) {
      return res.status(400).json({ error: error.message || 'متن پیام معتبر نیست.' });
    }

    const now = Date.now();
    const rateKey = `${room.id}:${req.user.id}`;
    const recent = (messageRate.get(rateKey) || []).filter((timestamp) => now - timestamp < 5000);
    if (recent.length >= 8) {
      return res.status(429).json({ error: 'برای ارسال پیام‌های پشت‌سرهم کمی صبر کنید.' });
    }
    recent.push(now);
    messageRate.set(rateKey, recent);
    if (messageRate.size > 5000) {
      for (const [key, timestamps] of messageRate) {
        if (!timestamps.some((timestamp) => now - timestamp < 5000)) messageRate.delete(key);
      }
    }

    room.chatMessages ||= [];
    const message = {
      id: randomUUID(),
      userId: req.user.id,
      username: req.user.username,
      message: content,
      createdAt: new Date(now).toISOString(),
    };
    const previousMessages = [...room.chatMessages];
    const previousLastActivity = room.lastActivityAt;
    room.chatMessages.push(message);
    if (room.chatMessages.length > 1000) room.chatMessages.splice(0, room.chatMessages.length - 1000);
    room.lastActivityAt = message.createdAt;
    try {
      await persistStore();
    } catch (error) {
      room.chatMessages = previousMessages;
      room.lastActivityAt = previousLastActivity;
      throw error;
    }
    res.status(201).json({ message });
  }));

  app.delete('/api/rooms/:code/messages/:id', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomModerator(room, req.user)) return res.status(403).json({ error: 'فقط مدیر جلسه می‌تواند پیام‌ها را حذف کند.' });
    room.chatMessages ||= [];
    const index = room.chatMessages.findIndex((entry) => entry.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'پیام پیدا نشد.' });
    const [removed] = room.chatMessages.splice(index, 1);
    try {
      await persistStore();
    } catch (error) {
      room.chatMessages.splice(index, 0, removed);
      throw error;
    }
    res.json({ deleted: true });
  }));

  app.get('/api/rooms/:code/bans', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'فقط مالک جلسه می‌تواند فهرست مسدودها را ببیند.' });
    const banned = (room.bannedUserIds || []).map((id) => store.users.find((entry) => entry.id === id))
      .filter(Boolean)
      .map((entry) => ({ id: entry.id, username: entry.username }));
    const restrictions = Object.entries(room.mediaRestrictionsByUserId || {})
      .map(([userId, sources]) => {
        const user = store.users.find((entry) => entry.id === userId);
        const restrictedSources = Array.isArray(sources) ? sources : [];
        return user ? {
          id: user.id,
          username: user.username,
          microphone: restrictedSources.includes(2),
          camera: restrictedSources.includes(1),
        } : null;
      })
      .filter((entry) => entry && (entry.microphone || entry.camera));
    res.json({ banned, restrictions });
  }));

  app.post('/api/rooms/:code/participants/:userId/moderation', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'فقط مالک جلسه اجازه مدیریت کامل شرکت‌کنندگان را دارد.' });

    const target = store.users.find((entry) => entry.id === req.params.userId);
    if (!target) return res.status(404).json({ error: 'کاربر پیدا نشد.' });
    if (target.id === room.ownerId || target.id === req.user.id) {
      return res.status(409).json({ error: 'مالک جلسه را نمی‌توان از این بخش محدود کرد.' });
    }

    const action = String(req.body?.action || '');
    const allowedActions = new Set(['ban', 'unban', 'kick', 'mute_microphone', 'unmute_microphone', 'mute_camera', 'unmute_camera']);
    if (!allowedActions.has(action)) return res.status(400).json({ error: 'عملیات مدیریت معتبر نیست.' });

    room.bannedUserIds ||= [];
    room.moderationLog ||= [];
    const participants = await roomService.listParticipants(room.livekitRoomName);
    const targetParticipants = participants.filter((participant) => metadataFor(participant).userId === target.id);

    if (action === 'unban') {
      const previousBanned = [...room.bannedUserIds];
      const previousLogLength = room.moderationLog.length;
      room.bannedUserIds = room.bannedUserIds.filter((id) => id !== target.id);
      room.moderationLog.push({ action, targetUserId: target.id, byUserId: req.user.id, createdAt: new Date().toISOString() });
      try {
        await persistStore();
      } catch (error) {
        room.bannedUserIds = previousBanned;
        room.moderationLog.length = previousLogLength;
        throw error;
      }
      return res.json({ action, username: target.username, unbanned: true });
    }

    if (action === 'ban' || action === 'kick') {
      const previousBanned = [...room.bannedUserIds];
      const previousLogLength = room.moderationLog.length;
      const previousUserGrant = Array.isArray(room.mediaGrantsByUserId?.[target.id])
        ? [...room.mediaGrantsByUserId[target.id]]
        : null;
      const previousIdentityGrants = { ...(room.mediaGrantsByIdentity || {}) };
      const previousRequests = (room.permissionRequests || []).map((request) => ({
        request,
        status: request.status,
        respondedAt: request.respondedAt,
      }));

      if (action === 'ban' && !room.bannedUserIds.includes(target.id)) {
        room.bannedUserIds.push(target.id);
      }
      room.permissionRequests ||= [];
      for (const request of room.permissionRequests) {
        if (request.targetUserId === target.id && (request.status === 'pending' || request.status === 'accepted')) {
          request.status = 'revoked';
          request.respondedAt = new Date().toISOString();
        }
      }
      if (action === 'ban' && room.mediaGrantsByUserId) {
        delete room.mediaGrantsByUserId[target.id];
      }
      for (const participant of targetParticipants) {
        if (room.mediaGrantsByIdentity) delete room.mediaGrantsByIdentity[participant.identity];
      }
      room.moderationLog.push({ action, targetUserId: target.id, byUserId: req.user.id, createdAt: new Date().toISOString() });
      try {
        await persistStore();
      } catch (error) {
        room.bannedUserIds = previousBanned;
        if (previousUserGrant) {
          room.mediaGrantsByUserId ||= {};
          room.mediaGrantsByUserId[target.id] = previousUserGrant;
        } else if (room.mediaGrantsByUserId) {
          delete room.mediaGrantsByUserId[target.id];
        }
        room.mediaGrantsByIdentity = previousIdentityGrants;
        room.moderationLog.length = previousLogLength;
        for (const saved of previousRequests) {
          saved.request.status = saved.status;
          saved.request.respondedAt = saved.respondedAt;
        }
        throw error;
      }
      let removed = 0;
      for (const participant of targetParticipants) {
        try {
          await roomService.removeParticipant(room.livekitRoomName, participant.identity);
          removed += 1;
        } catch (error) {
          console.warn(`Could not remove participant ${participant.identity} from room ${room.code}:`, error.message);
        }
      }
      return res.json({ action, username: target.username, removed, banned: action === 'ban' });
    }

    const wantedSource = action.endsWith('microphone') ? 2 : 1;
    const isMute = action.startsWith('mute_');
    room.mediaRestrictionsByUserId ||= {};
    const hadRestrictions = Object.hasOwn(room.mediaRestrictionsByUserId, target.id);
    const currentRestrictions = Array.isArray(room.mediaRestrictionsByUserId[target.id])
      ? [...room.mediaRestrictionsByUserId[target.id]]
      : [];
    const previousLogLength = room.moderationLog.length;
    room.mediaRestrictionsByUserId[target.id] = isMute
      ? [...new Set([...currentRestrictions, wantedSource])]
      : currentRestrictions.filter((source) => source !== wantedSource);

    let mutedTracks = 0;
    try {
      for (const participant of targetParticipants) {
        await roomService.updateParticipant(room.livekitRoomName, participant.identity, {
          permission: {
            ...getRoomPublishPolicy(room, target),
            canSubscribe: true,
            canPublishData: true,
          },
        });
        if (!isMute) continue;
        const tracks = Array.isArray(participant.tracks) ? participant.tracks : [];
        for (const track of tracks) {
          const trackSid = track.sid || track.trackSid;
          if (!trackMatchesMediaSource(track, wantedSource) || !trackSid) continue;
          await roomService.mutePublishedTrack(room.livekitRoomName, participant.identity, trackSid, true);
          mutedTracks += 1;
        }
      }
      room.moderationLog.push({ action, targetUserId: target.id, byUserId: req.user.id, createdAt: new Date().toISOString() });
      await persistStore();
    } catch (error) {
      if (hadRestrictions) room.mediaRestrictionsByUserId[target.id] = currentRestrictions;
      else delete room.mediaRestrictionsByUserId[target.id];
      room.moderationLog.length = previousLogLength;
      for (const participant of targetParticipants) {
        await roomService.updateParticipant(room.livekitRoomName, participant.identity, {
          permission: { ...getRoomPublishPolicy(room, target), canSubscribe: true, canPublishData: true },
        }).catch(() => {});
      }
      throw error;
    }
    res.json({ action, username: target.username, mutedTracks, restricted: isMute });
  }));


  app.get('/api/rooms/:code/permission-requests', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!await requireRoomContentAccess(req, res, room)) return;
    room.permissionRequests ||= [];
    const now = Date.now();
    let changed = false;
    for (const request of room.permissionRequests) {
      if (request.status === 'pending' && Date.parse(request.expiresAt) <= now) {
        request.status = 'expired';
        changed = true;
      }
    }
    if (changed) await persistStore();
    const visible = (request) => ({
      id: request.id,
      targetIdentity: request.targetIdentity,
      requesterName: request.requesterName,
      targetName: request.targetName,
      permission: request.permission,
      status: request.status,
      createdAt: request.createdAt,
      expiresAt: request.expiresAt,
    });
    res.json({
      incoming: room.permissionRequests
        .filter((request) => request.targetUserId === req.user.id)
        .slice(-20)
        .reverse()
        .map(visible),
      outgoing: room.permissionRequests
        .filter((request) => request.requesterUserId === req.user.id)
        .slice(-20)
        .reverse()
        .map(visible),
    });
  }));

  app.post('/api/rooms/:code/permission-requests', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomModerator(room, req.user)) {
      return res.status(403).json({ error: 'فقط مالک یا مدیر جلسه می‌تواند درخواست دسترسی بفرستد.' });
    }
    const targetIdentity = String(req.body?.targetIdentity || '').trim().slice(0, 120);
    const permission = String(req.body?.permission || '');
    if (!targetIdentity || !MEDIA_PERMISSION_SOURCES[permission]) {
      return res.status(400).json({ error: 'شرکت‌کننده یا نوع دسترسی معتبر نیست.' });
    }
    const participants = await roomService.listParticipants(room.livekitRoomName);
    const target = participants.find((participant) => participant.identity === targetIdentity);
    if (!target) return res.status(404).json({ error: 'این شرکت‌کننده دیگر در جلسه حضور ندارد.' });
    const targetMetadata = metadataFor(target);
    if (!targetMetadata.userId) return res.status(409).json({ error: 'هویت حساب این شرکت‌کننده تأیید نشد.' });
    if (targetMetadata.userId === req.user.id) return res.status(400).json({ error: 'نمی‌توانید برای خودتان درخواست بفرستید.' });
    const targetUser = store.users.find((entry) => entry.id === targetMetadata.userId);
    if (!targetUser) return res.status(409).json({ error: 'حساب این شرکت‌کننده دیگر معتبر نیست.' });
    if (getRoomRole(room, targetUser) !== 'default') {
      return res.status(409).json({ error: 'برای مالک یا مدیر جلسه نیازی به درخواست رسانه نیست.' });
    }

    room.permissionRequests ||= [];
    const previousRequests = [...room.permissionRequests];
    const previousStatuses = room.permissionRequests.map((request) => ({
      request,
      status: request.status,
      respondedAt: request.respondedAt,
    }));
    const now = Date.now();
    for (const request of room.permissionRequests) {
      if (request.status === 'pending' && Date.parse(request.expiresAt) <= now) request.status = 'expired';
    }
    const duplicate = room.permissionRequests.find((request) =>
      request.status === 'pending' &&
      request.targetIdentity === targetIdentity &&
      request.permission === permission &&
      Date.parse(request.expiresAt) > now
    );
    if (duplicate) return res.status(409).json({ error: 'درخواست مشابهی برای این کاربر در انتظار پاسخ است.' });

    const request = {
      id: randomUUID(),
      targetUserId: targetMetadata.userId,
      targetIdentity,
      requesterUserId: req.user.id,
      requesterName: req.user.username,
      targetName: target.name || targetMetadata.username || target.identity,
      permission,
      status: 'pending',
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
    };
    room.permissionRequests.push(request);
    if (room.permissionRequests.length > 200) room.permissionRequests.splice(0, room.permissionRequests.length - 200);
    try {
      await persistStore();
    } catch (error) {
      room.permissionRequests = previousRequests;
      for (const saved of previousStatuses) {
        saved.request.status = saved.status;
        saved.request.respondedAt = saved.respondedAt;
      }
      throw error;
    }
    res.status(201).json({ request: {
      id: request.id,
      permission: request.permission,
      status: request.status,
      expiresAt: request.expiresAt,
    } });
  }));

  app.post('/api/rooms/:code/permission-requests/:id/respond', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    const request = (room.permissionRequests || []).find((entry) => entry.id === req.params.id);
    if (!request) return res.status(404).json({ error: 'درخواست پیدا نشد.' });
    if (request.targetUserId !== req.user.id) {
      return res.status(403).json({ error: 'فقط دریافت‌کننده درخواست می‌تواند پاسخ بدهد.' });
    }
    if (request.status !== 'pending') {
      return res.status(409).json({ error: 'این درخواست قبلاً تعیین تکلیف شده است.' });
    }
    const requester = store.users.find((entry) => entry.id === request.requesterUserId);
    if (!requester || !isRoomModerator(room, requester)) {
      request.status = 'revoked';
      request.respondedAt = new Date().toISOString();
      await persistStore();
      return res.status(403).json({ error: 'دسترسی درخواست‌کننده تغییر کرده است؛ این درخواست دیگر معتبر نیست.' });
    }
    const targetUser = store.users.find((entry) => entry.id === request.targetUserId);
    if (!targetUser || getRoomRole(room, targetUser) !== 'default') {
      request.status = 'revoked';
      request.respondedAt = new Date().toISOString();
      await persistStore();
      return res.status(409).json({ error: 'نقش این شرکت‌کننده تغییر کرده و درخواست لغو شده است.' });
    }
    if (Date.parse(request.expiresAt) <= Date.now()) {
      request.status = 'expired';
      await persistStore();
      return res.status(410).json({ error: 'مهلت پاسخ به این درخواست تمام شده است.' });
    }

    const accepted = req.body?.accepted === true;
    const previousStatus = request.status;
    const previousRespondedAt = request.respondedAt;
    const hadUserGrant = Object.hasOwn(room.mediaGrantsByUserId || {}, req.user.id);
    const hadIdentityGrant = Object.hasOwn(room.mediaGrantsByIdentity || {}, request.targetIdentity);
    const previousUserGrant = [...(room.mediaGrantsByUserId?.[req.user.id] || [])];
    const previousIdentityGrant = [...(room.mediaGrantsByIdentity?.[request.targetIdentity] || [])];
    let participant;

    try {
      if (accepted) {
        const participants = await roomService.listParticipants(room.livekitRoomName);
        participant = participants.find((entry) => entry.identity === request.targetIdentity);
        if (!participant || metadataFor(participant).userId !== req.user.id) {
          request.status = 'expired';
          await persistStore();
          return res.status(410).json({ error: 'اتصال شما به جلسه تغییر کرده است؛ درخواست جدیدی لازم است.' });
        }

        room.mediaGrantsByIdentity ||= {};
        room.mediaGrantsByUserId ||= {};
        const currentSources = hadUserGrant
          ? previousUserGrant
          : previousIdentityGrant;
        const nextSources = [...new Set([...currentSources, ...MEDIA_PERMISSION_SOURCES[request.permission]])];
        room.mediaGrantsByUserId[req.user.id] = nextSources;
        const publishPolicy = getRoomPublishPolicy(room, req.user);
        await roomService.updateParticipant(room.livekitRoomName, request.targetIdentity, {
          permission: {
            ...publishPolicy,
            canSubscribe: true,
            canPublishData: true,
          },
        });
        room.mediaGrantsByIdentity[request.targetIdentity] = nextSources;
        request.status = 'accepted';
      } else {
        request.status = 'declined';
      }

      request.respondedAt = new Date().toISOString();
      await persistStore();
    } catch (error) {
      if (hadUserGrant) room.mediaGrantsByUserId[req.user.id] = previousUserGrant;
      else if (room.mediaGrantsByUserId) delete room.mediaGrantsByUserId[req.user.id];
      if (hadIdentityGrant) room.mediaGrantsByIdentity[request.targetIdentity] = previousIdentityGrant;
      else if (room.mediaGrantsByIdentity) delete room.mediaGrantsByIdentity[request.targetIdentity];
      request.status = previousStatus;
      request.respondedAt = previousRespondedAt;

      if (accepted && participant) {
        await roomService.updateParticipant(room.livekitRoomName, request.targetIdentity, {
          permission: {
            ...getRoomPublishPolicy(room, req.user),
            canSubscribe: true,
            canPublishData: true,
          },
        }).catch(() => {});
      }
      throw error;
    }

    res.json({ id: request.id, status: request.status, permission: request.permission });
  }));

  app.get('/api/health/recording', asyncRoute(async (_req, res) => {
    const config = getS3Config();
    await egressClient.listEgress({});
    const s3 = createS3Client(config);
    await s3.send(new HeadBucketCommand({ Bucket: config.bucket }));
    res.json({ status: 'ready', egress: 'connected', storage: 'connected' });
  }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_PRESENTATION_BYTES, files: 1 },
    fileFilter: (_req, file, callback) => {
      const extension = path.extname(file.originalname || '').toLowerCase();
      const allowed =
        (extension === '.pdf' && file.mimetype === 'application/pdf') ||
        (extension === '.pptx' && file.mimetype === 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
      callback(allowed ? null : new Error('فقط فایل PDF یا PowerPoint با پسوند PPTX پذیرفته می‌شود.'), allowed);
    },
  });

  function uploadOne(req, res, next) {
    upload.single('file')(req, res, (error) => {
      if (!error) return next();
      if (error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'حجم فایل ارائه حداکثر ۶۰ مگابایت است.' });
      }
      return res.status(400).json({ error: error.message || 'فایل قابل بارگذاری نیست.' });
    });
  }

  // This route uses the raw webhook body. LiveKit signs the event; never trust unsigned JSON.
  app.post('/api/livekit/webhook',
    express.raw({ type: 'application/webhook+json', limit: '1mb' }),
    asyncRoute(async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        return res.status(400).json({ error: 'محتوای خام webhook دریافت نشد.' });
      }
      const event = await webhookReceiver.receive(
        req.body.toString('utf8'),
        req.get('Authorization')
      );
      if (!event?.id || !event?.event) {
        return res.status(400).json({ error: 'رویداد LiveKit معتبر نیست.' });
      }
      if (store.webhookEvents.includes(event.id)) {
        return res.json({ received: true, duplicate: true });
      }
      store.webhookEvents.push(event.id);
      if (store.webhookEvents.length > 5000) store.webhookEvents.splice(0, store.webhookEvents.length - 5000);

      const roomName = event.room?.name || event.egressInfo?.roomName;
      const room = store.rooms.find((entry) => entry.livekitRoomName === roomName);
      if (room) {
        const eventTime = toIsoTimestamp(event.createdAt);
        room.lastActivityAt = eventTime;

        if (event.event === 'participant_joined') {
          const participant = event.participant || {};
          const participantMetadata = metadataFor(participant);
          const banned = (room.bannedUserIds || []).includes(participantMetadata.userId);
          if (banned && participant.identity) {
            // A previously issued token cannot bypass a room ban: disconnect on the LiveKit join event.
            void roomService.removeParticipant(room.livekitRoomName, participant.identity).catch((error) => {
              console.warn(`Could not enforce room ban for ${participant.identity}:`, error.message);
            });
          } else {
            const sid = participant.sid || participant.identity || randomUUID();
            const exists = store.attendance.some((entry) => entry.roomId === room.id && entry.participantSid === sid && !entry.leftAt);
            if (!exists) {
              store.attendance.push({
                id: randomUUID(),
                roomId: room.id,
                participantSid: sid,
                identity: participant.identity || sid,
                userId: participantMetadata.userId || null,
                username: participantMetadata.username || participant.name || participant.identity || 'مهمان',
                joinedAt: eventTime,
                leftAt: null,
                durationSeconds: null,
              });
            }
          }
        }

        if (event.event === 'participant_left' || event.event === 'participant_connection_aborted') {
          const participant = event.participant || {};
          const sid = participant.sid || '';
          const identity = participant.identity || '';
          if (identity && room.mediaGrantsByIdentity) delete room.mediaGrantsByIdentity[identity];
          const activeEntry = [...store.attendance].reverse().find((entry) =>
            entry.roomId === room.id &&
            !entry.leftAt &&
            ((sid && entry.participantSid === sid) || (!sid && identity && entry.identity === identity))
          );
          if (activeEntry) {
            activeEntry.leftAt = eventTime;
            activeEntry.durationSeconds = Math.max(0, Math.round((Date.parse(eventTime) - Date.parse(activeEntry.joinedAt)) / 1000));
          }
        }

        if (event.event.startsWith('egress_') && event.egressInfo) {
          const info = event.egressInfo;
          const recording = store.recordings.find((entry) => entry.egressId === info.egressId);
          if (recording) {
            if (event.event === 'egress_started') {
              recording.status = 'recording';
              recording.startedAt ||= eventTime;
            }
            if (event.event === 'egress_updated') {
              recording.status = 'recording';
            }
            if (event.event === 'egress_ended') {
              recording.endedAt = eventTime;
              recording.durationMs = Number(info.duration || 0) / 1000000 || null;
              const result = Array.isArray(info.fileResults) ? info.fileResults[0] : null;
              recording.fileSize = Number(result?.size || 0) || null;
              recording.status = info.error ? 'failed' : 'complete';
              recording.error = info.error || null;
            }
          }
        }
        await persistStore();
      } else {
        await persistStore();
      }
      res.json({ received: true });
    })
  );

  app.get('/api/rooms/:code/whiteboard', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!await requireRoomContentAccess(req, res, room)) return;
    res.json({ strokes: Array.isArray(room.whiteboardStrokes) ? room.whiteboardStrokes : [] });
  }));

  app.post('/api/rooms/:code/whiteboard/strokes', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomModerator(room, req.user)) return res.status(403).json({ error: 'فقط مالک یا مدیر جلسه اجازه ویرایش تخته را دارد.' });
    let stroke;
    try {
      stroke = sanitizeWhiteboardStroke(req.body?.stroke, req.user.username);
    } catch (error) {
      return res.status(400).json({ error: error.message || 'قلم قابل ذخیره نیست.' });
    }
    room.whiteboardStrokes ||= [];
    const previousStrokes = [...room.whiteboardStrokes];
    const previousRevision = Number(room.whiteboardRevision || 0);
    room.whiteboardStrokes.push(stroke);
    if (room.whiteboardStrokes.length > MAX_WHITEBOARD_STROKES) {
      room.whiteboardStrokes.splice(0, room.whiteboardStrokes.length - MAX_WHITEBOARD_STROKES);
    }
    room.whiteboardRevision = previousRevision + 1;
    try {
      await persistStore();
    } catch (error) {
      room.whiteboardStrokes = previousStrokes;
      room.whiteboardRevision = previousRevision;
      throw error;
    }
    res.status(201).json({ stroke, revision: room.whiteboardRevision });
  }));


  app.delete('/api/rooms/:code/whiteboard/strokes/:strokeId', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomModerator(room, req.user)) return res.status(403).json({ error: 'فقط مالک یا مدیر جلسه می‌تواند قلم را برگرداند.' });
    room.whiteboardStrokes ||= [];
    const index = room.whiteboardStrokes.findIndex((stroke) => stroke.id === req.params.strokeId);
    if (index < 0) return res.status(404).json({ error: 'حرکت موردنظر دیگر روی تخته وجود ندارد.' });
    const previousRevision = Number(room.whiteboardRevision || 0);
    const [removed] = room.whiteboardStrokes.splice(index, 1);
    room.whiteboardRevision = previousRevision + 1;
    try {
      await persistStore();
    } catch (error) {
      room.whiteboardStrokes.splice(index, 0, removed);
      room.whiteboardRevision = previousRevision;
      throw error;
    }
    res.json({ removedId: removed.id, revision: room.whiteboardRevision });
  }));

  app.delete('/api/rooms/:code/whiteboard', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomModerator(room, req.user)) return res.status(403).json({ error: 'فقط مالک یا مدیر جلسه می‌تواند تخته را پاک کند.' });
    const previousStrokes = room.whiteboardStrokes || [];
    const previousRevision = Number(room.whiteboardRevision || 0);
    room.whiteboardStrokes = [];
    room.whiteboardRevision = previousRevision + 1;
    try {
      await persistStore();
    } catch (error) {
      room.whiteboardStrokes = previousStrokes;
      room.whiteboardRevision = previousRevision;
      throw error;
    }
    res.json({ cleared: true, revision: room.whiteboardRevision });
  }));


  const allowedRoomMedia = {
    '.png': { mime: 'image/png', kind: 'image' },
    '.jpg': { mime: 'image/jpeg', kind: 'image' },
    '.jpeg': { mime: 'image/jpeg', kind: 'image' },
    '.webp': { mime: 'image/webp', kind: 'image' },
    '.gif': { mime: 'image/gif', kind: 'image' },
    '.mp4': { mime: 'video/mp4', kind: 'video' },
    '.webm': { mime: 'video/webm', kind: 'video' },
    '.mp3': { mime: 'audio/mpeg', kind: 'audio' },
    '.wav': { mime: 'audio/wav', kind: 'audio' },
    '.pdf': { mime: 'application/pdf', kind: 'document' },
    '.pptx': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'document' },
  };

  const mediaUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_ROOM_MEDIA_FILE_BYTES, files: 1 },
    fileFilter: (_req, file, callback) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const definition = allowedRoomMedia[ext];
      callback(definition && definition.mime === file.mimetype
        ? null
        : new Error('فقط تصویر، ویدئو، صوت، PDF و PPTX با فرمت معتبر پذیرفته می‌شود.'), Boolean(definition && definition.mime === file.mimetype));
    },
  });

  function uploadRoomMedia(req, res, next) {
    mediaUpload.single('file')(req, res, (error) => {
      if (!error) return next();
      if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'حداکثر حجم هر فایل ۵۰ مگابایت است.' });
      return res.status(400).json({ error: error.message || 'بارگذاری فایل انجام نشد.' });
    });
  }

  function hasValidRoomMediaSignature(file, extension) {
    const data = file.buffer;
    if (extension === '.png') return data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if (extension === '.jpg' || extension === '.jpeg') return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    if (extension === '.webp') return data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP';
    if (extension === '.gif') return ['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('ascii'));
    if (extension === '.mp4') return data.length >= 12 && data.subarray(4, 8).toString('ascii') === 'ftyp';
    if (extension === '.webm') return data.subarray(0, 4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]));
    if (extension === '.mp3') return data.subarray(0, 3).toString('ascii') === 'ID3' || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0);
    if (extension === '.wav') return data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WAVE';
    if (extension === '.pdf') return data.subarray(0, 5).toString('ascii') === '%PDF-';
    if (extension === '.pptx') return data.subarray(0, 2).toString('ascii') === 'PK';
    return false;
  }

  function publicRoomMedia(file) {
    const { storageName, ...safe } = file;
    return safe;
  }

  app.get('/api/rooms/:code/files', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!await requireRoomContentAccess(req, res, room)) return;
    res.json({ files: (room.mediaFiles || []).map(publicRoomMedia) });
  }));


  app.post('/api/rooms/:code/files/link', auth(), asyncRoute((req, res) => mediaMutationQueue(async () => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomModerator(room, req.user)) return res.status(403).json({ error: 'فقط مالک یا مدیر جلسه می‌تواند آدرس فایل اضافه کند.' });

    const rawUrl = String(req.body?.url || '').trim();
    const rawName = String(req.body?.name || '').trim();
    if (!rawUrl || rawUrl.length > 2048) return res.status(400).json({ error: 'آدرس اینترنتی معتبر نیست.' });
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).json({ error: 'قالب آدرس اینترنتی معتبر نیست.' });
    }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      return res.status(400).json({ error: 'فقط آدرس عمومی HTTP یا HTTPS بدون اطلاعات ورود پذیرفته می‌شود.' });
    }
    room.mediaFiles ||= [];
    if (room.mediaFiles.length >= MAX_ROOM_MEDIA_FILES) {
      return res.status(409).json({ error: 'هر جلسه حداکثر می‌تواند ۴۰ فایل و پیوند داشته باشد.' });
    }
    const asset = {
      id: randomUUID(),
      name: (rawName || parsed.hostname).slice(0, 140),
      kind: 'link',
      mimeType: 'text/uri-list',
      size: 0,
      url: parsed.toString(),
      createdAt: new Date().toISOString(),
      createdBy: req.user.username,
      storageName: null,
    };
    room.mediaFiles.push(asset);
    try {
      await persistStore();
    } catch (error) {
      room.mediaFiles = room.mediaFiles.filter((entry) => entry.id !== asset.id);
      throw error;
    }
    res.status(201).json({ file: publicRoomMedia(asset) });
  })));

  app.post('/api/rooms/:code/files', auth(), uploadRoomMedia, asyncRoute((req, res) => mediaMutationQueue(async () => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomModerator(room, req.user)) return res.status(403).json({ error: 'فقط مالک یا مدیر جلسه می‌تواند فایل اضافه کند.' });
    if (!req.file) return res.status(400).json({ error: 'فایلی انتخاب نشده است.' });

    room.mediaFiles ||= [];
    if (room.mediaFiles.length >= MAX_ROOM_MEDIA_FILES) {
      return res.status(409).json({ error: 'هر جلسه حداکثر می‌تواند ۴۰ فایل چندرسانه‌ای داشته باشد.' });
    }
    const totalMediaBytes = (store.rooms || []).reduce((sum, entry) =>
      sum + (entry.mediaFiles || []).reduce((roomSum, item) => roomSum + Math.max(0, Number(item.size) || 0), 0), 0
    );
    if (totalMediaBytes + req.file.size > MAX_ROOM_MEDIA_TOTAL_BYTES) {
      return res.status(507).json({ error: 'سقف ۲۰۰ مگابایتی فایل‌های چندرسانه‌ای پر شده است.' });
    }
    if (!canFitSharedStorage(store.rooms, req.file.size, MAX_TOTAL_SHARED_FILE_BYTES)) {
      return res.status(507).json({ error: 'فضای مشترک فایل‌ها و ارائه‌ها به سقف امن ۴۰۰ مگابایت رسیده است.' });
    }

    const extension = path.extname(req.file.originalname || '').toLowerCase();
    const definition = allowedRoomMedia[extension];
    if (!definition || !hasValidRoomMediaSignature(req.file, extension)) {
      return res.status(400).json({ error: 'محتوای فایل با پسوند آن مطابقت ندارد.' });
    }

    const id = randomUUID();
    const roomDirectory = path.join(MEDIA_FILES_DIR, room.id);
    await mkdir(roomDirectory, { recursive: true });
    const storageName = `${id}${extension}`;
    await writeFile(path.join(roomDirectory, storageName), req.file.buffer, { flag: 'wx' });
    const asset = {
      id,
      name: path.basename(req.file.originalname).slice(0, 140),
      kind: definition.kind,
      mimeType: definition.mime,
      size: req.file.size,
      createdAt: new Date().toISOString(),
      createdBy: req.user.username,
      storageName,
    };
    room.mediaFiles.push(asset);
    try {
      await persistStore();
    } catch (error) {
      room.mediaFiles = room.mediaFiles.filter((entry) => entry.id !== id);
      await unlink(path.join(roomDirectory, storageName)).catch(() => {});
      throw error;
    }
    res.status(201).json({ file: publicRoomMedia(asset) });
  })));

  app.get('/api/rooms/:code/files/:id/download', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!await requireRoomContentAccess(req, res, room)) return;
    const file = (room.mediaFiles || []).find((entry) => entry.id === req.params.id);
    if (!file) return res.status(404).json({ error: 'فایل پیدا نشد.' });
    const fullPath = path.join(MEDIA_FILES_DIR, room.id, file.storageName);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('Content-Disposition', `inline; filename="media-${file.id}${path.extname(file.storageName)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    const stream = createReadStream(fullPath);
    stream.on('error', (error) => {
      if (!res.headersSent) res.status(error.code === 'ENOENT' ? 404 : 500).json({ error: 'خواندن فایل ممکن نشد.' });
      else res.destroy(error);
    });
    stream.pipe(res);
  }));

  app.delete('/api/rooms/:code/files/:id', auth(), asyncRoute((req, res) => mediaMutationQueue(async () => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomModerator(room, req.user)) return res.status(403).json({ error: 'فقط مالک یا مدیر جلسه می‌تواند فایل حذف کند.' });
    const index = (room.mediaFiles || []).findIndex((entry) => entry.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'فایل پیدا نشد.' });
    const [file] = room.mediaFiles.splice(index, 1);
    try {
      await persistStore();
    } catch (error) {
      room.mediaFiles.splice(index, 0, file);
      throw error;
    }
    if (file.storageName) {
      await unlink(path.join(MEDIA_FILES_DIR, room.id, file.storageName)).catch(() => {});
    }
    res.json({ deleted: true });
  })));

  app.get('/api/rooms/:code/presentations', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!await requireRoomContentAccess(req, res, room)) return;
    res.json({
      presentations: (room.presentations || []).map(({ storageName, ...item }) => item),
      activePresentationId: room.activePresentationId || null,
      activePresentationPage: Number(room.activePresentationPage || 0),
    });
  }));

  app.post('/api/rooms/:code/presentations', auth(), uploadOne, asyncRoute((req, res) => mediaMutationQueue(async () => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'فقط میزبان می‌تواند فایل ارائه بارگذاری کند.' });
    if (!req.file) return res.status(400).json({ error: 'فایلی انتخاب نشده است.' });
    room.presentations ||= [];
    if (room.presentations.length >= MAX_PRESENTATIONS_PER_ROOM) {
      return res.status(409).json({ error: 'هر جلسه حداکثر می‌تواند ۲۰ فایل ارائه داشته باشد.' });
    }
    const presentationBytes = (store.rooms || []).reduce((sum, entry) =>
      sum + (entry.presentations || []).reduce((roomSum, item) => roomSum + Math.max(0, Number(item.size) || 0), 0), 0
    );
    if (presentationBytes + req.file.size > MAX_TOTAL_PRESENTATION_BYTES) {
      return res.status(507).json({ error: 'سقف ۳۵۰ مگابایتی ارائه‌ها پر شده است؛ ابتدا فایل‌های قدیمی را حذف کنید.' });
    }
    if (!canFitSharedStorage(store.rooms, req.file.size, MAX_TOTAL_SHARED_FILE_BYTES)) {
      return res.status(507).json({ error: 'فضای مشترک فایل‌ها و ارائه‌ها به سقف امن ۴۰۰ مگابایت رسیده است.' });
    }

    const extension = path.extname(req.file.originalname || '').toLowerCase();
    const isPdf = extension === '.pdf' && req.file.buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    const isPptx = extension === '.pptx' && req.file.buffer.subarray(0, 2).toString('ascii') === 'PK';
    if (!isPdf && !isPptx) return res.status(400).json({ error: 'ساختار فایل با پسوند آن مطابقت ندارد.' });

    const id = randomUUID();
    const roomDirectory = path.join(PRESENTATION_DIR, room.id);
    await mkdir(roomDirectory, { recursive: true });
    const storageName = `${id}${extension}`;
    await writeFile(path.join(roomDirectory, storageName), req.file.buffer, { flag: 'wx' });
    const presentation = {
      id,
      name: path.basename(req.file.originalname).slice(0, 140),
      type: isPdf ? 'pdf' : 'pptx',
      mimeType: isPdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      size: req.file.size,
      createdAt: new Date().toISOString(),
      createdBy: req.user.username,
      storageName,
    };
    room.presentations ||= [];
    room.presentations.push(presentation);
    try {
      await persistStore();
    } catch (error) {
      room.presentations = room.presentations.filter((entry) => entry.id !== id);
      await unlink(path.join(roomDirectory, storageName)).catch(() => {});
      throw error;
    }
    res.status(201).json({ presentation: { ...presentation, storageName: undefined } });
  })));

  app.get('/api/rooms/:code/presentations/:id/file', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!await requireRoomContentAccess(req, res, room)) return;
    const presentation = (room.presentations || []).find((item) => item.id === req.params.id);
    if (!presentation) return res.status(404).json({ error: 'فایل ارائه پیدا نشد.' });
    const fullPath = path.join(PRESENTATION_DIR, room.id, presentation.storageName);
    res.setHeader('Content-Type', presentation.mimeType);
    res.setHeader('Content-Length', String(presentation.size));
    res.setHeader('Content-Disposition', `inline; filename="presentation.${presentation.type}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = createReadStream(fullPath);
    stream.on('error', (error) => {
      if (!res.headersSent) res.status(error.code === 'ENOENT' ? 404 : 500).json({ error: 'خواندن فایل ارائه ممکن نشد.' });
      else res.destroy(error);
    });
    stream.pipe(res);
  }));

  app.post('/api/rooms/:code/presentations/:id/activate', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'فقط میزبان می‌تواند ارائه را تغییر دهد.' });
    const id = req.params.id === 'none' ? null : req.params.id;
    if (id && !(room.presentations || []).some((item) => item.id === id)) {
      return res.status(404).json({ error: 'فایل ارائه پیدا نشد.' });
    }
    room.activePresentationId = id;
    room.activePresentationPage = 0;
    await persistStore();
    res.json({ activePresentationId: id, activePresentationPage: 0 });
  }));

  app.post('/api/rooms/:code/presentations/page', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'فقط میزبان می‌تواند صفحه ارائه را تغییر دهد.' });
    if (!room.activePresentationId) return res.status(409).json({ error: 'ارائه فعالی انتخاب نشده است.' });
    const page = Math.max(0, Math.min(2000, Math.trunc(Number(req.body?.page) || 0)));
    room.activePresentationPage = page;
    await persistStore();
    res.json({ page });
  }));

  app.delete('/api/rooms/:code/presentations/:id', auth(), asyncRoute((req, res) => mediaMutationQueue(async () => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'فقط میزبان می‌تواند فایل ارائه را حذف کند.' });
    const index = (room.presentations || []).findIndex((item) => item.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'فایل ارائه پیدا نشد.' });
    const [presentation] = room.presentations.splice(index, 1);
    const previousActiveId = room.activePresentationId;
    const previousActivePage = room.activePresentationPage;
    if (room.activePresentationId === presentation.id) {
      room.activePresentationId = null;
      room.activePresentationPage = 0;
    }
    try {
      await persistStore();
    } catch (error) {
      room.presentations.splice(index, 0, presentation);
      room.activePresentationId = previousActiveId;
      room.activePresentationPage = previousActivePage;
      throw error;
    }
    await unlink(path.join(PRESENTATION_DIR, room.id, presentation.storageName)).catch(() => {});
    res.json({ deleted: true });
  })));

  app.get('/api/rooms/:code/attendance', auth(), (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'گزارش حضور فقط برای میزبان در دسترس است.' });
    const now = Date.now();
    const entries = store.attendance.filter((entry) => entry.roomId === room.id);
    const grouped = new Map();
    for (const entry of entries) {
      const key = entry.userId || entry.identity;
      const duration = entry.leftAt
        ? Math.max(0, Math.floor((Date.parse(entry.leftAt) - Date.parse(entry.joinedAt)) / 1000))
        : Math.max(0, Math.floor((now - Date.parse(entry.joinedAt)) / 1000));
      const item = grouped.get(key) || {
        userId: entry.userId,
        identity: entry.identity,
        username: entry.username,
        joins: 0,
        totalSeconds: 0,
        firstJoinedAt: entry.joinedAt,
        lastLeftAt: null,
        currentlyConnected: false,
      };
      item.joins += 1;
      item.totalSeconds += duration;
      if (Date.parse(entry.joinedAt) < Date.parse(item.firstJoinedAt)) item.firstJoinedAt = entry.joinedAt;
      if (!entry.leftAt) item.currentlyConnected = true;
      else if (!item.lastLeftAt || Date.parse(entry.leftAt) > Date.parse(item.lastLeftAt)) item.lastLeftAt = entry.leftAt;
      grouped.set(key, item);
    }
    const participants = [...grouped.values()].sort((a, b) => Date.parse(a.firstJoinedAt) - Date.parse(b.firstJoinedAt));
    res.json({
      room: { id: room.id, title: room.title, address: room.address || room.code },
      summary: {
        uniqueParticipants: participants.length,
        totalConnections: entries.length,
        totalParticipantMinutes: Math.round(participants.reduce((sum, item) => sum + item.totalSeconds, 0) / 60),
        activeParticipants: participants.filter((item) => item.currentlyConnected).length,
      },
      participants,
    });
  });

  app.get('/api/rooms/:code/recordings', auth(), (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'مدیریت ضبط فقط برای میزبان در دسترس است.' });
    const recordings = store.recordings
      .filter((entry) => entry.roomId === room.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(safeRecording);
    res.json({ recordings });
  });

  app.post('/api/rooms/:code/recordings/start', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'فقط میزبان می‌تواند ضبط را آغاز کند.' });
    const existing = store.recordings.find((entry) =>
      entry.roomId === room.id && ['starting', 'recording', 'stopping'].includes(entry.status)
    );
    if (existing) return res.status(409).json({ error: 'در حال حاضر ضبط این جلسه فعال است.', recording: safeRecording(existing) });

    const config = getS3Config();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `${room.id}/${stamp}-${safeFileName(room.address || room.code)}.mp4`;
    const egressRequest = new StartEgressRequest({
      roomName: room.livekitRoomName,
      source: {
        case: 'template',
        value: new TemplateSource({ layout: 'grid' }),
      },
      outputs: [
        new Output({
          config: {
            case: 'file',
            value: new FileOutput({
              fileType: EncodedFileType.MP4,
              filepath: filename,
            }),
          },
        }),
      ],
      storage: new StorageConfig({
        provider: {
          case: 's3',
          value: new S3Upload({
            accessKey: config.accessKeyId,
            secret: config.secretAccessKey,
            bucket: config.bucket,
            endpoint: config.endpoint,
            region: config.region,
            forcePathStyle: true,
          }),
        },
      }),
    });
    const egressInfo = await egressClient.startEgress(egressRequest);
    const recording = {
      id: randomUUID(),
      egressId: egressInfo.egressId,
      roomId: room.id,
      title: `ضبط ${room.title}`,
      storageKey: filename,
      status: 'starting',
      createdAt: new Date().toISOString(),
      startedAt: null,
      endedAt: null,
      createdBy: req.user.id,
      error: null,
    };
    store.recordings.push(recording);
    await persistStore();
    res.status(201).json({ recording: safeRecording(recording) });
  }));

  app.post('/api/rooms/:code/recordings/:id/stop', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'فقط میزبان می‌تواند ضبط را متوقف کند.' });
    const recording = store.recordings.find((entry) => entry.id === req.params.id && entry.roomId === room.id);
    if (!recording) return res.status(404).json({ error: 'ضبط موردنظر پیدا نشد.' });
    if (!recording.egressId || !['starting', 'recording'].includes(recording.status)) {
      return res.status(409).json({ error: 'این ضبط در حال اجرا نیست.' });
    }
    await egressClient.stopEgress(recording.egressId);
    recording.status = 'stopping';
    await persistStore();
    res.json({ recording: safeRecording(recording) });
  }));

  app.get('/api/rooms/:code/recordings/:id/download', auth(), asyncRoute(async (req, res) => {
    const room = roomFor(store, req.params.code);
    if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
    if (!isRoomOwner(room, req.user)) return res.status(403).json({ error: 'دانلود ضبط فقط برای میزبان در دسترس است.' });
    const recording = store.recordings.find((entry) =>
      entry.id === req.params.id && entry.roomId === room.id
    );
    if (!recording) return res.status(404).json({ error: 'ضبط موردنظر پیدا نشد.' });
    if (recording.status !== 'complete') return res.status(409).json({ error: 'فایل ضبط هنوز آماده دانلود نیست.' });
    const config = getS3Config();
    const s3 = createS3Client(config);
    const url = await getSignedUrl(s3, new GetObjectCommand({
      Bucket: config.bucket,
      Key: recording.storageKey,
      ResponseContentType: 'video/mp4',
      ResponseContentDisposition: `attachment; filename="${safeFileName(recording.title)}.mp4"`,
    }), { expiresIn: 15 * 60 });
    res.json({ url, expiresIn: 900 });
  }));
}
