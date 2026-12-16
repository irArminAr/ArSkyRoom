import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import { cleanupRoomAssets, registerMeetingFeatureRoutes } from './features.js';
import { getRoomRole, getRoomPublishPolicy, mediaSourcesForPermission } from './permissions.js';
import { toPublicRoom } from './room-public.js';
import { createSerialWriteQueue } from './persistence.js';
import { hydrateStoreState } from './store-state.js';
import { createRegistrationQueue, normalizeUsername } from './registration.js';
import { createCloudflareIceServers } from './turn.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');
const PORT = Number(process.env.PORT || 4000);
const JWT_SECRET = process.env.JWT_SECRET || 'local-only-change-me-before-deploying';
const LIVEKIT_URL = process.env.LIVEKIT_URL || 'ws://localhost:7880';
const LIVEKIT_HTTP_URL = LIVEKIT_URL.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:');
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || 'devkey';
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || 'secret';
const roomService = new RoomServiceClient(LIVEKIT_HTTP_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET);

let store = { users: [], rooms: [] };
const enqueueWrite = createSerialWriteQueue();
const runRegistration = createRegistrationQueue();

async function initStore() {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    const persistedStore = JSON.parse(await readFile(DATA_FILE, 'utf8'));
    if (!Array.isArray(persistedStore.users) || !Array.isArray(persistedStore.rooms)) throw new Error('Invalid data store');
    hydrateStoreState(store, persistedStore);
    store.attendance = Array.isArray(store.attendance) ? store.attendance : [];
    store.recordings = Array.isArray(store.recordings) ? store.recordings : [];
    store.webhookEvents = Array.isArray(store.webhookEvents) ? store.webhookEvents : [];
    // Migrate the first prototype's name/email accounts to username-only accounts.
    const seenUsernames = new Set();
    store.users = store.users.map((user) => {
      let username = normalizeUsername(user.username || user.name || user.email?.split('@')[0] || '').replace(/\s+/gu, '_').replace(/[^\p{L}\p{N}_.-]/gu, '');
      if (!/^[\p{L}\p{N}_.-]{3,24}$/u.test(username) || seenUsernames.has(username)) {
        username = `user${String(user.id || randomUUID()).replace(/[^a-f0-9]/gi, '').slice(0, 8)}`.toLowerCase();
      }
      seenUsernames.add(username);
      return { ...user, username, name: undefined, email: undefined };
    });
    store.rooms = store.rooms.map((room) => ({
      ...room,
      // Existing random room codes remain valid; new rooms use their chosen address as code.
      lastActivityAt: room.lastActivityAt || room.createdAt || new Date().toISOString(),
      adminUserIds: Array.isArray(room.adminUserIds) ? room.adminUserIds : [],
      mediaFiles: Array.isArray(room.mediaFiles) ? room.mediaFiles : [],
      bannedUserIds: Array.isArray(room.bannedUserIds) ? room.bannedUserIds : [],
      moderationLog: Array.isArray(room.moderationLog) ? room.moderationLog : [],
      permissionRequests: Array.isArray(room.permissionRequests) ? room.permissionRequests : [],
      mediaGrantsByIdentity: room.mediaGrantsByIdentity && typeof room.mediaGrantsByIdentity === 'object' ? room.mediaGrantsByIdentity : {},
      mediaGrantsByUserId: room.mediaGrantsByUserId && typeof room.mediaGrantsByUserId === 'object' ? room.mediaGrantsByUserId : {},
      mediaRestrictionsByUserId: room.mediaRestrictionsByUserId && typeof room.mediaRestrictionsByUserId === 'object' ? room.mediaRestrictionsByUserId : {},
      chatMessages: Array.isArray(room.chatMessages) ? room.chatMessages : [],
      presentations: Array.isArray(room.presentations) ? room.presentations : [],
      whiteboardStrokes: Array.isArray(room.whiteboardStrokes) ? room.whiteboardStrokes : [],
      activePresentationId: room.activePresentationId || null,
      activePresentationPage: Number(room.activePresentationPage || 0),
    }));
    // Migrate accepted media permissions from transient LiveKit identities to user IDs.
    for (const room of store.rooms) {
      room.mediaGrantsByUserId ||= {};
      for (const request of room.permissionRequests || []) {
        if (request.status !== 'accepted' || !request.targetUserId) continue;
        const sources = mediaSourcesForPermission(request.permission);
        if (!sources.length) continue;
        const current = Array.isArray(room.mediaGrantsByUserId[request.targetUserId])
          ? room.mediaGrantsByUserId[request.targetUserId]
          : [];
        room.mediaGrantsByUserId[request.targetUserId] = [...new Set([...current, ...sources])];
      }
    }

    // Migrate old member accounts to the least-privileged default role.
    store.users = store.users.map((user) => ({ ...user, role: user.role === 'admin' ? 'admin' : 'default' }));
    await persistStore();
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Starting with a fresh local data store:', error.message);
    hydrateStoreState(store, { users: [], rooms: [] });
    await persistStore();
  }
}

