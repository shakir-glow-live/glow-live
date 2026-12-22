// Glow Live — standalone deployable version
// Owner/admin: Shakir. Host 60% / owner 40%. 100 coins = 2.85 SAR.
// TEST MODE: no real payment gateway. Coin purchases and withdrawals are
// recorded in-app for admin approval only. No real money moves.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'Shakir_live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

const GIFTS = [
  { id: 'rose', name: 'Rose', emoji: '🌹', coins: 5 },
  { id: 'heart', name: 'Heart', emoji: '❤️', coins: 10 },
  { id: 'kiss', name: 'Kiss', emoji: '💋', coins: 15 },
  { id: 'perfume', name: 'Perfume', emoji: '🧴', coins: 50 },
  { id: 'diamond', name: 'Diamond', emoji: '💎', coins: 100 },
  { id: 'ring', name: 'Diamond Ring', emoji: '💍', coins: 300 },
  { id: 'car', name: 'Sports Car', emoji: '🏎️', coins: 500 },
  { id: 'lion', name: 'Lion', emoji: '🦁', coins: 1000 },
  { id: 'rocket', name: 'Rocket', emoji: '🚀', coins: 5000 },
  { id: 'castle', name: 'Castle', emoji: '🏰', coins: 10000 },
  { id: 'yacht', name: 'Luxury Yacht', emoji: '🛥️', coins: 20000 },
  { id: 'crown', name: 'Royal Crown', emoji: '👑', coins: 50000 },
];
// 100 coins = 2.85 SAR, packs proportional
const PACKS = [100, 550, 1200, 6500, 14000, 30000].map(c => ({ coins: c, sar: +(c * 0.0285).toFixed(2) }));
const SETTINGS = {
  coinSar: 0.0285,            // 100 coins = 2.85 SAR
  hostPct: 60, ownerPct: 40,
  diamondSar: 0.0285,         // host gets 60 diamonds per 100-coin gift = 1.71 SAR (60%)
  minWithdrawDiamonds: 60,    // withdraw from one 100-coin gift
  withdrawFeePct: 2,
  welcomeCoins: 500,
  testMode: true,
};
const SOUNDS=[
 {id:'none',name:'No sound',notes:[]},{id:'glow-pop',name:'Glow Pop (original)',notes:[523,659,784]},
 {id:'star-chime',name:'Star Chime (original)',notes:[880,1175,1568]},{id:'night-beat',name:'Night Beat (original)',notes:[220,220,330,440]},
 {id:'rose-waltz',name:'Rose Waltz (original)',notes:[392,494,587]},{id:'pk-energy',name:'PK Energy (original)',notes:[330,415,494,659]}];
const WITHDRAW_METHODS = ['EasyPaisa', 'JazzCash', 'Bank Transfer', 'PayPal', 'Wise', 'SEPA (Europe)', 'UK Bank', 'US Bank'];

// ---------- storage: Postgres if DATABASE_URL, else JSON file ----------
let db = null;
let pgPool = null;
function emptyState() {
  return { users: [], streams: [], comments: [], messages: [], transactions: [], withdrawals: [], reports: [], follows: [], followRequests: [], blocks: [], calls: [], posts: [], pks: [], pkQueue: [], cohosts: [], notifications: [], supportTickets: [], replays: [], giftTotals: {}, ownerRevenueSar: 0, adminSettings: { hostPct: 60, ownerPct: 40, giftPrices: {} }, seq: 1 };
}
async function loadState() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    pgPool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    await pgPool.query('CREATE TABLE IF NOT EXISTS glow_state (id int PRIMARY KEY, data jsonb NOT NULL)');
    const r = await pgPool.query('SELECT data FROM glow_state WHERE id=1');
    if (r.rows.length) return r.rows[0].data;
    const s = emptyState();
    await pgPool.query('INSERT INTO glow_state (id,data) VALUES (1,$1)', [JSON.stringify(s)]);
    return s;
  }
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return emptyState(); }
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      if (pgPool) await pgPool.query('UPDATE glow_state SET data=$1 WHERE id=1', [JSON.stringify(db)]);
      else { fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DATA_FILE + '.tmp', DATA_FILE); }
    } catch (e) { console.error('save failed', e.message); }
  }, 50);
}

// ---------- helpers ----------
const id = () => db.seq++;
const now = () => Date.now();
function hashPw(pw, salt) { return crypto.scryptSync(pw, salt, 64).toString('hex'); }
function defaultSettings() {
  return { privateAccount: false, messagePrivacy: 'everyone', notifications: true, language: 'en' };
}
function ensureUser(u) {
  if (!u.settings) u.settings = defaultSettings();
  else u.settings = { ...defaultSettings(), ...u.settings };
  u.settings.language = 'en'; // Glow Live UI is English only, for users worldwide
  if (u.videoCallTarget === undefined) u.videoCallTarget = 500;
  if (u.points === undefined) u.points = 0; // double-tap points: NOT coins/diamonds/money
  if (u.avatarUrl === undefined) u.avatarUrl = ''; // profile photo data URL ('' = initial avatar)
  if (u.bio === undefined) u.bio = '';
  if (!u.providerIds) u.providerIds = {}; // { google: sub, facebook: id } — never public
  if (!Array.isArray(u.savedPostIds)) u.savedPostIds = [];
  if (u.role === undefined) u.role = u.isAdmin ? 'owner' : 'user';
  if (u.lastSeenAt === undefined) u.lastSeenAt = u.createdAt || 0;
  if (u.profileComplete === undefined)
    u.profileComplete = !!(u.isAdmin || (u.gender && u.dob && u.phone));
  return u;
}
function makeUser(u) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { id: id(), coins: SETTINGS.welcomeCoins, diamonds: 0, balanceSar: 0, followers: 0, following: 0,
    banned: false, isAdmin: false, videoCallTarget: 500, points: 0, avatarUrl: '', online: true, createdAt: now(), settings: defaultSettings(),
    salt, pwHash: hashPw(u.password, salt), ...u, password: undefined };
}
// Public view of another user: never expose password data, sessions, or private contact details.
function publicUser(u) {
  if (!u) return null;
  ensureUser(u);
  const { pwHash, salt, sessions, email, phone, dob, coins, diamonds, balanceSar, providerIds, savedPostIds, lastSeenAt, suspendedUntil, flaggedFake, ...rest } = u;
  return { ...rest, online: now() - (u.lastSeenAt || 0) < 120000, settings: { privateAccount: !!u.settings.privateAccount } };
}
// Own view (and admin view): includes own contact details + full settings, never password data/sessions.
function ownUser(u) {
  if (!u) return null;
  ensureUser(u);
  const { pwHash, salt, sessions, ...rest } = u; return rest;
}
function isFollowing(fromId, toId) { return db.follows.some(f => f.from === fromId && f.to === toId); }
function isBlockedEither(a, b) { return db.blocks.some(x => (x.from === a && x.to === b) || (x.from === b && x.to === a)); }
function blockedByMe(meId, otherId) { return db.blocks.some(x => x.from === meId && x.to === otherId); }
function canSeePrivate(me, u) {
  return !u.settings || !u.settings.privateAccount || me.id === u.id || me.isAdmin || isFollowing(me.id, u.id);
}
// Search / Discover card for an account. Private accounts that the viewer
// cannot see yet return only a basic card (photo, name, @username, follower
// count) so people can find them by name and send a follow request, without
// exposing bio, country, posts or live room.
function searchCard(me, u) {
  ensureUser(u);
  const visible = canSeePrivate(me, u);
  const live = visible ? db.streams.find(s => s.live && s.hostId === u.id) : null;
  const base = { id: u.id, displayName: u.displayName, username: u.username, avatarUrl: u.avatarUrl || '',
    followers: u.followers, following: u.following, points: u.points || 0, isAdmin: !!u.isAdmin,
    isSelf: u.id === me.id, isFollowing: isFollowing(me.id, u.id), isBlocked: blockedByMe(me.id, u.id),
    followRequested: (db.followRequests || []).some(r => r.from === me.id && r.to === u.id),
    isPrivate: !!u.settings.privateAccount, visible,
    live: !!live, liveStreamId: live ? live.id : null,
    settings: { privateAccount: !!u.settings.privateAccount } };
  return visible ? { ...publicUser(u), ...base } : base;
}
function slimStream(me, s) {
  const host = db.users.find(u => u.id === s.hostId);
  return { id: s.id, hostId: s.hostId, title: s.title, mode: s.mode, entryCoins: s.entryCoins,
    live: !!s.live, viewerCount: (s.viewers || []).length, likes: s.likes || 0, points: s.points || 0,
    startedAt: s.startedAt, host: host ? searchCard(me, host) : null,
    pk: pkForStream(s, me), cohost: cohostForStream(s, me) };
}
// Persistent login: log in ONCE, stay logged in. Sessions last 1 year and
// are extended (refreshed) on use, so an active user is never asked to log
// in again. The token lives in an HttpOnly cookie AND is returned to the
// client, which stores it in localStorage and sends it as a Bearer token —
// that survives WebView/PWA cookie loss, app close/reopen and restarts.
// Only an explicit Logout, a ban, or a password change ends a session.
const SESSION_MAX_AGE_SEC = 365 * 24 * 60 * 60; // 1 year
const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_SEC * 1000;
function normalizeSessions(u) {
  const t = now();
  u.sessions = (u.sessions || []).map(x => typeof x === 'string'
    ? { t: x, createdAt: t, lastSeenAt: t, expiresAt: t + SESSION_MAX_AGE_MS } // legacy token: upgrade, do not log out
    : x).filter(x => x && x.t && (!x.expiresAt || x.expiresAt > t));
  return u.sessions;
}
function sessionToken(userId) {
  const t = crypto.randomBytes(32).toString('hex');
  const u = db.users.find(x => x.id === userId);
  normalizeSessions(u);
  u.sessions.push({ t, createdAt: now(), lastSeenAt: now(), expiresAt: now() + SESSION_MAX_AGE_MS });
  u.sessions = u.sessions.slice(-20); // up to 20 devices; a new login never kicks out the phone
  save();
  return t;
}
function requestSessionToken(req) {
  const auth = String(req.headers.authorization || '');
  const bearer = auth.match(/^Bearer\s+([a-f0-9]{32,})$/i);
  if (bearer) return bearer[1];
  const hdr = String(req.headers['x-glow-session'] || '');
  if (/^[a-f0-9]{32,}$/i.test(hdr)) return hdr;
  const m = String(req.headers.cookie || '').match(/glow_session=([a-f0-9]+)/);
  return m ? m[1] : null;
}
function sessionCookie(t, req) {
  const proto = String((req && req.headers['x-forwarded-proto']) || '');
  const secure = proto === 'https' || /^https:/.test(process.env.APP_BASE_URL || '');
  return `glow_session=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SEC}` + (secure ? '; Secure' : '');
}
function authUser(req) {
  const token = requestSessionToken(req);
  if (!token) return null;
  for (const u of db.users) {
    const sess = normalizeSessions(u).find(x => x.t === token);
    if (!sess) continue;
    if (u.banned && !u.isAdmin) return null;
    // Refresh/extend on use (throttled to once a day) — sliding 1-year expiry.
    if (now() - (sess.lastSeenAt || 0) > 24 * 60 * 60 * 1000) {
      sess.lastSeenAt = now();
      sess.expiresAt = now() + SESSION_MAX_AGE_MS;
      req._sessionRefreshed = token;
      save();
    }
    if (now() - (u.lastSeenAt || 0) > 60000) { u.lastSeenAt = now(); save(); }
    req._sessionToken = token;
    req._sessionExpiresAt = sess.expiresAt;
    return u;
  }
  return null;
}
function tx(userId, type, coins, diamonds, detail) {
  db.transactions.push({ id: id(), userId, type, coins: coins || 0, diamonds: diamonds || 0, detail, createdAt: now() });
}
function giftKey(fromId, toId) { return fromId + '->' + toId; }
function ensureState() {
  for (const k of ['notifications','supportTickets','replays','posts','comments','messages']) db[k] = db[k] || [];
  db.adminSettings = { hostPct: 60, ownerPct: 40, giftPrices: {}, ...(db.adminSettings || {}) };
  db.adminSettings.giftPrices = db.adminSettings.giftPrices || {};
}
function giftsList() { ensureState(); return GIFTS.map(g => ({ ...g, coins: db.adminSettings.giftPrices[g.id] || g.coins })); }
function settingsView() { ensureState(); return { ...SETTINGS, hostPct: db.adminSettings.hostPct, ownerPct: db.adminSettings.ownerPct }; }
function notify(userId, type, text, refId) {
  ensureState();
  const u = db.users.find(x => x.id === userId); if (!u) return;
  ensureUser(u); if (u.settings.notifications === false && type !== 'admin') return;
  db.notifications.push({ id: id(), userId, type, text: String(text).slice(0, 300), refId: refId || null, read: false, createdAt: now() });
  if (db.notifications.length > 5000) db.notifications = db.notifications.slice(-5000);
}
const rateBuckets = new Map();
function rateOk(key, max, windowMs) {
  const t = now(); const arr = (rateBuckets.get(key) || []).filter(x => t - x < windowMs);
  if (arr.length >= max) { rateBuckets.set(key, arr); return false; }
  arr.push(t); rateBuckets.set(key, arr); return true;
}
function hashtagsOf(text) { return [...new Set((String(text || '').match(/#[\p{L}\p{N}_]+/gu) || []).map(x => x.slice(1).toLowerCase()))].slice(0, 10); }
function isStaff(u) { return !!(u && (u.isAdmin || u.role === 'moderator' || u.role === 'owner')); }
function normPhone(v) { return String(v || '').replace(/[^0-9]/g, '').replace(/^00/, ''); }
const otpStore = new Map(); // phone -> {code, expires} TEST MODE only, no SMS provider connected


// ---------- PK battle (TikTok-style coin battle between two live hosts) ----------
// Shakir chose a 5-minute PK match. Duration is fixed at 5 minutes.
// Scores come only from viewer gifts sent during the active battle.
// Anti-cheat: neither PK host can gift in their own PK (no self/opponent
// inflation); only viewer gifts count. Normal host 60% / owner 40% split
// still applies to every gift.
const PK_DURATION_SEC = 300; // 5 minutes, chosen by Shakir
function liveStreamOf(userId) { return db.streams.find(x => x.live && x.hostId === userId) || null; }
function pkBusy(userId) {
  return (db.pks || []).find(x => (x.status === 'invited' || x.status === 'active') &&
    (x.hostA === userId || x.hostB === userId)) || null;
}
function finishPk(pk, reason) {
  if (pk.status === 'finished') return pk;
  pk.status = 'finished'; pk.finishedAt = now(); pk.endReason = reason || 'time';
  pk.winnerId = pk.scoreA > pk.scoreB ? pk.hostA : pk.scoreB > pk.scoreA ? pk.hostB : null; // null = draw
  return pk;
}
function expirePks() {
  db.pks = db.pks || []; db.pkQueue = db.pkQueue || []; ensureState(); db.cohosts = db.cohosts || [];
  let changed = false;
  for (const pk of db.pks) {
    if (pk.status === 'invited' && now() > pk.inviteExpiresAt) { pk.status = 'expired'; changed = true; }
    if (pk.status === 'active' && now() >= pk.endsAt) { finishPk(pk, 'time'); changed = true; }
    if (pk.status === 'active' && (!liveStreamOf(pk.hostA) || !liveStreamOf(pk.hostB))) { finishPk(pk, 'host-ended-live'); changed = true; }
  }
  const before = db.pkQueue.length;
  db.pkQueue = db.pkQueue.filter(q => liveStreamOf(q.userId) && now() - q.createdAt < 5 * 60 * 1000);
  if (changed || db.pkQueue.length !== before) save();
}
function pkView(pk, me) {
  if (!pk) return null;
  const participant = me && (pk.hostA === me.id || pk.hostB === me.id);
  const view = { id: pk.id, status: pk.status, hostA: pk.hostA, hostB: pk.hostB,
    streamA: pk.streamA, streamB: pk.streamB, scoreA: pk.scoreA, scoreB: pk.scoreB,
    durationSec: pk.durationSec, createdAt: pk.createdAt, startedAt: pk.startedAt || null,
    endsAt: pk.endsAt || null, inviteExpiresAt: pk.inviteExpiresAt || null,
    winnerId: pk.winnerId === undefined ? null : pk.winnerId,
    endReason: pk.endReason || null, finishedAt: pk.finishedAt || null,
    remainingSec: pk.status === 'active' ? Math.max(0, Math.ceil((pk.endsAt - now()) / 1000)) : null,
    hostAUser: publicUser(db.users.find(u => u.id === pk.hostA)),
    hostBUser: publicUser(db.users.find(u => u.id === pk.hostB)) };
  // WebRTC signalling between the two hosts only (never exposed to viewers)
  if (participant) view.signal = { offer: pk.offer || null, answer: pk.answer || null,
    ice: (pk.ice || []).filter(i => i.from !== me.id) };
  return view;
}
function pkForStream(stream, me) {
  expirePks();
  const pk = (db.pks || []).filter(x => x.hostA === stream.hostId || x.hostB === stream.hostId)
    .sort((a, b) => b.id - a.id)
    .find(x => x.status === 'active' || x.status === 'invited' ||
      (x.status === 'finished' && now() - (x.finishedAt || 0) < 10 * 60 * 1000));
  return pk ? pkView(pk, me) : null;
}
function myPk(me) {
  expirePks();
  const pk = (db.pks || []).filter(x => x.hostA === me.id || x.hostB === me.id)
    .sort((a, b) => b.id - a.id)
    .find(x => x.status === 'active' || x.status === 'invited' ||
      (x.status === 'finished' && now() - (x.finishedAt || 0) < 10 * 60 * 1000));
  return pk ? pkView(pk, me) : null;
}
function startPk(hostA, hostB) {
  const pk = { id: id(), hostA, hostB,
    streamA: (liveStreamOf(hostA) || {}).id || null, streamB: (liveStreamOf(hostB) || {}).id || null,
    scoreA: 0, scoreB: 0, status: 'active', durationSec: PK_DURATION_SEC,
    createdAt: now(), startedAt: now(), endsAt: now() + PK_DURATION_SEC * 1000,
    winnerId: null, offer: null, answer: null, ice: [] };
  db.pks.push(pk);
  db.pkQueue = db.pkQueue.filter(q => q.userId !== hostA && q.userId !== hostB);
  save(); return pk;
}



// ---------- Co-host (shared live screen WITHOUT PK) ----------
// Two live hosts share one split screen, shared chat, gifts to either host
// (normal 60/40). No timer, no score, no winner. Unlimited times/duration:
// leave/end anytime, invite again anytime. Either host can turn an active
// co-host into a 5-minute PK battle if both are still live (the other host
// already accepted sharing the screen; PK invite rules then apply normally
// via the battle itself). One duo at a time: a host cannot be in a PK and a
// co-host (or two of either) at once.
function cohostBusy(userId) {
  return (db.cohosts || []).find(x => (x.status === 'invited' || x.status === 'active') &&
    (x.hostA === userId || x.hostB === userId)) || null;
}
function duoBusy(userId) { return pkBusy(userId) || cohostBusy(userId); }
function expireCohosts() {
  db.cohosts = db.cohosts || [];
  let changed = false;
  for (const c of db.cohosts) {
    if (c.status === 'invited' && now() > c.inviteExpiresAt) { c.status = 'expired'; changed = true; }
    if (c.status === 'active' && (!liveStreamOf(c.hostA) || !liveStreamOf(c.hostB))) {
      c.status = 'ended'; c.endedAt = now(); c.endReason = 'host-ended-live'; changed = true;
    }
  }
  if (changed) save();
}
function cohostView(c, me) {
  if (!c) return null;
  const participant = me && (c.hostA === me.id || c.hostB === me.id);
  const view = { id: c.id, kind: 'cohost', status: c.status, hostA: c.hostA, hostB: c.hostB,
    streamA: c.streamA, streamB: c.streamB, createdAt: c.createdAt,
    startedAt: c.startedAt || null, endedAt: c.endedAt || null, endReason: c.endReason || null,
    inviteExpiresAt: c.inviteExpiresAt || null,
    hostAUser: publicUser(db.users.find(u => u.id === c.hostA)),
    hostBUser: publicUser(db.users.find(u => u.id === c.hostB)) };
  if (participant) view.signal = { offer: c.offer || null, answer: c.answer || null,
    ice: (c.ice || []).filter(i => i.from !== me.id) };
  return view;
}
function cohostForStream(stream, me) {
  expireCohosts();
  const c = (db.cohosts || []).filter(x => x.hostA === stream.hostId || x.hostB === stream.hostId)
    .sort((a, b) => b.id - a.id)
    .find(x => x.status === 'active' || x.status === 'invited');
  return c ? cohostView(c, me) : null;
}
function myCohost(me) {
  expireCohosts();
  const c = (db.cohosts || []).filter(x => x.hostA === me.id || x.hostB === me.id)
    .sort((a, b) => b.id - a.id)
    .find(x => x.status === 'active' || x.status === 'invited');
  return c ? cohostView(c, me) : null;
}

function seedAdmin() {
  let admin = db.users.find(u => u.username === ADMIN_USERNAME);
  if (!admin) {
    admin = makeUser({ displayName: 'Shakir', username: ADMIN_USERNAME, email: '', phone: '', gender: 'male',
      dob: '', country: 'Saudi Arabia', bio: 'Owner of Glow Live', password: ADMIN_PASSWORD || crypto.randomBytes(24).toString('hex') });
    admin.isAdmin = true; admin.profileComplete = true; db.users.push(admin); save();
    console.log('Admin account created:', ADMIN_USERNAME, ADMIN_PASSWORD ? '(password from ADMIN_PASSWORD env)' : '(ADMIN_PASSWORD env not set — set it and restart to set admin password)');
  } else if (ADMIN_PASSWORD && hashPw(ADMIN_PASSWORD, admin.salt) !== admin.pwHash) {
    admin.pwHash = hashPw(ADMIN_PASSWORD, admin.salt); admin.sessions = []; save(); // password changed: old sessions end
    console.log('Admin password updated from ADMIN_PASSWORD env');
  }
}

// ---------- API ----------
function send(res, code, obj, headers) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', ...(headers || {}) });
  res.end(body);
}
async function readBody(req) {
  let data = '';
  // 13MB cap allows one small photo/video post (see /api/post/create limits)
  for await (const chunk of req) { data += chunk; if (data.length > 13e6) throw new Error('too big'); }
  return data ? JSON.parse(data) : {};
}
const BIO_MAX = 150;
const AVATAR_MAX_CHARS = 400000; // ~300 KB photo after base64; client compresses to 512x512 JPEG
function validAvatar(v) {
  return v === '' || (typeof v === 'string' && v.length <= AVATAR_MAX_CHARS &&
    /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v));
}
function ageOk(dob) {
  if (!dob) return false;
  const d = new Date(dob), t = new Date();
  let age = t.getFullYear() - d.getFullYear();
  if (t < new Date(t.getFullYear(), d.getMonth(), d.getDate())) age--;
  return age >= 18;
}

const routes = {
  'GET /api/state': (req, res, me) => {
    const live = db.streams.filter(s => s.live).filter(s => {
      const h = db.users.find(u => u.id === s.hostId);
      return h && !h.banned && canSeePrivate(me, h) && !isBlockedEither(me.id, h.id);
    }).map(s => ({ ...s, host: publicUser(db.users.find(u => u.id === s.hostId)), pk: pkForStream(s, me), cohost: cohostForStream(s, me) }));
    const creators = db.users.filter(u => !u.banned && !isBlockedEither(me.id, u.id))
      .map(u => ({ ...searchCard(me, u),
        isBlocked: db.blocks.some(x => x.from === me.id && x.to === u.id) }));
    ensureState(); send(res, 200, { me: ownUser(me), gifts: giftsList(), packs: PACKS, settings: settingsView(), sounds: SOUNDS, unreadNotifications: db.notifications.filter(n => n.userId === me.id && !n.read).length,
      withdrawMethods: WITHDRAW_METHODS, streams: live, creators,
      followingIds: db.follows.filter(f => f.from === me.id).map(f => f.to),
      blockedIds: db.blocks.filter(x => x.from === me.id).map(x => x.to),
      unreadMessages: db.messages.filter(m => m.to === me.id && !m.read).length,
      followRequests: (db.followRequests || []).filter(r => r.to === me.id).length,
      pk: myPk(me), pkWaiting: (db.pkQueue || []).some(q => q.userId === me.id), cohost: myCohost(me), authProviders: authProviders(),
      sessionToken: req._sessionToken || null, sessionExpiresAt: req._sessionExpiresAt || null, rememberMe: true });
  },
  'GET /api/search': (req, res, me, url) => {
    // Search any account by display name or @username: partial,
    // case-insensitive, leading @ ignored, multi-word queries match all words.
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase().replace(/^@+/, '');
    const tokens = q.split(/\s+/).filter(Boolean);
    const matches = (...fields) => {
      if (!tokens.length) return true;
      const hay = fields.map(f => String(f || '').toLowerCase()).join(' ');
      return tokens.every(tok => hay.includes(tok));
    };
    const rank = u => {
      const un = u.username.toLowerCase(), dn = String(u.displayName || '').toLowerCase();
      let score = 0;
      if (q && un === q) score += 100;
      else if (q && un.startsWith(q)) score += 80;
      else if (q && dn.startsWith(q)) score += 70;
      else if (q && un.includes(q)) score += 60;
      else if (q && dn.includes(q)) score += 50;
      else if (q) score += 20; // country / multi-word match
      if (db.streams.some(s => s.live && s.hostId === u.id) && canSeePrivate(me, u)) score += 5;
      return score;
    };
    const users = db.users
      .filter(u => !u.banned && !isBlockedEither(me.id, u.id) &&
        matches(u.displayName, u.username, u.country))
      .sort((a, b) => rank(b) - rank(a) || (b.followers || 0) - (a.followers || 0))
      .slice(0, 50).map(u => searchCard(me, u));
    const streams = db.streams.filter(s => s.live).filter(s => {
      const h = db.users.find(u => u.id === s.hostId);
      return h && !h.banned && canSeePrivate(me, h) && !isBlockedEither(me.id, h.id) &&
        matches(s.title, h.displayName, h.username);
    }).slice(0, 20).map(s => slimStream(me, s));
    const posts = (db.posts || []).slice().reverse().filter(p => {
      const a = db.users.find(u => u.id === p.userId);
      return a && !a.banned && canSeePrivate(me, a) && !isBlockedEither(me.id, a.id) &&
        matches(p.caption, a.displayName, a.username);
    }).slice(0, 20).map(p => ({ id: p.id, userId: p.userId, type: p.type,
      // Photo thumbnail only; video data is heavy, openPost fetches it.
      dataUrl: p.type === 'image' ? p.dataUrl : '',
      caption: p.caption || '', createdAt: p.createdAt, points: p.points || 0,
      likeCount: (p.likedBy || []).length, commentCount: (p.comments || []).length,
      author: searchCard(me, db.users.find(u => u.id === p.userId)) }));
    send(res, 200, { q, users, streams, posts });
  },
  'GET /api/user': (req, res, me, url) => {
    const u = db.users.find(x => x.id === +url.searchParams.get('id') ||
      x.username.toLowerCase() === String(url.searchParams.get('username') || '').toLowerCase());
    if (!u || u.banned) return send(res, 404, { error: 'User not found' });
    if (u.id !== me.id && blockedByMe(u.id, me.id)) return send(res, 404, { error: 'User not found' });
    const iBlocked = blockedByMe(me.id, u.id);
    const visible = !iBlocked && canSeePrivate(me, u);
    const live = db.streams.find(s => s.live && s.hostId === u.id);
    const shownUser = u.id === me.id ? ownUser(u) : iBlocked
      ? { id: u.id, displayName: u.displayName, username: u.username, avatarUrl: u.avatarUrl || '',
          followers: u.followers, following: u.following, points: u.points || 0, isAdmin: !!u.isAdmin,
          videoCallTarget: u.videoCallTarget, settings: { privateAccount: !!u.settings.privateAccount } }
      : publicUser(u);
    send(res, 200, { user: shownUser, visible, blocked: iBlocked,
      isFollowing: !iBlocked && isFollowing(me.id, u.id),
      followRequested: !iBlocked && (db.followRequests || []).some(r => r.from === me.id && r.to === u.id),
      isBlocked: iBlocked,
      liveStreamId: visible && live ? live.id : null,
      giftProgress: iBlocked ? 0 : db.giftTotals[giftKey(me.id, u.id)] || 0 });
  },
  'POST /api/settings': async (req, res, me) => {
    const b = await readBody(req);
    ensureUser(me);
    if (b.privateAccount !== undefined) me.settings.privateAccount = !!b.privateAccount;
    if (['everyone', 'followers', 'nobody'].includes(b.messagePrivacy)) me.settings.messagePrivacy = b.messagePrivacy;
    if (b.notifications !== undefined) me.settings.notifications = !!b.notifications;
    me.settings.language = 'en'; // English only
    if (b.displayName) me.displayName = String(b.displayName).slice(0, 60);
    if (b.bio !== undefined) me.bio = String(b.bio).slice(0, BIO_MAX);
    if (b.avatarUrl !== undefined) {
      if (!validAvatar(b.avatarUrl)) return send(res, 413, { error: 'Profile photo is too large or invalid. Please choose a smaller picture (max about 300 KB).' });
      me.avatarUrl = b.avatarUrl;
    }
    if (b.country !== undefined) me.country = String(b.country).slice(0, 60);
    if (b.videoCallTarget) me.videoCallTarget = Math.max(1, +b.videoCallTarget || 500);
    save(); send(res, 200, { me: ownUser(me) });
  },
  'GET /api/blocked': (req, res, me) => {
    send(res, 200, { blocked: db.blocks.filter(x => x.from === me.id)
      .map(x => publicUser(db.users.find(u => u.id === x.to))).filter(Boolean) });
  },
  'GET /api/follows': (req, res, me, url) => {
    const target = db.users.find(u => u.id === +url.searchParams.get('userId'));
    if (!target || target.banned || (target.id !== me.id && isBlockedEither(me.id, target.id)))
      return send(res, 404, { error: 'User not found' });
    const type = url.searchParams.get('type') === 'following' ? 'following' : 'followers';
    const ids = db.follows.filter(f => type === 'followers' ? f.to === target.id : f.from === target.id)
      .map(f => type === 'followers' ? f.from : f.to);
    const users = ids.map(i => db.users.find(u => u.id === i))
      .filter(u => u && !u.banned && !isBlockedEither(me.id, u.id)).map(u => searchCard(me, u));
    send(res, 200, { type, user: searchCard(me, target), users });
  },
  'GET /api/follow-requests': (req, res, me) => {
    send(res, 200, { requests: (db.followRequests || []).filter(r => r.to === me.id)
      .filter(r => !isBlockedEither(me.id, r.from)).map(r => publicUser(db.users.find(u => u.id === r.from))).filter(Boolean) });
  },
  'POST /api/follow-requests/respond': async (req, res, me) => {
    const b = await readBody(req);
    const from = db.users.find(u => u.id === b.userId);
    db.followRequests = (db.followRequests || []).filter(r => !(r.from === b.userId && r.to === me.id));
    if (b.approve && from && !isBlockedEither(me.id, from.id) && !isFollowing(from.id, me.id)) {
      db.follows.push({ from: from.id, to: me.id }); me.followers++; from.following++; notify(from.id, 'follow', '@' + me.username + ' approved your follow request', me.id);
    }
    save(); send(res, 200, { ok: true });
  },
  'POST /api/signup': async (req, res) => {
    const b = await readBody(req);
    if (!b.displayName || !b.username || !b.password || b.password.length < 6) return send(res, 400, { error: 'Name, username and password (6+ chars) required' });
    if (!['male', 'female'].includes(b.gender)) return send(res, 400, { error: 'Select male or female' });
    if (!ageOk(b.dob)) return send(res, 400, { error: 'You must be 18 or older' });
    if (!b.mobile || !b.email || !/@/.test(b.email)) return send(res, 400, { error: 'Mobile number and valid email required' });
    if (db.users.some(u => u.username.toLowerCase() === b.username.toLowerCase())) return send(res, 409, { error: 'Username already taken. Try another username.' });
    if (db.users.some(u => u.email && u.email.toLowerCase() === String(b.email).toLowerCase()))
      return send(res, 409, { error: 'This email already has an account. Please log in with your email.' });
    const u = makeUser({ displayName: b.displayName, username: b.username, email: b.email, phone: b.mobile,
      gender: b.gender, dob: b.dob, country: b.country || '', bio: b.bio || '', profileComplete: true, password: b.password });
    db.users.push(u); tx(u.id, 'welcome', SETTINGS.welcomeCoins, 0, 'Welcome bonus — test coins, no real money');
    const t = sessionToken(u.id);
    send(res, 200, { me: ownUser(u), sessionToken: t, sessionExpiresAt: now() + SESSION_MAX_AGE_MS, rememberMe: true },
      { 'Set-Cookie': sessionCookie(t, req) });
  },
  'POST /api/login': async (req, res) => {
    const b = await readBody(req);
    const loginId = String(b.username || b.email || b.phone || '').trim().toLowerCase();
    const phoneId = normPhone(loginId);
    const u = db.users.find(x => x.username.toLowerCase() === loginId ||
      (x.email && x.email.toLowerCase() === loginId) ||
      (phoneId.length >= 7 && normPhone(x.phone) === phoneId));
    if (!u || hashPw(String(b.password || ''), u.salt) !== u.pwHash)
      return send(res, 401, { error: 'Wrong username/email/mobile or password. Check and try again.' });
    if (u.banned) return send(res, 403, { error: 'Account banned by admin' });
    const t = sessionToken(u.id);
    send(res, 200, { me: ownUser(u), sessionToken: t, sessionExpiresAt: now() + SESSION_MAX_AGE_MS, rememberMe: true },
      { 'Set-Cookie': sessionCookie(t, req) });
  },
  // Remember-me refresh: extends the current session to a full year from
  // now and returns the token so the client can keep it in localStorage.
  'POST /api/auth/remember': (req, res, me) => {
    const token = req._sessionToken;
    const sess = normalizeSessions(me).find(x => x.t === token);
    if (sess) { sess.lastSeenAt = now(); sess.expiresAt = now() + SESSION_MAX_AGE_MS; save(); }
    send(res, 200, { ok: true, rememberMe: true, sessionToken: token,
      sessionExpiresAt: sess ? sess.expiresAt : now() + SESSION_MAX_AGE_MS },
      { 'Set-Cookie': sessionCookie(token, req) });
  },
  // Logout ends ONLY this device's session; other logged-in devices stay in.
  'POST /api/logout': (req, res, me) => {
    me.sessions = normalizeSessions(me).filter(x => x.t !== req._sessionToken);
    save(); send(res, 200, { ok: true }, { 'Set-Cookie': 'glow_session=; Path=/; Max-Age=0' });
  },
  'GET /api/auth/providers': (req, res) => { send(res, 200, authProviders()); },
  // Google/Facebook accounts finish signup here: gender, date of birth
  // (18+ checked), mobile. Until then the account cannot go live/post/gift.
  'POST /api/profile/complete': async (req, res, me) => {
    const b = await readBody(req);
    if (!['male', 'female'].includes(b.gender)) return send(res, 400, { error: 'Select male or female' });
    if (!ageOk(b.dob)) return send(res, 400, { error: 'You must be 18 or older to use Glow Live' });
    if (!b.mobile || String(b.mobile).trim().length < 6) return send(res, 400, { error: 'Enter your mobile number' });
    if (b.username) {
      const un = String(b.username).trim().replace(/^@/, '');
      if (!/^[a-zA-Z0-9_.]{3,30}$/.test(un)) return send(res, 400, { error: 'Username: 3-30 letters, numbers, dot or underscore' });
      if (db.users.some(u => u.id !== me.id && u.username.toLowerCase() === un.toLowerCase()))
        return send(res, 409, { error: 'Username already taken. Try another username.' });
      me.username = un;
    }
    if (b.displayName) me.displayName = String(b.displayName).slice(0, 60);
    me.gender = b.gender; me.dob = b.dob; me.phone = String(b.mobile).trim();
    if (b.country !== undefined) me.country = String(b.country).slice(0, 60);
    me.profileComplete = true;
    save(); send(res, 200, { me: ownUser(me) });
  },
  'POST /api/profile': async (req, res, me) => {
    const b = await readBody(req);
    if (b.displayName) me.displayName = String(b.displayName).slice(0, 60);
    if (b.bio !== undefined) me.bio = String(b.bio).slice(0, BIO_MAX);
    if (b.avatarUrl !== undefined) {
      if (!validAvatar(b.avatarUrl)) return send(res, 413, { error: 'Profile photo is too large or invalid. Please choose a smaller picture (max about 300 KB).' });
      me.avatarUrl = b.avatarUrl;
    }
    if (b.country) me.country = b.country;
    if (b.videoCallTarget) me.videoCallTarget = Math.max(1, +b.videoCallTarget || 500);
    save(); send(res, 200, { me: ownUser(me) });
  },
  'POST /api/follow': async (req, res, me) => {
    const b = await readBody(req);
    const target = db.users.find(u => u.id === b.userId);
    if (!target || target.id === me.id) return send(res, 400, { error: 'Invalid user' });
    if (isBlockedEither(me.id, target.id)) return send(res, 403, { error: 'Blocked' });
    ensureUser(target);
    const i = db.follows.findIndex(f => f.from === me.id && f.to === target.id);
    if (i >= 0) { db.follows.splice(i, 1); target.followers--; me.following--; save(); return send(res, 200, { following: false }); }
    if (target.settings.privateAccount && !me.isAdmin) {
      db.followRequests = db.followRequests || [];
      if (!db.followRequests.some(r => r.from === me.id && r.to === target.id))
        db.followRequests.push({ from: me.id, to: target.id, createdAt: now() });
      save(); return send(res, 200, { following: false, requested: true });
    }
    db.follows.push({ from: me.id, to: target.id }); target.followers++; me.following++; notify(target.id, 'follow', '@' + me.username + ' started following you', me.id);
    save(); send(res, 200, { following: true });
  },
  'POST /api/recharge': async (req, res, me) => {
    const b = await readBody(req);
    const pack = PACKS.find(p => p.coins === b.coins);
    if (!pack) return send(res, 400, { error: 'Invalid coin pack' });
    // TEST MODE: recorded only, no real payment is taken.
    me.coins += pack.coins;
    tx(me.id, 'recharge_test', pack.coins, 0, `TEST recharge ${pack.coins} coins (${pack.sar} SAR) — no real money paid`);
    save(); send(res, 200, { coins: me.coins, testMode: true });
  },
  'POST /api/stream/start': async (req, res, me) => {
    const b = await readBody(req);
    db.streams.forEach(s => { if (s.hostId === me.id) s.live = false; });
    const s = { id: id(), hostId: me.id, title: b.title || (me.displayName + ' is live'), mode: b.mode === 'premium' ? 'premium' : 'public',
      entryCoins: Math.max(0, +b.entryCoins || 100), live: true, viewers: [], likes: 0, points: 0, pointBy: {}, startedAt: now(), unlockedBy: [me.id], moderators: [], guests: [], guestInvites: [], muted: [], kicked: [], giftCoins: 0, gifters: {} };
    db.streams.push(s); db.follows.filter(f => f.to === me.id).forEach(f => notify(f.from, 'live', '@' + me.username + ' is LIVE now: ' + s.title, s.id)); save(); send(res, 200, { stream: s });
  },
  'POST /api/stream/end': async (req, res, me) => {
    ensureState();
    db.streams.filter(s => s.hostId === me.id && s.live).forEach(s => {
      s.live = false; s.endedAt = now();
      db.replays.push({ id: id(), streamId: s.id, hostId: me.id, title: s.title, startedAt: s.startedAt, endedAt: s.endedAt,
        durationSec: Math.round((s.endedAt - s.startedAt) / 1000), viewerCount: (s.viewers || []).length,
        likes: s.likes || 0, giftCoins: s.giftCoins || 0,
        commentCount: db.comments.filter(c => c.streamId === s.id).length,
        dataUrl: s.replayDataUrl || '', createdAt: now() });
    });
    expirePks();
    (db.pks || []).forEach(pk => {
      if (pk.hostA !== me.id && pk.hostB !== me.id) return;
      if (pk.status === 'active') finishPk(pk, 'host-ended-live');
      if (pk.status === 'invited') pk.status = 'cancelled';
    });
    db.pkQueue = (db.pkQueue || []).filter(q => q.userId !== me.id);
    (db.cohosts || []).forEach(c => {
      if (c.hostA !== me.id && c.hostB !== me.id) return;
      if (c.status === 'active') { c.status = 'ended'; c.endedAt = now(); c.endReason = 'host-ended-live'; }
      if (c.status === 'invited') c.status = 'cancelled';
    });
    save(); send(res, 200, { ok: true });
  },
  'POST /api/stream/mode': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId && x.hostId === me.id && x.live);
    if (!s) return send(res, 404, { error: 'Stream not found' });
    s.mode = b.mode === 'premium' ? 'premium' : 'public';
    if (b.entryCoins) s.entryCoins = Math.max(1, +b.entryCoins);
    save(); send(res, 200, { stream: s });
  },
  'GET /api/stream': (req, res, me, url) => {
    const s = db.streams.find(x => x.id === +url.searchParams.get('id'));
    if (!s) return send(res, 404, { error: 'Stream not found' });
    const hostUser = db.users.find(u => u.id === s.hostId);
    if (hostUser && !canSeePrivate(me, hostUser)) return send(res, 403, { error: 'This account is private. Follow request approved users only.' });
    if (hostUser && isBlockedEither(me.id, hostUser.id)) return send(res, 403, { error: 'Blocked' });
    if (!s.viewers.includes(me.id)) { s.viewers.push(me.id); save(); }
    const locked = s.mode === 'premium' && !s.unlockedBy.includes(me.id) && !me.isAdmin;
    const pk = pkForStream(s, me);
    const cohost = cohostForStream(s, me);
    const duo = pk && pk.status === 'active' ? pk : cohost && cohost.status === 'active' ? cohost : null;
    const commentStreamIds = duo ? [duo.streamA, duo.streamB] : [s.id];
    const allComments = db.comments.filter(c => commentStreamIds.includes(c.streamId) && !isBlockedEither(me.id, c.userId));
    // Incremental polling: ?after=<lastCommentId> returns only new comments,
    // so the live room poll stays small and the camera never restarts.
    const after = +url.searchParams.get('after') || 0;
    const comments = after ? allComments.filter(c => c.id > after).slice(-50) : allComments.slice(-50);
    const { pointBy, unlockedBy, ...slimStream } = s;
    send(res, 200, { stream: { ...slimStream, host: publicUser(db.users.find(u => u.id === s.hostId)) }, locked, pk, cohost,
      comments, commentCount: allComments.length });
  },
  'POST /api/stream/unlock': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId && x.live);
    if (!s) return send(res, 404, { error: 'Stream not found' });
    if (isBlockedEither(me.id, s.hostId)) return send(res, 403, { error: 'Blocked' });
    if (s.unlockedBy.includes(me.id)) return send(res, 200, { ok: true });
    if (me.coins < s.entryCoins) return send(res, 400, { error: 'Not enough coins' });
    me.coins -= s.entryCoins; s.unlockedBy.push(me.id);
    creditHost(s.hostId, s.entryCoins, me, 'Premium entry');
    save(); send(res, 200, { ok: true, coins: me.coins });
  },
  'POST /api/comment': async (req, res, me) => {
    const b = await readBody(req);
    const st = db.streams.find(x => x.id === b.streamId);
    if (st && isBlockedEither(me.id, st.hostId)) return send(res, 403, { error: 'Blocked' });
    if (st && (st.muted || []).includes(me.id)) return send(res, 403, { error: 'You are muted in this live by the host/moderator' });
    if (st && (st.kicked || []).includes(me.id)) return send(res, 403, { error: 'You were removed from this live' });
    if (!rateOk('comment:' + me.id, 20, 60000)) return send(res, 429, { error: 'Too fast — please wait a moment (anti-spam)' });
    const c = { id: id(), streamId: b.streamId, userId: me.id, username: me.username, avatarUrl: me.avatarUrl || '', text: String(b.text || '').slice(0, 300), createdAt: now() };
    db.comments.push(c); save(); send(res, 200, { comment: c });
  },
  'POST /api/like': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId);
    if (s && isBlockedEither(me.id, s.hostId)) return send(res, 403, { error: 'Blocked' });
    if (s) { s.likes++; save(); }
    send(res, 200, { likes: s ? s.likes : 0 });
  },
  'POST /api/gift': async (req, res, me) => {
    const b = await readBody(req);
    const gift = giftsList().find(g => g.id === b.giftId);
    const s = db.streams.find(x => x.id === b.streamId && x.live);
    if (!gift) return send(res, 400, { error: 'Invalid gift' });
    // Creator gift from a post/video in the feed (right-rail gift button):
    // no live stream needed, same 60/40 split.
    if (!s && (b.targetUserId || b.postId)) {
      const post = b.postId ? (db.posts || []).find(p => p.id === b.postId) : null;
      const target = db.users.find(u => u.id === (b.targetUserId || (post && post.userId)));
      if (!target) return send(res, 400, { error: 'Invalid gift target' });
      if (target.id === me.id) return send(res, 400, { error: 'You cannot gift yourself' });
      if (isBlockedEither(me.id, target.id)) return send(res, 403, { error: 'Blocked' });
      if (me.coins < gift.coins) return send(res, 400, { error: 'Not enough coins — recharge (test mode)' });
      me.coins -= gift.coins;
      creditHost(target.id, gift.coins, me, gift.name + ' gift (post)');
      save(); return send(res, 200, { coins: me.coins, creatorGift: true });
    }
    if (!s) return send(res, 400, { error: 'Invalid gift or stream' });
    if (isBlockedEither(me.id, s.hostId)) return send(res, 403, { error: 'Blocked' });
    expirePks();
    // PK scoring: gift counts for the chosen host during an active battle.
    // Works from the PK room (pkId + targetHostId) and from a normal room
    // whose host is in a PK. Anti-cheat: PK hosts cannot gift in their own
    // PK at all, so neither side can inflate its score; only viewers count.
    let pk = null;
    if (b.pkId) pk = (db.pks || []).find(x => x.id === b.pkId && x.status === 'active');
    else pk = (db.pks || []).find(x => x.status === 'active' && (x.hostA === s.hostId || x.hostB === s.hostId));
    let targetHostId = s.hostId;
    expireCohosts();
    let cohost = null;
    if (!pk) {
      if (b.cohostId) cohost = (db.cohosts || []).find(x => x.id === b.cohostId && x.status === 'active');
      else cohost = (db.cohosts || []).find(x => x.status === 'active' && (x.hostA === s.hostId || x.hostB === s.hostId));
      if (cohost) {
        targetHostId = b.targetHostId || s.hostId;
        if (targetHostId !== cohost.hostA && targetHostId !== cohost.hostB)
          return send(res, 400, { error: 'Choose a co-host to gift' });
        if (targetHostId === me.id) return send(res, 400, { error: 'You cannot gift yourself' });
        if (isBlockedEither(me.id, targetHostId)) return send(res, 403, { error: 'Blocked' });
      }
    }
    if (pk) {
      targetHostId = b.targetHostId || s.hostId;
      if (targetHostId !== pk.hostA && targetHostId !== pk.hostB)
        return send(res, 400, { error: 'Choose a PK host to gift' });
      if (me.id === pk.hostA || me.id === pk.hostB)
        return send(res, 403, { error: 'PK hosts cannot gift in their own PK battle. Only viewer gifts count.' });
      if (isBlockedEither(me.id, targetHostId)) return send(res, 403, { error: 'Blocked' });
    }
    if (me.coins < gift.coins) return send(res, 400, { error: 'Not enough coins — recharge (test mode)' });
    me.coins -= gift.coins; s.giftCoins = (s.giftCoins || 0) + gift.coins; s.gifters = s.gifters || {}; s.gifters[me.id] = (s.gifters[me.id] || 0) + gift.coins;
    creditHost(targetHostId, gift.coins, me, gift.name + ' gift' + (pk ? ' (PK)' : cohost ? ' (co-host)' : ''));
    if (s.mode === 'premium' && gift.coins >= s.entryCoins && !s.unlockedBy.includes(me.id)) s.unlockedBy.push(me.id);
    let pkScore = null;
    if (pk) {
      if (targetHostId === pk.hostA) pk.scoreA += gift.coins; else pk.scoreB += gift.coins;
      pkScore = { scoreA: pk.scoreA, scoreB: pk.scoreB };
    }
    const targetUser = db.users.find(u => u.id === targetHostId);
    const giftText = pk
      ? `${gift.emoji} sent ${gift.name} (${gift.coins} coins) for @${targetUser ? targetUser.username : ''} · PK score ${pk.scoreA}-${pk.scoreB}`
      : cohost
      ? `${gift.emoji} sent ${gift.name} (${gift.coins} coins) for @${targetUser ? targetUser.username : ''} · Co-host live`
      : `${gift.emoji} sent ${gift.name} (${gift.coins} coins)`;
    const commentStreams = pk ? [pk.streamA, pk.streamB].filter(Boolean) : cohost ? [cohost.streamA, cohost.streamB].filter(Boolean) : [s.id];
    commentStreams.forEach(streamId => db.comments.push({ id: id(), streamId, userId: me.id,
      username: me.username, avatarUrl: me.avatarUrl || '', text: giftText, createdAt: now() }));
    save(); send(res, 200, { coins: me.coins, pk: pk ? pkView(pk, me) : null, pkScore, cohost: cohost ? cohostView(cohost, me) : null });
  },
  // private messages: 3-message rule
  'POST /api/message': async (req, res, me) => {
    const b = await readBody(req);
    const to = db.users.find(u => u.id === b.toId);
    if (!to || to.id === me.id) return send(res, 400, { error: 'Invalid user' });
    if (isBlockedEither(me.id, to.id)) return send(res, 403, { error: 'Blocked' });
    ensureUser(to);
    const existingThread = db.messages.some(m => (m.from === me.id && m.to === to.id) || (m.from === to.id && m.to === me.id));
    if (!me.isAdmin && !existingThread && to.settings.messagePrivacy === 'nobody')
      return send(res, 403, { error: 'This user does not accept messages' });
    if (!me.isAdmin && !existingThread && to.settings.messagePrivacy === 'followers' && !isFollowing(me.id, to.id))
      return send(res, 403, { error: 'Only followers can message this user. Follow them first.' });
    const thread = db.messages.filter(m => (m.from === me.id && m.to === to.id) || (m.from === to.id && m.to === me.id));
    const theyReplied = thread.some(m => m.from === to.id);
    const mine = thread.filter(m => m.from === me.id).length;
    if (!me.isAdmin && !theyReplied && mine >= 3)
      return send(res, 403, { error: '3 messages sent. Chat will open only if the host replies.' });
    if (!rateOk('msg:' + me.id, 30, 60000)) return send(res, 429, { error: 'Too fast — please wait a moment (anti-spam)' });
    const mtype = ['image','voice'].includes(b.type) ? b.type : 'text';
    const mdata = String(b.dataUrl || '');
    if (mtype !== 'text' && (!mdata.startsWith('data:' + (mtype === 'image' ? 'image/' : 'audio/')) || mdata.length > 3000000))
      return send(res, 400, { error: mtype === 'image' ? 'Choose a smaller image' : 'Voice message too large' });
    if (mtype === 'text' && !String(b.text || '').trim()) return send(res, 400, { error: 'Write a message first' });
    const m = { id: id(), from: me.id, to: to.id, type: mtype, dataUrl: mtype === 'text' ? '' : mdata, text: String(b.text || (mtype === 'voice' ? '🎤 Voice message' : '📸 Photo')).slice(0, 1000), createdAt: now(), read: false };
    notify(to.id, 'message', '@' + me.username + ' sent you a message', me.id);
    db.messages.push(m); save();
    send(res, 200, { message: m, remaining: theyReplied || me.isAdmin ? null : 3 - mine - 1 });
  },
  'GET /api/messages': (req, res, me, url) => {
    const otherId = +url.searchParams.get('with');
    const thread = db.messages.filter(m => (m.from === me.id && m.to === otherId) || (m.from === otherId && m.to === me.id));
    thread.forEach(m => { if (m.to === me.id) m.read = true; }); save();
    const theyReplied = thread.some(m => m.from === otherId);
    const mine = thread.filter(m => m.from === me.id).length;
    const host = db.users.find(u => u.id === otherId);
    const iBlocked = blockedByMe(me.id, otherId), theyBlocked = blockedByMe(otherId, me.id);
    send(res, 200, { messages: theyBlocked ? [] : thread, chatOpen: !iBlocked && !theyBlocked && (theyReplied || me.isAdmin),
      remaining: iBlocked || theyBlocked ? 0 : theyReplied ? null : Math.max(0, 3 - mine),
      isBlocked: iBlocked, blockedByMe: iBlocked, blockedMe: theyBlocked,
      giftProgress: db.giftTotals[giftKey(me.id, otherId)] || 0, videoCallTarget: host ? host.videoCallTarget : 500 });
  },
  'GET /api/conversations': (req, res, me) => {
    const ids = new Set();
    db.messages.forEach(m => { if (m.from === me.id) ids.add(m.to); if (m.to === me.id) ids.add(m.from); });
    const conversations = [...ids].filter(i => !isBlockedEither(me.id, i)).map(i => {
      const thread = db.messages.filter(m => (m.from === me.id && m.to === i) || (m.from === i && m.to === me.id));
      const last = thread[thread.length - 1];
      return { user: publicUser(db.users.find(u => u.id === i)), lastMessage: last ? last.text : '',
        updatedAt: last ? last.createdAt : 0, unread: thread.filter(m => m.to === me.id && !m.read).length };
    }).filter(c => c.user).sort((a, b) => b.updatedAt - a.updatedAt);
    send(res, 200, { conversations });
  },
  // video call: only after gifts reach host target. Signalling via polling.
  'POST /api/call/start': async (req, res, me) => {
    const b = await readBody(req);
    const host = db.users.find(u => u.id === b.toId);
    if (!host) return send(res, 400, { error: 'Invalid user' });
    if (isBlockedEither(me.id, host.id)) return send(res, 403, { error: 'Blocked' });
    const sent = db.giftTotals[giftKey(me.id, host.id)] || 0;
    if (!me.isAdmin && sent < host.videoCallTarget)
      return send(res, 403, { error: `Video call locked — send gifts worth ${host.videoCallTarget} coins first (you sent ${sent})` });
    const call = { id: id(), from: me.id, to: host.id, status: 'ringing', offer: b.offer || null, answer: null, ice: [], createdAt: now() };
    db.calls.push(call); save(); send(res, 200, { callId: call.id });
  },
  'GET /api/call/incoming': (req, res, me) => {
    const c = db.calls.find(x => x.to === me.id && x.status === 'ringing' && !isBlockedEither(me.id, x.from));
    send(res, 200, { call: c ? { id: c.id, from: publicUser(db.users.find(u => u.id === c.from)), offer: c.offer } : null });
  },
  'POST /api/call/answer': async (req, res, me) => {
    const b = await readBody(req);
    const c = db.calls.find(x => x.id === b.callId && x.to === me.id);
    if (!c || isBlockedEither(me.id, c.from)) return send(res, 403, { error: 'Blocked' });
    c.status = b.decline ? 'declined' : 'active'; c.answer = b.answer || null; save();
    send(res, 200, { ok: true });
  },
  'POST /api/call/ice': async (req, res, me) => {
    const b = await readBody(req);
    const c = db.calls.find(x => x.id === b.callId && (x.from === me.id || x.to === me.id));
    if (!c || isBlockedEither(me.id, c.from === me.id ? c.to : c.from)) return send(res, 403, { error: 'Blocked' });
    c.ice.push({ from: me.id, candidate: b.candidate }); save(); send(res, 200, { ok: true });
  },
  'GET /api/call': (req, res, me, url) => {
    const c = db.calls.find(x => x.id === +url.searchParams.get('id') && (x.from === me.id || x.to === me.id));
    if (!c) return send(res, 404, { error: 'Call not found' });
    send(res, 200, { status: c.status, answer: c.answer, ice: c.ice.filter(i => i.from !== me.id) });
  },
  'POST /api/call/end': async (req, res, me) => {
    const b = await readBody(req);
    const c = db.calls.find(x => x.id === b.callId && (x.from === me.id || x.to === me.id));
    if (c) { c.status = 'ended'; save(); }
    send(res, 200, { ok: true });
  },
  'POST /api/convert': async (req, res, me) => {
    const b = await readBody(req);
    const amount = b.all ? me.diamonds : Math.min(me.diamonds, Math.floor(+b.diamonds || 0));
    if (amount <= 0) return send(res, 400, { error: 'No diamonds to convert' });
    me.diamonds -= amount;
    me.balanceSar = +(me.balanceSar + amount * SETTINGS.diamondSar).toFixed(2);
    tx(me.id, 'convert', 0, -amount, `Converted ${amount} diamonds to ${me.balanceSar} SAR balance (test)`);
    save(); send(res, 200, { diamonds: me.diamonds, balanceSar: me.balanceSar });
  },
  'POST /api/withdraw': async (req, res, me) => {
    const b = await readBody(req);
    const minSar = +(SETTINGS.minWithdrawDiamonds * SETTINGS.diamondSar).toFixed(2);
    if (!WITHDRAW_METHODS.includes(b.method) || !b.account) return send(res, 400, { error: 'Choose a withdrawal method and enter account details' });
    if (me.balanceSar < minSar) return send(res, 400, { error: `Minimum withdrawal is ${minSar} SAR (${SETTINGS.minWithdrawDiamonds} diamonds — one 100-coin gift)` });
    const amount = me.balanceSar; me.balanceSar = 0;
    const w = { id: id(), userId: me.id, username: me.username, amountSar: amount,
      feeSar: +(amount * SETTINGS.withdrawFeePct / 100).toFixed(2), method: b.method, account: String(b.account).slice(0, 200),
      status: 'pending', createdAt: now() };
    db.withdrawals.push(w);
    tx(me.id, 'withdraw_request', 0, 0, `Withdrawal request ${amount} SAR via ${b.method} (test — admin approval, no real money yet)`);
    save(); send(res, 200, { withdrawal: w, testMode: true });
  },
  'POST /api/report': async (req, res, me) => {
    const b = await readBody(req);
    if (!rateOk('report:' + me.id, 10, 3600000)) return send(res, 429, { error: 'Too many reports — please wait' });
    db.reports.push({ id: id(), from: me.id, about: b.userId || null, postId: b.postId || null, streamId: b.streamId || null, category: ['spam','abuse','copyright','fake','other'].includes(b.category) ? b.category : 'other', reason: String(b.reason || '').slice(0, 500), status: 'open', createdAt: now() });
    save(); send(res, 200, { ok: true });
  },
  'POST /api/block': async (req, res, me) => {
    const b = await readBody(req);
    const target = db.users.find(u => u.id === b.userId);
    if (!target || target.id === me.id) return send(res, 400, { error: 'Invalid user' });
    const wantBlock = b.block !== false;
    if (wantBlock) {
      if (!db.blocks.some(x => x.from === me.id && x.to === target.id)) db.blocks.push({ from: me.id, to: target.id, createdAt: now() });
      db.followRequests = (db.followRequests || []).filter(r =>
        !((r.from === me.id && r.to === target.id) || (r.from === target.id && r.to === me.id)));
      db.calls = (db.calls || []).map(c =>
        ((c.from === me.id && c.to === target.id) || (c.from === target.id && c.to === me.id)) && c.status !== 'ended'
          ? { ...c, status: 'ended' } : c);
      db.streams.forEach(st => { if (st.hostId === me.id) st.viewers = (st.viewers || []).filter(v => v !== target.id);
        if (st.hostId === target.id) st.viewers = (st.viewers || []).filter(v => v !== me.id); });
      // blocking also removes follows both ways (TikTok-style)
      db.follows = db.follows.filter(f => {
        const drop = (f.from === me.id && f.to === target.id) || (f.from === target.id && f.to === me.id);
        if (drop) { const a = db.users.find(u => u.id === f.from), c = db.users.find(u => u.id === f.to);
          if (a) a.following = Math.max(0, a.following - 1); if (c) c.followers = Math.max(0, c.followers - 1); }
        return !drop;
      });
    } else {
      db.blocks = db.blocks.filter(x => !(x.from === me.id && x.to === target.id));
    }
    save(); send(res, 200, { blocked: wantBlock, user: publicUser(target) });
  },
  'GET /api/wallet': (req, res, me) => {
    send(res, 200, { coins: me.coins, diamonds: me.diamonds, balanceSar: me.balanceSar,
      transactions: db.transactions.filter(t => t.userId === me.id).slice(-50).reverse(),
      withdrawals: db.withdrawals.filter(w => w.userId === me.id) });
  },
  // photo/video posts (TikTok-style). Media is stored as a data URL inside the
  // same JSON state (Postgres JSONB or file) — best free-compatible approach.
  // LIMIT: without a lasting DATABASE_URL/object storage, uploads can be lost
  // when the free service restarts/redeploys. Size caps keep free hosting alive.
  'POST /api/post/create': async (req, res, me) => {
    const b = await readBody(req);
    const type = b.type === 'video' ? 'video' : b.type === 'image' ? 'image' : null;
    const dataUrl = String(b.dataUrl || '');
    if (!type || !dataUrl.startsWith('data:' + type + '/')) return send(res, 400, { error: 'Choose a photo or video' });
    const maxChars = type === 'image' ? 2200000 : 11000000; // ~1.6MB photo / ~8MB video after base64
    if (dataUrl.length > maxChars)
      return send(res, 413, { error: type === 'image' ? 'Photo too big (max about 1.5 MB)' : 'Video too big (max about 8 MB / short video)' });
    db.posts = db.posts || [];
    if (db.posts.filter(x => x.userId === me.id).length >= 30)
      return send(res, 400, { error: 'Post limit reached (30). Delete an old post first.' });
    if (!rateOk('post:' + me.id, 10, 3600000)) return send(res, 429, { error: 'Too many posts — please wait (anti-spam)' });
    const caption = String(b.caption || '').slice(0, 300);
    const post = { id: id(), userId: me.id, type, dataUrl, caption, hashtags: hashtagsOf(caption),
      soundId: SOUNDS.some(x => x.id === b.soundId) ? b.soundId : 'none',
      trimStart: Math.max(0, +b.trimStart || 0), trimEnd: Math.max(0, +b.trimEnd || 0),
      filter: String(b.filter || 'Natural').slice(0, 40),
      resolution: ['540p','720p','1080p','original'].includes(b.resolution) ? b.resolution : 'original',
      hidden: false, likedBy: [], comments: [], points: 0, pointBy: {}, createdAt: now() };
    db.posts.push(post); save();
    send(res, 200, { post: { ...post, author: publicUser(me) } });
  },
  'GET /api/post': (req, res, me, url) => {
    const post = (db.posts || []).find(x => x.id === +url.searchParams.get('id'));
    const author = post && db.users.find(u => u.id === post.userId);
    if (!post || !author || author.banned || !canSeePrivate(me, author) || isBlockedEither(me.id, author.id))
      return send(res, 404, { error: 'Post not found' });
    send(res, 200, { post: { ...post, comments: (post.comments || []).filter(c => !isBlockedEither(me.id, c.userId)),
      author: publicUser(author), liked: post.likedBy.includes(me.id), likeCount: post.likedBy.length } });
  },
  'GET /api/feed': (req, res, me, url) => {
    const userId = +url.searchParams.get('userId') || 0;
    const followingOnly = url.searchParams.get('following') === '1';
    const trending = url.searchParams.get('tab') === 'trending';
    const hashtag = String(url.searchParams.get('hashtag') || '').replace(/^#/, '').toLowerCase();
    const savedOnly = url.searchParams.get('saved') === '1';
    ensureUser(me);
    let posts = (db.posts || []).filter(x => !x.hidden || x.userId === me.id || me.isAdmin).slice().reverse();
    if (hashtag) posts = posts.filter(x => (x.hashtags || hashtagsOf(x.caption)).includes(hashtag));
    if (savedOnly) posts = posts.filter(x => me.savedPostIds.includes(x.id));
    if (trending) posts.sort((a, b) => ((b.likedBy||[]).length + (b.points||0) + (b.comments||[]).length * 2) - ((a.likedBy||[]).length + (a.points||0) + (a.comments||[]).length * 2));
    if (userId) posts = posts.filter(x => x.userId === userId);
    if (followingOnly) posts = posts.filter(x => isFollowing(me.id, x.userId) || x.userId === me.id);
    posts = posts.filter(x => {
      const a = db.users.find(u => u.id === x.userId);
      return a && !a.banned && canSeePrivate(me, a) && !isBlockedEither(me.id, a.id);
    }).slice(0, 50).map(x => ({ ...x, comments: (x.comments || []).filter(c => !isBlockedEither(me.id, c.userId)),
      author: publicUser(db.users.find(u => u.id === x.userId)),
      liked: x.likedBy.includes(me.id), saved: me.savedPostIds.includes(x.id), likeCount: x.likedBy.length }));
    send(res, 200, { posts });
  },
  'POST /api/post/like': async (req, res, me) => {
    const b = await readBody(req);
    const post = (db.posts || []).find(x => x.id === b.postId);
    if (!post) return send(res, 404, { error: 'Post not found' });
    if (isBlockedEither(me.id, post.userId)) return send(res, 403, { error: 'Blocked' });
    const i = post.likedBy.indexOf(me.id);
    if (i >= 0) post.likedBy.splice(i, 1); else post.likedBy.push(me.id);
    save(); send(res, 200, { liked: i < 0, likeCount: post.likedBy.length });
  },
  'POST /api/post/comment': async (req, res, me) => {
    const b = await readBody(req);
    const post = (db.posts || []).find(x => x.id === b.postId);
    if (!post) return send(res, 404, { error: 'Post not found' });
    if (isBlockedEither(me.id, post.userId)) return send(res, 403, { error: 'Blocked' });
    const c = { id: id(), userId: me.id, username: me.username, avatarUrl: me.avatarUrl || '', text: String(b.text || '').slice(0, 300), createdAt: now() };
    post.comments.push(c); save(); send(res, 200, { comment: c });
  },
  'POST /api/post/delete': async (req, res, me) => {
    const b = await readBody(req);
    const post = (db.posts || []).find(x => x.id === b.postId);
    if (!post) return send(res, 404, { error: 'Post not found' });
    if (post.userId !== me.id && !me.isAdmin) return send(res, 403, { error: 'You can delete only your own post' });
    db.posts = db.posts.filter(x => x.id !== post.id); save(); send(res, 200, { ok: true });
  },
  // Double-tap points (TikTok-style hearts). Points are a popularity score only:
  // NOT coins, NOT diamonds, and they do NOT convert to money unless Shakir
  // later decides otherwise. Anti-spam: post = 1 point per user ever;
  // live = 1 point per user per 10 seconds, max 20 per user per live session.
  'POST /api/points': async (req, res, me) => {
    const b = await readBody(req);
    let target = null, ownerId = null;
    if (b.kind === 'post') { target = (db.posts || []).find(x => x.id === b.id); ownerId = target && target.userId; }
    else if (b.kind === 'stream') { target = db.streams.find(x => x.id === b.id && x.live); ownerId = target && target.hostId; }
    if (!target) return send(res, 404, { error: 'Not found' });
    if (ownerId === me.id) return send(res, 200, { awarded: false, points: target.points || 0, reason: 'own' });
    if (isBlockedEither(me.id, ownerId)) return send(res, 403, { error: 'Blocked' });
    target.points = target.points || 0; target.pointBy = target.pointBy || {};
    const rec = target.pointBy[me.id] || { count: 0, last: 0 };
    if (b.kind === 'post' && rec.count >= 1)
      return send(res, 200, { awarded: false, points: target.points, reason: 'already' });
    if (b.kind === 'stream') {
      if (rec.count >= 20) return send(res, 200, { awarded: false, points: target.points, reason: 'session-cap' });
      if (now() - rec.last < 10000) return send(res, 200, { awarded: false, points: target.points, reason: 'wait' });
    }
    rec.count++; rec.last = now(); target.pointBy[me.id] = rec;
    target.points++;
    const owner = db.users.find(u => u.id === ownerId);
    if (owner) { ensureUser(owner); owner.points++; }
    if (b.kind === 'post' && !target.likedBy.includes(me.id)) target.likedBy.push(me.id);
    if (b.kind === 'stream') target.likes++;
    save();
    send(res, 200, { awarded: true, points: target.points, ownerPoints: owner ? owner.points : 0,
      likeCount: b.kind === 'post' ? target.likedBy.length : target.likes });
  },
  'GET /api/leaderboard': (req, res, me) => {
    const top = db.users.filter(u => !u.banned && !isBlockedEither(me.id, u.id)).map(u => { ensureUser(u); return u; })
      .sort((a, b) => (b.points || 0) - (a.points || 0)).slice(0, 20)
      .map(u => ({ ...publicUser(u), points: u.points || 0 }));
    send(res, 200, { leaderboard: top, note: 'Points are popularity score only — not coins/diamonds/money.' });
  },
  // ---------- PK battle: two live hosts, one split screen, 5-minute coin battle ----------
  'GET /api/pk/state': (req, res, me) => {
    expirePks();
    const liveHosts = db.streams.filter(s => s.live && s.hostId !== me.id)
      .filter(s => { const h = db.users.find(u => u.id === s.hostId);
        return h && !h.banned && canSeePrivate(me, h) && !isBlockedEither(me.id, h.id) && !duoBusy(h.id); })
      .map(s => ({ streamId: s.id, title: s.title, host: publicUser(db.users.find(u => u.id === s.hostId)) }));
    send(res, 200, { pk: myPk(me), waiting: (db.pkQueue || []).some(q => q.userId === me.id),
      durationSec: PK_DURATION_SEC, liveHosts,
      note: 'PK battle is 5 minutes. Only viewer gifts count; PK hosts cannot gift in their own battle.' });
  },
  'GET /api/pk': (req, res, me, url) => {
    expirePks();
    const pk = (db.pks || []).find(x => x.id === +url.searchParams.get('id'));
    if (!pk) return send(res, 404, { error: 'PK battle not found' });
    send(res, 200, { pk: pkView(pk, me) });
  },
  'POST /api/pk/invite': async (req, res, me) => {
    const b = await readBody(req);
    expirePks();
    if (!liveStreamOf(me.id)) return send(res, 400, { error: 'Go live first, then invite a host to PK' });
    const target = db.users.find(u => u.id === b.toUserId ||
      (b.username && u.username.toLowerCase() === String(b.username).replace(/^@/, '').toLowerCase()));
    if (!target || target.id === me.id) return send(res, 400, { error: 'Choose another live host' });
    if (isBlockedEither(me.id, target.id)) return send(res, 403, { error: 'Blocked' });
    if (!liveStreamOf(target.id)) return send(res, 400, { error: '@' + target.username + ' is not live right now' });
    if (duoBusy(me.id)) return send(res, 409, { error: 'You are already in a PK or co-host. Finish that first.' });
    if (duoBusy(target.id)) return send(res, 409, { error: '@' + target.username + ' is already in a PK or co-host' });
    const pk = { id: id(), hostA: me.id, hostB: target.id,
      streamA: liveStreamOf(me.id).id, streamB: liveStreamOf(target.id).id,
      scoreA: 0, scoreB: 0, status: 'invited', durationSec: PK_DURATION_SEC,
      createdAt: now(), inviteExpiresAt: now() + 60000, winnerId: null, offer: null, answer: null, ice: [] };
    db.pks.push(pk); save();
    send(res, 200, { pk: pkView(pk, me) });
  },
  'POST /api/pk/respond': async (req, res, me) => {
    const b = await readBody(req);
    expirePks();
    const pk = (db.pks || []).find(x => x.id === b.pkId && x.status === 'invited' && x.hostB === me.id);
    if (!pk) return send(res, 404, { error: 'PK invite not found or expired' });
    if (!b.accept) { pk.status = 'declined'; save(); return send(res, 200, { pk: pkView(pk, me) }); }
    if (!liveStreamOf(pk.hostA) || !liveStreamOf(pk.hostB)) {
      pk.status = 'cancelled'; save();
      return send(res, 400, { error: 'Both hosts must be live to start PK' });
    }
    pk.streamA = liveStreamOf(pk.hostA).id; pk.streamB = liveStreamOf(pk.hostB).id;
    pk.status = 'active'; pk.startedAt = now(); pk.endsAt = now() + PK_DURATION_SEC * 1000;
    (db.cohosts || []).forEach(c => {
      if (c.status === 'active' &&
        ((c.hostA === pk.hostA && c.hostB === pk.hostB) || (c.hostA === pk.hostB && c.hostB === pk.hostA))) {
        c.status = 'ended'; c.endedAt = now(); c.endReason = 'started-pk';
      }
    });
    db.pkQueue = db.pkQueue.filter(q => q.userId !== pk.hostA && q.userId !== pk.hostB);
    save(); send(res, 200, { pk: pkView(pk, me) });
  },
  'POST /api/pk/random': async (req, res, me) => {
    expirePks();
    if (!liveStreamOf(me.id)) return send(res, 400, { error: 'Go live first, then find a PK opponent' });
    if (duoBusy(me.id)) return send(res, 409, { error: 'You are already in a PK or co-host. Finish that first.' });
    const waiting = (db.pkQueue || []).find(q => q.userId !== me.id && liveStreamOf(q.userId) &&
      !duoBusy(q.userId) && !isBlockedEither(me.id, q.userId));
    if (waiting) {
      const pk = startPk(waiting.userId, me.id);
      return send(res, 200, { matched: true, pk: pkView(pk, me) });
    }
    if (!(db.pkQueue || []).some(q => q.userId === me.id))
      db.pkQueue.push({ userId: me.id, createdAt: now() });
    save();
    send(res, 200, { matched: false, waiting: true, durationSec: PK_DURATION_SEC,
      note: 'Waiting for another live host to join PK matchmaking (5-minute battle).' });
  },
  'POST /api/pk/random/cancel': async (req, res, me) => {
    db.pkQueue = (db.pkQueue || []).filter(q => q.userId !== me.id);
    save(); send(res, 200, { ok: true, waiting: false });
  },
  'POST /api/pk/end': async (req, res, me) => {
    const b = await readBody(req);
    expirePks();
    const pk = (db.pks || []).find(x => x.id === b.pkId && (x.hostA === me.id || x.hostB === me.id));
    if (!pk) return send(res, 404, { error: 'PK battle not found' });
    if (pk.status === 'active') finishPk(pk, 'ended-early');
    else if (pk.status === 'invited') pk.status = 'cancelled';
    save(); send(res, 200, { pk: pkView(pk, me) });
  },
  'POST /api/pk/rematch': async (req, res, me) => {
    const b = await readBody(req);
    expirePks();
    const old = (db.pks || []).find(x => x.id === b.pkId && x.status === 'finished' &&
      (x.hostA === me.id || x.hostB === me.id));
    if (!old) return send(res, 404, { error: 'Finished PK battle not found' });
    const otherId = old.hostA === me.id ? old.hostB : old.hostA;
    if (!liveStreamOf(me.id) || !liveStreamOf(otherId))
      return send(res, 400, { error: 'Both hosts must be live for a rematch' });
    if (duoBusy(me.id) || duoBusy(otherId)) return send(res, 409, { error: 'A PK or co-host is already running' });
    const pk = { id: id(), hostA: me.id, hostB: otherId,
      streamA: liveStreamOf(me.id).id, streamB: liveStreamOf(otherId).id,
      scoreA: 0, scoreB: 0, status: 'invited', durationSec: PK_DURATION_SEC,
      createdAt: now(), inviteExpiresAt: now() + 60000, winnerId: null, offer: null, answer: null, ice: [] };
    db.pks.push(pk); save();
    send(res, 200, { pk: pkView(pk, me), note: 'Rematch invite sent (5-minute battle).' });
  },
  'POST /api/pk/signal': async (req, res, me) => {
    const b = await readBody(req);
    const pk = (db.pks || []).find(x => x.id === b.pkId && x.status === 'active' &&
      (x.hostA === me.id || x.hostB === me.id));
    if (!pk) return send(res, 404, { error: 'Active PK battle not found' });
    if (b.type === 'offer' && me.id === pk.hostA) pk.offer = b.data || null;
    else if (b.type === 'answer' && me.id === pk.hostB) pk.answer = b.data || null;
    else if (b.type === 'ice' && b.data) { pk.ice = pk.ice || []; pk.ice.push({ from: me.id, candidate: b.data }); }
    else return send(res, 400, { error: 'Invalid PK signal' });
    save(); send(res, 200, { ok: true });
  },
  // ---------- Co-host: shared live screen, no PK, no timer, no score ----------
  'GET /api/cohost/state': (req, res, me) => {
    expireCohosts(); expirePks();
    const liveHosts = db.streams.filter(s => s.live && s.hostId !== me.id)
      .filter(s => { const h = db.users.find(u => u.id === s.hostId);
        return h && !h.banned && canSeePrivate(me, h) && !isBlockedEither(me.id, h.id) && !duoBusy(h.id); })
      .map(s => ({ streamId: s.id, title: s.title, host: publicUser(db.users.find(u => u.id === s.hostId)) }));
    send(res, 200, { cohost: myCohost(me), liveHosts,
      note: 'Co-host live: share one split screen with another host. No timer, no score. Leave anytime, co-host as many times as you like.' });
  },
  'POST /api/cohost/invite': async (req, res, me) => {
    const b = await readBody(req);
    expireCohosts(); expirePks();
    if (!liveStreamOf(me.id)) return send(res, 400, { error: 'Go live first, then invite a co-host' });
    const target = db.users.find(u => u.id === b.toUserId ||
      (b.username && u.username.toLowerCase() === String(b.username).replace(/^@/, '').toLowerCase()));
    if (!target || target.id === me.id) return send(res, 400, { error: 'Choose another live host' });
    if (isBlockedEither(me.id, target.id)) return send(res, 403, { error: 'Blocked' });
    if (!liveStreamOf(target.id)) return send(res, 400, { error: '@' + target.username + ' is not live right now' });
    if (duoBusy(me.id)) return send(res, 409, { error: 'You are already in a PK or co-host. Finish that first.' });
    if (duoBusy(target.id)) return send(res, 409, { error: '@' + target.username + ' is already in a PK or co-host' });
    const c = { id: id(), hostA: me.id, hostB: target.id,
      streamA: liveStreamOf(me.id).id, streamB: liveStreamOf(target.id).id,
      status: 'invited', createdAt: now(), inviteExpiresAt: now() + 60000,
      offer: null, answer: null, ice: [] };
    db.cohosts.push(c); save();
    send(res, 200, { cohost: cohostView(c, me) });
  },
  'POST /api/cohost/respond': async (req, res, me) => {
    const b = await readBody(req);
    expireCohosts();
    const c = (db.cohosts || []).find(x => x.id === b.cohostId && x.status === 'invited' && x.hostB === me.id);
    if (!c) return send(res, 404, { error: 'Co-host invite not found or expired' });
    if (!b.accept) { c.status = 'declined'; save(); return send(res, 200, { cohost: cohostView(c, me) }); }
    if (!liveStreamOf(c.hostA) || !liveStreamOf(c.hostB)) {
      c.status = 'cancelled'; save();
      return send(res, 400, { error: 'Both hosts must be live to co-host' });
    }
    c.streamA = liveStreamOf(c.hostA).id; c.streamB = liveStreamOf(c.hostB).id;
    c.status = 'active'; c.startedAt = now();
    db.pkQueue = (db.pkQueue || []).filter(q => q.userId !== c.hostA && q.userId !== c.hostB);
    save(); send(res, 200, { cohost: cohostView(c, me) });
  },
  'POST /api/cohost/end': async (req, res, me) => {
    const b = await readBody(req);
    expireCohosts();
    const c = (db.cohosts || []).find(x => x.id === b.cohostId && (x.hostA === me.id || x.hostB === me.id));
    if (!c) return send(res, 404, { error: 'Co-host not found' });
    if (c.status === 'active') { c.status = 'ended'; c.endedAt = now(); c.endReason = 'left'; }
    else if (c.status === 'invited') c.status = 'cancelled';
    save(); send(res, 200, { cohost: cohostView(c, me), note: 'Co-host ended. Your live continues.' });
  },
  // Turn an active co-host into a 5-minute PK battle (both hosts are live
  // and already sharing the screen). Co-host ends, PK starts immediately.
  'POST /api/cohost/start-pk': async (req, res, me) => {
    const b = await readBody(req);
    expireCohosts(); expirePks();
    const c = (db.cohosts || []).find(x => x.id === b.cohostId && x.status === 'active' &&
      (x.hostA === me.id || x.hostB === me.id));
    if (!c) return send(res, 404, { error: 'Active co-host not found' });
    if (!liveStreamOf(c.hostA) || !liveStreamOf(c.hostB))
      return send(res, 400, { error: 'Both hosts must be live to start PK' });
    // Both must want it: this sends a PK invite; co-host continues until
    // the other host accepts, then co-host ends and the battle starts.
    if ((db.pks || []).some(x => x.status === 'invited' &&
        ((x.hostA === c.hostA && x.hostB === c.hostB) || (x.hostA === c.hostB && x.hostB === c.hostA))))
      return send(res, 409, { error: 'PK invite already sent. Waiting for your co-host to accept.' });
    const otherId = c.hostA === me.id ? c.hostB : c.hostA;
    const pk = { id: id(), hostA: me.id, hostB: otherId,
      streamA: liveStreamOf(me.id).id, streamB: liveStreamOf(otherId).id,
      scoreA: 0, scoreB: 0, status: 'invited', durationSec: PK_DURATION_SEC,
      createdAt: now(), inviteExpiresAt: now() + 60000, winnerId: null, offer: null, answer: null, ice: [] };
    db.pks.push(pk); save();
    send(res, 200, { pk: pkView(pk, me), cohost: cohostView(c, me),
      note: 'PK invite sent to your co-host (5-minute battle). Co-host continues until they accept.' });
  },
  'POST /api/cohost/signal': async (req, res, me) => {
    const b = await readBody(req);
    const c = (db.cohosts || []).find(x => x.id === b.cohostId && x.status === 'active' &&
      (x.hostA === me.id || x.hostB === me.id));
    if (!c) return send(res, 404, { error: 'Active co-host not found' });
    if (b.type === 'offer' && me.id === c.hostA) c.offer = b.data || null;
    else if (b.type === 'answer' && me.id === c.hostB) c.answer = b.data || null;
    else if (b.type === 'ice' && b.data) { c.ice = c.ice || []; c.ice.push({ from: me.id, candidate: b.data }); }
    else return send(res, 400, { error: 'Invalid co-host signal' });
    save(); send(res, 200, { ok: true });
  },

  'GET /api/sounds': (req, res) => { send(res, 200, { sounds: SOUNDS, note: 'Original built-in tones generated in the app. No copyrighted music.' }); },
  'POST /api/auth/otp/request': async (req, res) => {
    const b = await readBody(req); const phone = normPhone(b.phone);
    if (phone.length < 7) return send(res, 400, { error: 'Enter your mobile number' });
    if (!db.users.some(u => normPhone(u.phone) === phone)) return send(res, 404, { error: 'No account with this mobile number. Create an account first.' });
    if (!rateOk('otp:' + phone, 3, 600000)) return send(res, 429, { error: 'Too many codes — please wait' });
    const code = String(Math.floor(100000 + Math.random() * 900000));
    otpStore.set(phone, { code, expires: now() + 10 * 60 * 1000 });
    // TEST MODE: no SMS provider is connected, so no SMS is sent. The code is
    // shown here only for testing until an SMS service is connected.
    send(res, 200, { ok: true, testMode: true, testCode: code,
      message: 'TEST MODE: SMS is not connected yet, so no SMS was sent. Use mobile + password, or enter this test code: ' + code });
  },
  'POST /api/auth/otp/verify': async (req, res) => {
    const b = await readBody(req); const phone = normPhone(b.phone);
    const rec = otpStore.get(phone);
    if (!rec || rec.expires < now() || rec.code !== String(b.code || '')) return send(res, 401, { error: 'Wrong or expired code' });
    otpStore.delete(phone);
    const u = db.users.find(x => normPhone(x.phone) === phone);
    if (!u || u.banned) return send(res, 403, { error: 'Account not available' });
    const t = sessionToken(u.id);
    send(res, 200, { me: ownUser(u), sessionToken: t, sessionExpiresAt: now() + SESSION_MAX_AGE_MS, rememberMe: true, testMode: true },
      { 'Set-Cookie': sessionCookie(t, req) });
  },
  'POST /api/post/save': async (req, res, me) => {
    const b = await readBody(req); ensureUser(me);
    const post = (db.posts || []).find(x => x.id === b.postId);
    if (!post) return send(res, 404, { error: 'Post not found' });
    const i = me.savedPostIds.indexOf(post.id);
    if (i >= 0) me.savedPostIds.splice(i, 1); else me.savedPostIds.push(post.id);
    save(); send(res, 200, { saved: i < 0, savedPostIds: me.savedPostIds });
  },
  'GET /api/notifications': (req, res, me) => {
    ensureState();
    send(res, 200, { notifications: db.notifications.filter(n => n.userId === me.id).slice(-100).reverse(),
      unread: db.notifications.filter(n => n.userId === me.id && !n.read).length });
  },
  'POST /api/notifications/read': async (req, res, me) => {
    ensureState(); db.notifications.forEach(n => { if (n.userId === me.id) n.read = true; });
    save(); send(res, 200, { ok: true });
  },
  'POST /api/support': async (req, res, me) => {
    const b = await readBody(req); ensureState();
    const kind = ['support','creator','business','contact'].includes(b.kind) ? b.kind : 'support';
    if (!String(b.message || '').trim()) return send(res, 400, { error: 'Write your message first' });
    if (!rateOk('support:' + me.id, 5, 3600000)) return send(res, 429, { error: 'Too many messages — please wait' });
    const t = { id: id(), userId: me.id, username: me.username, kind,
      subject: String(b.subject || kind).slice(0, 120), message: String(b.message).slice(0, 2000),
      status: 'open', reply: '', createdAt: now() };
    db.supportTickets.push(t); save();
    send(res, 200, { ok: true, ticket: t, message: 'Sent to Glow Live admin. Reply will appear in your notifications.' });
  },
  'GET /api/support': (req, res, me) => {
    ensureState(); send(res, 200, { tickets: db.supportTickets.filter(t => t.userId === me.id).slice().reverse() });
  },
  'GET /api/replays': (req, res, me, url) => {
    ensureState();
    const hostId = +url.searchParams.get('hostId') || 0;
    const list = db.replays.filter(r => !hostId || r.hostId === hostId)
      .filter(r => { const h = db.users.find(u => u.id === r.hostId);
        return h && !h.banned && canSeePrivate(me, h) && !isBlockedEither(me.id, h.id); })
      .slice(-50).reverse().map(r => ({ ...r, host: publicUser(db.users.find(u => u.id === r.hostId)) }));
    send(res, 200, { replays: list, note: 'Replay video appears only if the host recorded it in the app; otherwise this is the live summary.' });
  },
  'POST /api/stream/replay': async (req, res, me) => {
    const b = await readBody(req); ensureState();
    const s = db.streams.find(x => x.id === b.streamId && x.hostId === me.id);
    if (!s) return send(res, 404, { error: 'Stream not found' });
    const dataUrl = String(b.dataUrl || '');
    if (!dataUrl.startsWith('data:video/') || dataUrl.length > 11000000)
      return send(res, 400, { error: 'Replay video too large (max about 8 MB)' });
    s.replayDataUrl = dataUrl;
    const r = db.replays.find(x => x.streamId === s.id);
    if (r) r.dataUrl = dataUrl;
    save(); send(res, 200, { ok: true });
  },
  'GET /api/stream/ranking': (req, res, me, url) => {
    const s = db.streams.find(x => x.id === +url.searchParams.get('id'));
    if (!s) return send(res, 404, { error: 'Stream not found' });
    const ranking = Object.entries(s.gifters || {}).map(([uid, coins]) => ({
      user: publicUser(db.users.find(u => u.id === +uid)), coins })).filter(x => x.user)
      .sort((a, b) => b.coins - a.coins).slice(0, 20);
    const liveRanking = db.streams.filter(x => x.live).map(x => ({ streamId: x.id, title: x.title,
      host: publicUser(db.users.find(u => u.id === x.hostId)), giftCoins: x.giftCoins || 0,
      viewers: (x.viewers || []).length })).sort((a, b) => b.giftCoins - a.giftCoins).slice(0, 20);
    send(res, 200, { ranking, liveRanking });
  },
  'POST /api/stream/moderator': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId && x.hostId === me.id && x.live);
    if (!s) return send(res, 404, { error: 'Your live stream not found' });
    const target = db.users.find(u => u.id === b.userId || u.username.toLowerCase() === String(b.username || '').replace(/^@/, '').toLowerCase());
    if (!target || target.id === me.id) return send(res, 400, { error: 'Choose another user' });
    s.moderators = s.moderators || [];
    if (b.remove) s.moderators = s.moderators.filter(x => x !== target.id);
    else if (!s.moderators.includes(target.id)) { s.moderators.push(target.id);
      notify(target.id, 'live', '@' + me.username + ' made you a moderator in their live', s.id); }
    save(); send(res, 200, { moderators: s.moderators });
  },
  'POST /api/stream/mod-action': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId && x.live);
    if (!s) return send(res, 404, { error: 'Stream not found' });
    const canMod = s.hostId === me.id || (s.moderators || []).includes(me.id) || me.isAdmin;
    if (!canMod) return send(res, 403, { error: 'Host/moderator only' });
    if (b.action === 'delete-comment') {
      const i = db.comments.findIndex(c => c.id === b.commentId && c.streamId === s.id);
      if (i >= 0) db.comments.splice(i, 1);
    } else if (b.action === 'mute' || b.action === 'unmute' || b.action === 'kick') {
      const targetId = +b.userId;
      if (!targetId || targetId === s.hostId) return send(res, 400, { error: 'Invalid user' });
      s.muted = s.muted || []; s.kicked = s.kicked || [];
      if (b.action === 'mute' && !s.muted.includes(targetId)) s.muted.push(targetId);
      if (b.action === 'unmute') s.muted = s.muted.filter(x => x !== targetId);
      if (b.action === 'kick') { if (!s.kicked.includes(targetId)) s.kicked.push(targetId);
        s.viewers = (s.viewers || []).filter(v => v !== targetId); }
    } else return send(res, 400, { error: 'Invalid action' });
    save(); send(res, 200, { ok: true, muted: s.muted || [], kicked: s.kicked || [] });
  },
  'POST /api/stream/guest/invite': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId && x.hostId === me.id && x.live);
    if (!s) return send(res, 404, { error: 'Your live stream not found' });
    s.guests = s.guests || []; s.guestInvites = s.guestInvites || [];
    if (s.guests.length >= 4) return send(res, 400, { error: 'Guest limit reached (4 guests)' });
    const target = db.users.find(u => u.id === b.userId || u.username.toLowerCase() === String(b.username || '').replace(/^@/, '').toLowerCase());
    if (!target || target.id === me.id || isBlockedEither(me.id, target.id)) return send(res, 400, { error: 'Choose another user' });
    if (!s.guestInvites.includes(target.id)) s.guestInvites.push(target.id);
    notify(target.id, 'live', '@' + me.username + ' invited you as a guest in their live', s.id);
    save(); send(res, 200, { guests: s.guests, guestInvites: s.guestInvites });
  },
  'POST /api/stream/guest/respond': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId && x.live);
    if (!s || !(s.guestInvites || []).includes(me.id)) return send(res, 404, { error: 'Guest invitation not found' });
    s.guestInvites = s.guestInvites.filter(x => x !== me.id); s.guests = s.guests || [];
    if (b.accept && s.guests.length < 4 && !s.guests.includes(me.id)) s.guests.push(me.id);
    save(); send(res, 200, { guests: s.guests });
  },
  'POST /api/stream/guest/leave': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId);
    if (s) { s.guests = (s.guests || []).filter(x => x !== me.id);
      if (s.hostId === me.id && b.userId) s.guests = s.guests.filter(x => x !== +b.userId); save(); }
    send(res, 200, { ok: true });
  },
  // admin (Shakir only)
  'GET /api/admin': (req, res, me) => {
    if (!isStaff(me)) return send(res, 403, { error: 'Admin only' });
    ensureState();
    const dayAgo = now() - 24 * 3600 * 1000;
    const stats = { totalUsers: db.users.length,
      activeUsers24h: db.users.filter(u => (u.lastSeenAt || 0) > dayAgo).length,
      onlineNow: db.users.filter(u => now() - (u.lastSeenAt || 0) < 120000).length,
      totalVideos: (db.posts || []).filter(p => p.type === 'video').length,
      totalPosts: (db.posts || []).length, liveNow: db.streams.filter(s => s.live).length,
      totalStreams: db.streams.length, openReports: db.reports.filter(r => r.status === 'open').length,
      openSupport: db.supportTickets.filter(t => t.status === 'open').length,
      pendingWithdrawals: db.withdrawals.filter(w => w.status === 'pending').length,
      newAccounts24h: db.users.filter(u => (u.createdAt || 0) > dayAgo).length,
      flaggedFake: db.users.filter(u => u.flaggedFake).length,
      ownerRevenueSar: +db.ownerRevenueSar.toFixed(2),
      giftCoinsTotal: db.transactions.filter(t => t.type === 'gift_sent').reduce((a, t) => a - (t.coins || 0), 0) };
    send(res, 200, { stats, users: db.users.map(ownUser), streams: db.streams.slice(-50).reverse(),
      posts: (db.posts || []).slice(-50).reverse().map(p => ({ id: p.id, userId: p.userId, type: p.type,
        caption: p.caption, hidden: !!p.hidden, likeCount: (p.likedBy || []).length, createdAt: p.createdAt,
        author: publicUser(db.users.find(u => u.id === p.userId)) })),
      transactions: db.transactions.slice(-100).reverse(), withdrawals: db.withdrawals.slice().reverse(),
      reports: db.reports.slice().reverse(), supportTickets: db.supportTickets.slice().reverse(),
      replays: db.replays.slice(-20).reverse(),
      pks: (db.pks || []).slice(-50).reverse().map(x => pkView(x, me)),
      cohosts: (db.cohosts || []).slice(-50).reverse().map(x => cohostView(x, me)),
      ownerRevenueSar: +db.ownerRevenueSar.toFixed(2), settings: settingsView(), gifts: giftsList(),
      pushNote: 'Broadcast sends an in-app notification to all users. Real phone push needs push keys (FCM/APNs) — not connected yet.' });
  },
  'POST /api/admin/withdraw': async (req, res, me) => {
    if (!isStaff(me)) return send(res, 403, { error: 'Admin only' });
    const b = await readBody(req);
    const w = db.withdrawals.find(x => x.id === b.id && x.status === 'pending');
    if (!w) return send(res, 404, { error: 'Withdrawal not found' });
    w.status = b.approve ? 'approved' : 'rejected';
    if (!b.approve) { const u = db.users.find(x => x.id === w.userId); if (u) u.balanceSar = +(u.balanceSar + w.amountSar).toFixed(2); }
    save(); send(res, 200, { ok: true, note: 'Test mode: approval records the decision; real payout needs a payment account.' });
  },
  'POST /api/admin/ban': async (req, res, me) => {
    if (!isStaff(me)) return send(res, 403, { error: 'Admin only' });
    const b = await readBody(req);
    const u = db.users.find(x => x.id === b.userId && !x.isAdmin);
    if (u) { u.banned = !!b.ban; u.sessions = []; save(); }
    send(res, 200, { ok: true });
  },
  'POST /api/admin/coins': async (req, res, me) => {
    if (!isStaff(me)) return send(res, 403, { error: 'Admin only' });
    const b = await readBody(req);
    const u = db.users.find(x => x.id === b.userId);
    if (u) { u.coins = Math.max(0, u.coins + (+b.coins || 0)); tx(u.id, 'admin_adjust', +b.coins || 0, 0, 'Admin coin adjustment'); save(); }
    send(res, 200, { ok: true });
  },
  'POST /api/admin/post': async (req, res, me) => {
    if (!isStaff(me)) return send(res, 403, { error: 'Admin only' });
    const b = await readBody(req);
    const post = (db.posts || []).find(x => x.id === b.postId);
    if (!post) return send(res, 404, { error: 'Post not found' });
    if (b.action === 'delete') db.posts = db.posts.filter(x => x.id !== post.id);
    else post.hidden = b.action !== 'unhide';
    save(); send(res, 200, { ok: true });
  },
  'POST /api/admin/report': async (req, res, me) => {
    if (!isStaff(me)) return send(res, 403, { error: 'Admin only' });
    const b = await readBody(req);
    const r = db.reports.find(x => x.id === b.id);
    if (!r) return send(res, 404, { error: 'Report not found' });
    r.status = b.status === 'dismissed' ? 'dismissed' : 'resolved'; r.resolvedAt = now();
    save(); send(res, 200, { ok: true });
  },
  'POST /api/admin/settings': async (req, res, me) => {
    if (!me.isAdmin) return send(res, 403, { error: 'Owner admin only' });
    const b = await readBody(req); ensureState();
    if (b.hostPct !== undefined) {
      const hostPct = Math.round(+b.hostPct);
      if (!(hostPct >= 0 && hostPct <= 100)) return send(res, 400, { error: 'Host percent must be 0-100' });
      db.adminSettings.hostPct = hostPct; db.adminSettings.ownerPct = 100 - hostPct;
    }
    if (b.giftId && b.coins !== undefined) {
      if (!GIFTS.some(g => g.id === b.giftId)) return send(res, 400, { error: 'Invalid gift' });
      const coins = Math.round(+b.coins);
      if (!(coins >= 1 && coins <= 1000000)) return send(res, 400, { error: 'Gift price must be 1-1000000 coins' });
      db.adminSettings.giftPrices[b.giftId] = coins;
    }
    save(); send(res, 200, { ok: true, settings: settingsView(), gifts: giftsList() });
  },
  'POST /api/admin/broadcast': async (req, res, me) => {
    if (!me.isAdmin) return send(res, 403, { error: 'Owner admin only' });
    const b = await readBody(req);
    if (!String(b.text || '').trim()) return send(res, 400, { error: 'Write the announcement first' });
    db.users.filter(u => !u.banned).forEach(u => notify(u.id, 'admin', '📣 Glow Live: ' + String(b.text).slice(0, 250), null));
    save(); send(res, 200, { ok: true, sent: db.users.length,
      note: 'In-app notification sent to all users. Real phone push needs FCM/APNs keys.' });
  },
  'POST /api/admin/support': async (req, res, me) => {
    if (!isStaff(me)) return send(res, 403, { error: 'Admin only' });
    const b = await readBody(req); ensureState();
    const t = db.supportTickets.find(x => x.id === b.id);
    if (!t) return send(res, 404, { error: 'Ticket not found' });
    t.reply = String(b.reply || '').slice(0, 2000); t.status = b.close ? 'closed' : 'answered';
    notify(t.userId, 'admin', 'Support reply: ' + (t.reply || 'Your ticket was updated'), t.id);
    save(); send(res, 200, { ok: true });
  },
  'POST /api/admin/role': async (req, res, me) => {
    if (!me.isAdmin) return send(res, 403, { error: 'Owner admin only' });
    const b = await readBody(req);
    const u = db.users.find(x => x.id === b.userId && !x.isAdmin);
    if (!u) return send(res, 404, { error: 'User not found' });
    if (b.role) u.role = ['user','moderator','creator'].includes(b.role) ? b.role : 'user';
    if (b.suspendDays !== undefined) u.suspendedUntil = +b.suspendDays > 0 ? now() + +b.suspendDays * 86400000 : 0;
    if (b.flagFake !== undefined) u.flaggedFake = !!b.flagFake;
    save(); send(res, 200, { ok: true, user: ownUser(u) });
  },
};