function persistStore() {
  return enqueueWrite(async () => {
    const temp = `${DATA_FILE}.tmp`;
    await writeFile(temp, JSON.stringify(store, null, 2), 'utf8');
    await rename(temp, DATA_FILE);
  });
}

const app = express();
app.disable('x-powered-by');
// Railway terminates the public connection in one trusted proxy hop.
app.set('trust proxy', 1);
app.use(helmet({ crossOriginEmbedderPolicy: false }));
app.use(cors({ origin: (process.env.FRONTEND_ORIGIN || 'http://localhost:5173').split(',').map((v) => v.trim()), credentials: false }));
app.use(express.json({
  limit: '1mb',
  // LiveKit webhook signatures cover the exact raw body; leave its content untouched for express.raw().
  type: (req) => !req.path.startsWith('/api/livekit/webhook')
    && Boolean(req.is(['application/json', 'application/*+json'])),
}));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const safeUser = ({ id, username, role, createdAt }) => ({ id, username, role: role === 'admin' ? 'admin' : 'default', createdAt });
const signToken = (user) => jwt.sign({ sub: user.id }, JWT_SECRET, { expiresIn: '7d', issuer: 'arskyroom' });

function auth(required = true) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!bearer) return required ? res.status(401).json({ error: 'برای ادامه وارد حساب کاربری شوید.' }) : next();
    try {
      const payload = jwt.verify(bearer, JWT_SECRET, { issuer: 'arskyroom' });
      const user = store.users.find((entry) => entry.id === payload.sub);
      if (!user) return res.status(401).json({ error: 'نشست شما معتبر نیست؛ دوباره وارد شوید.' });
      req.user = user;
      next();
    } catch {
      return res.status(401).json({ error: 'نشست شما منقضی یا نامعتبر است.' });
    }
  };
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'دسترسی مدیر لازم است.' });
  next();
}

function normalizeRoomAddress(value) {
  return String(value || '').normalize('NFC').trim().toLocaleLowerCase('fa-IR')
    .replace(/[\s_]+/gu, '-')
    .replace(/[^\p{L}\p{N}-]/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

const ROOM_IDLE_LIMIT_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_ROOMS_PER_USER = 4;

async function removeInactiveRooms() {
  const cutoff = Date.now() - ROOM_IDLE_LIMIT_MS;
  const expired = store.rooms.filter((room) => {
    const lastUsed = Date.parse(room.lastActivityAt || room.createdAt || 0);
    return Number.isFinite(lastUsed) && lastUsed < cutoff;
  });
  if (!expired.length) return 0;

  const expiredIds = new Set();
  for (const room of expired) {
    try {
      const liveRooms = await roomService.listRooms([room.livekitRoomName]);
      const liveRoom = liveRooms.find((entry) => entry.name === room.livekitRoomName);
      if (!liveRoom) {
        expiredIds.add(room.id);
        continue;
      }
      if (Number(liveRoom.numParticipants) > 0) {
        // A meeting with connected participants is active, even if nobody requested a fresh token recently.
        room.lastActivityAt = new Date().toISOString();
        continue;
      }
      await roomService.deleteRoom(room.livekitRoomName);
      expiredIds.add(room.id);
    } catch (error) {
      // Do not delete metadata when LiveKit cannot be checked; retry during the next cleanup cycle.
      console.warn(`Could not verify or delete LiveKit room ${room.livekitRoomName}:`, error.message);
    }
  }
  if (!expiredIds.size) {
    if (expired.some((room) => room.lastActivityAt && Date.parse(room.lastActivityAt) > cutoff)) await persistStore();
    return 0;
  }
  const removedRooms = store.rooms.filter((room) => expiredIds.has(room.id));
  for (const room of removedRooms) {
    const roomRecordings = store.recordings.filter((entry) => entry.roomId === room.id);
    await cleanupRoomAssets(room.id, roomRecordings);
  }
  store.rooms = store.rooms.filter((room) => !expiredIds.has(room.id));
  store.attendance = store.attendance.filter((entry) => !expiredIds.has(entry.roomId));
  store.recordings = store.recordings.filter((entry) => !expiredIds.has(entry.roomId));
  await persistStore();
  console.log(`Removed ${expiredIds.size} inactive room(s) and their stored assets.`);
  return expiredIds.size;
}


app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'Ar SkyRoom API', version: '0.2.0' }));
app.get('/api/health/ready', asyncRoute(async (_req, res) => {
  await roomService.listRooms();
  res.json({ status: 'ready', service: 'Ar SkyRoom API', media: 'LiveKit connected' });
}));

app.post('/api/auth/register', asyncRoute(async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password || '');
  const confirmPassword = String(req.body?.confirmPassword || '');
  if (!/^[\p{L}\p{N}_.-]{3,24}$/u.test(username)) {
    return res.status(400).json({ error: 'نام کاربری باید ۳ تا ۲۴ نویسه و شامل حروف، عدد، نقطه، خط تیره یا زیرخط باشد.' });
  }
  if (password.length < 8) return res.status(400).json({ error: 'رمز عبور باید حداقل ۸ نویسه باشد.' });
  if (password !== confirmPassword) return res.status(400).json({ error: 'تکرار رمز عبور با رمز اصلی یکسان نیست.' });

  await runRegistration(async () => {
    // The check, password hash and insert are serialized so simultaneous requests
    // cannot register the same normalized username with different passwords.
    if (store.users.some((user) => normalizeUsername(user.username) === username)) {
      return res.status(409).json({ error: 'این نام کاربری قبلاً ثبت شده است. با همان حساب وارد شوید.' });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const user = {
      id: randomUUID(), username, passwordHash,
      role: store.users.length === 0 ? 'admin' : 'default',
      createdAt: new Date().toISOString(),
    };
    store.users.push(user);
    try {
      await persistStore();
    } catch (error) {
      store.users = store.users.filter((entry) => entry.id !== user.id);
      throw error;
    }
    return res.status(201).json({ token: signToken(user), user: safeUser(user) });
  });
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password || '');
  const user = store.users.find((entry) => normalizeUsername(entry.username) === username);
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است.' });
  }
  res.json({ token: signToken(user), user: safeUser(user) });
}));

app.get('/api/me', auth(), (req, res) => res.json({ user: safeUser(req.user) }));


app.post('/api/rooms/:code/ice-servers', auth(), asyncRoute(async (req, res) => {
  const requestedAddress = normalizeRoomAddress(req.params.code);
  const room = store.rooms.find((entry) => normalizeRoomAddress(entry.address || entry.code) === requestedAddress);
  if (!room) return res.status(404).json({ error: 'اتاق موردنظر پیدا نشد.' });
  if ((room.bannedUserIds || []).includes(req.user.id)) {
    return res.status(403).json({ error: 'دسترسی شما به این جلسه توسط مالک مسدود شده است.' });
  }
  const inviteCode = normalizeRoomAddress(req.body?.inviteCode || '');
  if (room.visibility === 'private' && room.ownerId !== req.user.id &&
      inviteCode !== normalizeRoomAddress(room.address || room.code)) {
    return res.status(403).json({ error: 'برای دریافت تنظیمات اتصال این جلسه به لینک دعوت نیاز دارید.' });
  }

  try {
    const result = await createCloudflareIceServers();
    res.set('Cache-Control', 'no-store');
    res.json(result);
  } catch (error) {
    console.warn('Cloudflare TURN credentials could not be generated:', error.message);
    res.status(503).json({ error: 'مسیر جایگزین اتصال رسانه موقتاً در دسترس نیست. دوباره تلاش کنید.' });
  }
}));