// ---------- Google / Facebook sign-in (OAuth authorization-code flow) ----------
// Credentials come ONLY from environment variables set by Shakir in the
// Render dashboard — never hardcoded, never invented:
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
//   FACEBOOK_APP_ID, FACEBOOK_APP_SECRET
// Callback URLs to register in Google/Facebook developer consoles:
//   https://glow-live.onrender.com/auth/google/callback
//   https://glow-live.onrender.com/auth/facebook/callback
// APP_BASE_URL overrides the public base (default below) for other domains.
// *_TOKEN_URL / *_PROFILE_URL overrides exist only so tests can use a local
// mock provider; leave them unset in production.
const APP_BASE_URL = (process.env.APP_BASE_URL || 'https://glow-live.onrender.com').replace(/\/$/, '');
function oauthConfig(provider) {
  if (provider === 'google') return {
    id: process.env.GOOGLE_CLIENT_ID || '', secret: process.env.GOOGLE_CLIENT_SECRET || '',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    profileUrl: process.env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: 'openid email profile' };
  return {
    id: process.env.FACEBOOK_APP_ID || '', secret: process.env.FACEBOOK_APP_SECRET || '',
    authUrl: 'https://www.facebook.com/v21.0/dialog/oauth',
    tokenUrl: process.env.FACEBOOK_TOKEN_URL || 'https://graph.facebook.com/v21.0/oauth/access_token',
    profileUrl: process.env.FACEBOOK_PROFILE_URL || 'https://graph.facebook.com/me?fields=id,name,email,picture.type(large)',
    scope: 'public_profile,email' };
}
function authProviders() {
  return { google: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    facebook: !!(process.env.FACEBOOK_APP_ID && process.env.FACEBOOK_APP_SECRET), email: true };
}
const oauthStates = new Map(); // state -> { provider, verifier, expires } (single instance)
function redirect(res, location, headers) {
  res.writeHead(302, { Location: location, ...(headers || {}) }); res.end();
}
function oauthStart(req, res, provider) {
  const cfg = oauthConfig(provider);
  if (!cfg.id || !cfg.secret) {
    const name = provider === 'google' ? 'Google' : 'Facebook';
    return redirect(res, '/?authError=' + encodeURIComponent(
      name + ' sign-in is being set up and is not ready yet. Please use email sign-in for now.'));
  }
  const state = crypto.randomBytes(24).toString('hex');
  const verifier = crypto.randomBytes(32).toString('base64url');
  oauthStates.set(state, { provider, verifier, expires: now() + 10 * 60 * 1000 });
  const params = new URLSearchParams({ client_id: cfg.id,
    redirect_uri: APP_BASE_URL + '/auth/' + provider + '/callback',
    response_type: 'code', scope: cfg.scope, state });
  if (provider === 'google') {
    params.set('code_challenge', crypto.createHash('sha256').update(verifier).digest('base64url'));
    params.set('code_challenge_method', 'S256');
    params.set('prompt', 'select_account');
  }
  redirect(res, cfg.authUrl + '?' + params.toString(),
    { 'Set-Cookie': `glow_oauth_state=${state}; HttpOnly; Path=/auth; SameSite=Lax; Max-Age=600` });
}
function uniqueUsername(base) {
  let root = String(base || 'glow').toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 24) || 'glow';
  if (root.length < 3) root += 'live';
  let candidate = root, n = 1;
  while (db.users.some(u => u.username.toLowerCase() === candidate.toLowerCase()))
    candidate = root + (++n);
  return candidate;
}
// Find-or-create by provider id, else link by verified provider email,
// else create a new account that must complete profile (gender/DOB/mobile).
function oauthUser(provider, profile) {
  const providerId = String(profile.id || '');
  if (!providerId) throw new Error('provider profile has no id');
  const email = String(profile.email || '').trim().toLowerCase();
  // Google: only trust email for linking when Google says it is verified.
  // Facebook Graph email comes from a Meta-confirmed account email.
  const emailTrusted = !!email && (provider === 'facebook' || profile.emailVerified === true);
  let u = db.users.find(x => x.providerIds && x.providerIds[provider] === providerId);
  let created = false, linked = false;
  if (!u && emailTrusted) {
    u = db.users.find(x => x.email && x.email.toLowerCase() === email);
    if (u) linked = true;
  }
  if (!u) {
    const username = uniqueUsername(email ? email.split('@')[0] : profile.name);
    u = makeUser({ displayName: profile.name || username, username,
      email: emailTrusted ? email : '', phone: '', gender: '', dob: '', country: '',
      bio: '', avatarUrl: profile.picture || '', profileComplete: false,
      password: crypto.randomBytes(24).toString('hex') });
    u.providerIds = { [provider]: providerId };
    db.users.push(u);
    tx(u.id, 'welcome', SETTINGS.welcomeCoins, 0, 'Welcome bonus — test coins, no real money');
    created = true;
  } else {
    ensureUser(u);
    u.providerIds[provider] = providerId;
    if (!u.avatarUrl && profile.picture) u.avatarUrl = profile.picture;
    if (emailTrusted && !u.email) u.email = email;
  }
  if (u.banned) throw new Error('banned');
  save();
  return { user: u, created, linked };
}
async function oauthCallback(req, res, provider, url) {
  const fail = msg => redirect(res, '/?authError=' + encodeURIComponent(msg));
  try {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state') || '';
    const cookieState = ((req.headers.cookie || '').match(/glow_oauth_state=([a-f0-9]+)/) || [])[1];
    const saved = oauthStates.get(state);
    oauthStates.delete(state);
    if (!code || !saved || saved.provider !== provider || saved.expires < now() || cookieState !== state)
      return fail('Sign-in expired or was cancelled. Please try again.');
    const cfg = oauthConfig(provider);
    if (!cfg.id || !cfg.secret) return fail('This sign-in is being set up. Please use email sign-in for now.');
    const body = new URLSearchParams({ code, client_id: cfg.id, client_secret: cfg.secret,
      redirect_uri: APP_BASE_URL + '/auth/' + provider + '/callback', grant_type: 'authorization_code' });
    if (provider === 'google') body.set('code_verifier', saved.verifier);
    const tokenRes = await fetch(cfg.tokenUrl, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData.access_token) return fail('Sign-in failed. Please try again or use email.');
    const profRes = await fetch(cfg.profileUrl, { headers: { Authorization: 'Bearer ' + tokenData.access_token } });
    const prof = await profRes.json().catch(() => ({}));
    if (!profRes.ok || !(prof.sub || prof.id)) return fail('Could not read your profile. Please try again or use email.');
    const profile = provider === 'google'
      ? { id: prof.sub, name: prof.name, email: prof.email, emailVerified: prof.email_verified === true || prof.email_verified === 'true', picture: prof.picture }
      : { id: prof.id, name: prof.name, email: prof.email, emailVerified: true,
          picture: prof.picture && prof.picture.data ? prof.picture.data.url : '' };
    const { user } = oauthUser(provider, profile);
    const t = sessionToken(user.id);
    redirect(res, user.profileComplete ? '/?auth=success' : '/?auth=complete-profile',
      { 'Set-Cookie': [sessionCookie(t, req), 'glow_oauth_state=; Path=/auth; Max-Age=0'] });
  } catch (e) {
    console.error('oauth callback failed', provider, e.message);
    fail(e.message === 'banned' ? 'Account banned by admin' : 'Sign-in failed. Please try again or use email.');
  }
}