app.get('/api/rooms', auth(), asyncRoute(async (req, res) => {
  await removeInactiveRooms();
  const rooms = store.rooms
    .filter((room) => room.ownerId === req.user.id || room.visibility === 'public')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(toPublicRoom);
  res.json({ rooms });
}));

app.post('/api/rooms', auth(), asyncRoute(async (req, res) => {
  await removeInactiveRooms();
  const title = String(req.body?.title || '').trim().slice(0, 90);
  const address = normalizeRoomAddress(req.body?.address || req.body?.slug || '');
  const description = String(req.body?.description || '').trim().slice(0, 280);
  const maxParticipants = Math.min(100, Math.max(2, Number(req.body?.maxParticipants) || 20));
  const visibility = req.body?.visibility === 'public' ? 'public' : 'private';
  if (title.length < 3) return res.status(400).json({ error: 'عنوان جلسه باید حداقل ۳ نویسه باشد.' });
  if (address.length < 3 || address.length > 50 || !/^[\p{L}\p{N}](?:[\p{L}\p{N}-]{1,48}[\p{L}\p{N}])?$/u.test(address)) {
    return res.status(400).json({ error: 'نشانی جلسه باید ۳ تا ۵۰ نویسه و فقط شامل حروف، عدد و خط تیره باشد.' });
  }
  const ownedRoomCount = store.rooms.filter((room) => room.ownerId === req.user.id).length;
  if (ownedRoomCount >= MAX_ROOMS_PER_USER) {
    return res.status(409).json({ error: 'هر کاربر حداکثر می‌تواند ۴ جلسه فعال داشته باشد. یکی از جلسه‌ها پس از ۳ روز عدم استفاده خودکار حذف می‌شود.' });
  }
  if (['login', 'dashboard', 'admin', 'room', 'api', 'assets', 'favicon.ico', 'robots.txt', 'sitemap.xml', 'manifest.json'].includes(address) || store.rooms.some((room) => normalizeRoomAddress(room.address || room.code) === address)) {
    return res.status(409).json({ error: 'این نشانی رزرو شده یا قبلاً برای جلسه دیگری انتخاب شده است.' });
  }
  const id = randomUUID();
  const now = new Date().toISOString();
  const room = {
    id, code: address, address, title, description, maxParticipants, visibility,
    ownerId: req.user.id, ownerName: req.user.username,
    adminUserIds: [], bannedUserIds: [], moderationLog: [], permissionRequests: [], mediaGrantsByIdentity: {}, mediaGrantsByUserId: {}, mediaRestrictionsByUserId: {}, chatMessages: [], mediaFiles: [],
    livekitRoomName: `arskyroom-${id}`,
    createdAt: now, lastActivityAt: now,
  };

  // Reserve the room in the store before awaiting LiveKit, preventing parallel requests from exceeding the limit.
  store.rooms.push(room);
  try {
    await persistStore();
  } catch (error) {
    store.rooms = store.rooms.filter((entry) => entry.id !== id);
    throw error;
  }
  try {
    await roomService.createRoom({ name: room.livekitRoomName, maxParticipants });
  } catch (error) {
    store.rooms = store.rooms.filter((entry) => entry.id !== id);
    await persistStore();
    throw error;
  }
  res.status(201).json({ room: toPublicRoom(room) });
}));

app.get('/api/rooms/:code', auth(), (req, res) => {
  const requestedAddress = normalizeRoomAddress(req.params.code);
  const room = store.rooms.find((entry) => normalizeRoomAddress(entry.address || entry.code) === requestedAddress);
  if (!room) return res.status(404).json({ error: 'اتاق موردنظر پیدا نشد.' });
  // Keep the room response limited to fields intended for client display.
  res.json({ room: toPublicRoom(room) });
});