function creditHost(hostId, coins, fromUser, detail) {
  const host = db.users.find(u => u.id === hostId);
  if (!host) return;
  ensureState(); const hostDiamonds = Math.floor(coins * db.adminSettings.hostPct / 100);
  host.diamonds += hostDiamonds;
  db.ownerRevenueSar += coins * SETTINGS.coinSar * db.adminSettings.ownerPct / 100;
  notify(hostId, 'gift', '@' + fromUser.username + ' sent you ' + detail + ' (' + coins + ' coins)', fromUser.id);
  db.giftTotals[giftKey(fromUser.id, hostId)] = (db.giftTotals[giftKey(fromUser.id, hostId)] || 0) + coins;
  tx(hostId, 'gift_earning', 0, hostDiamonds, `${detail} from @${fromUser.username}: ${coins} coins, host ${db.adminSettings.hostPct}% = ${hostDiamonds} diamonds`);
  tx(fromUser.id, 'gift_sent', -coins, 0, `${detail} to @${host.username}: ${coins} coins`);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/health') return send(res, 200, { ok: true, app: 'Glow Live', testMode: true });
    if (url.pathname === '/auth/google') return oauthStart(req, res, 'google');
    if (url.pathname === '/auth/facebook') return oauthStart(req, res, 'facebook');
    if (url.pathname === '/auth/google/callback') return await oauthCallback(req, res, 'google', url);
    if (url.pathname === '/auth/facebook/callback') return await oauthCallback(req, res, 'facebook', url);
    if (url.pathname.startsWith('/api/')) {
      const key = req.method + ' ' + url.pathname;
      const handler = routes[key];
      if (!handler) return send(res, 404, { error: 'Not found. Please update the app and try again.' });
      const open = ['POST /api/signup', 'POST /api/login', 'GET /api/auth/providers', 'POST /api/auth/otp/request', 'POST /api/auth/otp/verify', 'GET /api/sounds'].includes(key);
      const me = authUser(req);
      if (!open && !me) return send(res, 401, { error: 'Please log in first' });
      if (me && me.banned && !me.isAdmin) return send(res, 403, { error: 'Account banned' });
      if (me && !me.isAdmin && me.suspendedUntil && me.suspendedUntil > now() && !['GET /api/state','POST /api/logout'].includes(key)) return send(res, 403, { error: 'Account suspended by admin until ' + new Date(me.suspendedUntil).toDateString() });
      // Google/Facebook accounts must finish profile (18+ check) before
      // going live, posting, messaging, gifting, etc.
      if (me) ensureUser(me);
      const profileGateOpen = ['GET /api/state', 'POST /api/profile/complete', 'POST /api/logout', 'POST /api/auth/remember'].includes(key);
      if (me && me.profileComplete === false && !profileGateOpen)
        return send(res, 403, { error: 'Please complete your profile first (gender, date of birth, mobile number).' });
      if (req._sessionRefreshed) { // sliding expiry: re-issue the 1-year cookie
        const origWriteHead = res.writeHead.bind(res);
        res.writeHead = (code, headers) => {
          headers = { ...(headers || {}) };
          if (!headers['Set-Cookie']) headers['Set-Cookie'] = sessionCookie(req._sessionRefreshed, req);
          return origWriteHead(code, headers);
        };
      }
      return await handler(req, res, me, url);
    }
    // static files (PWA shell) + SPA fallback
    const STATIC = {
      '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8', 'no-cache'],
      '/sw.js': ['sw.js', 'text/javascript; charset=utf-8', 'no-cache'],
      '/icons/icon-192.png': ['icons/icon-192.png', 'image/png', 'public, max-age=604800'],
      '/icons/icon-512.png': ['icons/icon-512.png', 'image/png', 'public, max-age=604800'],
    };
    const asset = STATIC[url.pathname];
    if (asset) {
      const headers = { 'Content-Type': asset[1], 'Cache-Control': asset[2] };
      if (url.pathname === '/sw.js') headers['Service-Worker-Allowed'] = '/';
      res.writeHead(200, headers);
      return res.end(fs.readFileSync(path.join(__dirname, 'public', asset[0])));
    }
    const file = path.join(__dirname, 'public', 'index.html');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(fs.readFileSync(file));
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Something went wrong. Please try again in a moment.' });
  }
});

loadState().then(state => {
  db = { ...emptyState(), ...state };
  db.pks = db.pks || []; db.pkQueue = db.pkQueue || [];
  db.users.forEach(ensureUser); seedAdmin();
  server.listen(PORT, () => console.log(`Glow Live running on port ${PORT} (test mode, storage: ${pgPool ? 'Postgres' : DATA_FILE})`));
}).catch(e => { console.error('Failed to load state', e); process.exit(1); });