app.post('/api/rooms/:code/token', auth(), asyncRoute(async (req, res) => {
  const requestedAddress = normalizeRoomAddress(req.params.code);
  const room = store.rooms.find((entry) => normalizeRoomAddress(entry.address || entry.code) === requestedAddress);
  if (!room) return res.status(404).json({ error: 'اتاق موردنظر پیدا نشد.' });
  if ((room.bannedUserIds || []).includes(req.user.id)) return res.status(403).json({ error: 'دسترسی شما به این جلسه توسط مالک مسدود شده است.' });
  const inviteCode = normalizeRoomAddress(req.body?.inviteCode || '');
  if (room.visibility === 'private' && room.ownerId !== req.user.id && inviteCode !== normalizeRoomAddress(room.address || room.code)) {
    return res.status(403).json({ error: 'برای ورود به این اتاق به لینک دعوت نیاز دارید.' });
  }
  room.lastActivityAt = new Date().toISOString();
  await persistStore();
  const activeRooms = await roomService.listRooms([room.livekitRoomName]);
  if (activeRooms.length === 0) {
    await roomService.createRoom({ name: room.livekitRoomName, maxParticipants: room.maxParticipants });
  }
  const identity = `${req.user.id.slice(0, 8)}-${randomBytes(4).toString('hex')}`;
  const meetingRole = getRoomRole(room, req.user);
  const publishPolicy = getRoomPublishPolicy(room, req.user);
  const accessToken = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
    identity,
    name: req.user.username,
    ttl: '2h',
    metadata: JSON.stringify({ userId: req.user.id, username: req.user.username, role: meetingRole, accountRole: req.user.role }),
  });
  // Default participants can publish only approved sources; owner mutes survive reconnects.
  accessToken.addGrant({
    roomJoin: true,
    room: room.livekitRoomName,
    ...publishPolicy,
    canSubscribe: true,
    canPublishData: true,
  });
  const token = await accessToken.toJwt();
  res.json({ token, serverUrl: LIVEKIT_URL, role: meetingRole, room: { id: room.id, code: room.code, title: room.title } });
}));

app.put('/api/rooms/:code/roles/:userId', auth(), asyncRoute(async (req, res) => {
  const room = store.rooms.find((entry) => normalizeRoomAddress(entry.address || entry.code) === normalizeRoomAddress(req.params.code));
  if (!room) return res.status(404).json({ error: 'اتاق موردنظر پیدا نشد.' });
  if (room.ownerId !== req.user.id) return res.status(403).json({ error: 'فقط مالک جلسه می‌تواند مدیر تعیین کند.' });
  const target = store.users.find((entry) => entry.id === req.params.userId);
  if (!target) return res.status(404).json({ error: 'کاربر پیدا نشد.' });
  if (target.id === room.ownerId) return res.status(409).json({ error: 'نقش مالک جلسه قابل تغییر نیست.' });
  const nextRole = req.body?.role === 'admin' ? 'admin' : req.body?.role === 'default' ? 'default' : null;
  if (!nextRole) return res.status(400).json({ error: 'نقش باید admin یا default باشد.' });

  const previousAdminIds = [...(room.adminUserIds || [])];
  const previousUserGrantExists = Object.hasOwn(room.mediaGrantsByUserId || {}, target.id);
  const previousUserGrant = [...(room.mediaGrantsByUserId?.[target.id] || [])];
  const previousIdentityGrants = { ...(room.mediaGrantsByIdentity || {}) };
  const previousRequests = (room.permissionRequests || []).map((request) => ({
    request,
    status: request.status,
    respondedAt: request.respondedAt,
  }));
  const participants = await roomService.listParticipants(room.livekitRoomName);
  const targetParticipants = participants.filter((participant) => {
    try { return JSON.parse(participant.metadata || '{}').userId === target.id; }
    catch { return false; }
  });
  const nextAdminIds = new Set(previousAdminIds);
  if (nextRole === 'admin') nextAdminIds.add(target.id);
  else nextAdminIds.delete(target.id);

  const policyRoom = {
    ...room,
    adminUserIds: [...nextAdminIds],
    mediaGrantsByUserId: { ...(room.mediaGrantsByUserId || {}) },
  };
  if (nextRole === 'default') delete policyRoom.mediaGrantsByUserId[target.id];
  const nextPolicy = getRoomPublishPolicy(policyRoom, target);
  const previousRole = getRoomRole(room, target);
  const previousPolicy = getRoomPublishPolicy(room, target);
  const changedAt = new Date().toISOString();
  const updatedParticipants = [];

  try {
    for (const participant of targetParticipants) {
      await roomService.updateParticipant(room.livekitRoomName, participant.identity, {
        metadata: JSON.stringify({
          userId: target.id,
          username: target.username,
          role: nextRole,
          accountRole: target.role,
        }),
        permission: {
          ...nextPolicy,
          canSubscribe: true,
          canPublishData: true,
        },
      });
      updatedParticipants.push(participant);
    }

    room.adminUserIds = [...nextAdminIds];
    room.mediaGrantsByUserId ||= {};
    room.mediaRestrictionsByUserId ||= {};
    if (nextRole === 'default') delete room.mediaGrantsByUserId[target.id];
    room.mediaGrantsByIdentity ||= {};
    for (const participant of targetParticipants) delete room.mediaGrantsByIdentity[participant.identity];

    room.permissionRequests ||= [];
    for (const request of room.permissionRequests) {
      if (
        (request.targetUserId === target.id || request.requesterUserId === target.id) &&
        (request.status === 'pending' || request.status === 'accepted')
      ) {
        request.status = 'revoked';
        request.respondedAt = changedAt;
      }
    }
    await persistStore();
  } catch (error) {
    room.adminUserIds = previousAdminIds;
    room.mediaGrantsByUserId ||= {};
    if (previousUserGrantExists) room.mediaGrantsByUserId[target.id] = previousUserGrant;
    else delete room.mediaGrantsByUserId[target.id];
    room.mediaGrantsByIdentity = previousIdentityGrants;
    for (const saved of previousRequests) {
      saved.request.status = saved.status;
      saved.request.respondedAt = saved.respondedAt;
    }

    await Promise.allSettled(updatedParticipants.map((participant) =>
      roomService.updateParticipant(room.livekitRoomName, participant.identity, {
        metadata: JSON.stringify({
          userId: target.id,
          username: target.username,
          role: previousRole,
          accountRole: target.role,
        }),
        permission: {
          ...previousPolicy,
          canSubscribe: true,
          canPublishData: true,
        },
      })
    ));
    throw error;
  }

  res.json({ userId: target.id, role: nextRole });
}));

app.delete('/api/rooms/:code', auth(), asyncRoute(async (req, res) => {
  const room = store.rooms.find((entry) => normalizeRoomAddress(entry.address || entry.code) === normalizeRoomAddress(req.params.code));
  if (!room) return res.status(404).json({ error: 'جلسه پیدا نشد.' });
  if (room.ownerId !== req.user.id) return res.status(403).json({ error: 'فقط مالک این جلسه می‌تواند آن را ببندد.' });
  await roomService.deleteRoom(room.livekitRoomName);
  const recordings = store.recordings.filter((entry) => entry.roomId === room.id);
  await cleanupRoomAssets(room.id, recordings);
  store.rooms = store.rooms.filter((entry) => entry.id !== room.id);
  store.attendance = (store.attendance || []).filter((entry) => entry.roomId !== room.id);
  store.recordings = (store.recordings || []).filter((entry) => entry.roomId !== room.id);
  await persistStore();
  res.json({ closed: true });
}));

app.get('/api/admin/overview', auth(), requireAdmin, (_req, res) => {
  res.json({
    users: store.users.map(safeUser),
    rooms: store.rooms.map((room) => ({ id: room.id, code: room.code, address: room.address || room.code, title: room.title, ownerName: room.ownerName, visibility: room.visibility, createdAt: room.createdAt, lastActivityAt: room.lastActivityAt })),
    stats: { users: store.users.length, rooms: store.rooms.length, admins: store.users.filter((u) => u.role === 'admin').length },
  });
});

// Room collaboration modules: cloud recording, shared presentations, whiteboard and attendance.
registerMeetingFeatureRoutes(app, { express, store, persistStore, auth, asyncRoute, roomService });

app.use('/api', (_req, res) => res.status(404).json({ error: 'مسیر API پیدا نشد.' }));
app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: 'خطای داخلی سرور. گزارش خطا در ترمینال ثبت شد.' });
});

await initStore();
await removeInactiveRooms();
setInterval(() => { removeInactiveRooms().catch((error) => console.error('Inactive room cleanup failed:', error)); }, 15 * 60 * 1000).unref();
app.listen(PORT, () => {
  console.log(`Ar SkyRoom API listening on http://localhost:${PORT}`);
  if (JWT_SECRET === 'local-only-change-me-before-deploying') console.warn('WARNING: using development JWT_SECRET. Set a strong secret before public deployment.');
});
