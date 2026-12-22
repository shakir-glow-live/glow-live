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
const WITHDRAW_METHODS = ['EasyPaisa', 'JazzCash', 'Bank Transfer', 'PayPal', 'Wise', 'SEPA (Europe)', 'UK Bank', 'US Bank'];

// ---------- storage: Postgres if DATABASE_URL, else JSON file ----------
let db = null;
let pgPool = null;
function emptyState() {
  return { users: [], streams: [], comments: [], messages: [], transactions: [], withdrawals: [], reports: [], follows: [], blocks: [], calls: [], giftTotals: {}, ownerRevenueSar: 0, seq: 1 };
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
function makeUser(u) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { id: id(), coins: SETTINGS.welcomeCoins, diamonds: 0, balanceSar: 0, followers: 0, following: 0,
    banned: false, isAdmin: false, videoCallTarget: 500, online: true, createdAt: now(),
    salt, pwHash: hashPw(u.password, salt), ...u, password: undefined };
}
function publicUser(u) {
  if (!u) return null;
  const { pwHash, salt, ...rest } = u; return rest;
}
function sessionToken(userId) {
  const t = crypto.randomBytes(32).toString('hex');
  const u = db.users.find(x => x.id === userId);
  u.sessions = (u.sessions || []).concat(t).slice(-5); save();
  return t;
}
function authUser(req) {
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/glow_session=([a-f0-9]+)/);
  if (!m) return null;
  return db.users.find(u => (u.sessions || []).includes(m[1])) || null;
}
function tx(userId, type, coins, diamonds, detail) {
  db.transactions.push({ id: id(), userId, type, coins: coins || 0, diamonds: diamonds || 0, detail, createdAt: now() });
}
function giftKey(fromId, toId) { return fromId + '->' + toId; }

function seedAdmin() {
  let admin = db.users.find(u => u.username === ADMIN_USERNAME);
  if (!admin) {
    admin = makeUser({ displayName: 'Shakir', username: ADMIN_USERNAME, email: '', phone: '', gender: 'male',
      dob: '', country: 'Saudi Arabia', bio: 'Owner of Glow Live', password: ADMIN_PASSWORD || crypto.randomBytes(24).toString('hex') });
    admin.isAdmin = true; db.users.push(admin); save();
    console.log('Admin account created:', ADMIN_USERNAME, ADMIN_PASSWORD ? '(password from ADMIN_PASSWORD env)' : '(ADMIN_PASSWORD env not set — set it and restart to set admin password)');
  } else if (ADMIN_PASSWORD && hashPw(ADMIN_PASSWORD, admin.salt) !== admin.pwHash) {
    admin.pwHash = hashPw(ADMIN_PASSWORD, admin.salt); save();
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
  for await (const chunk of req) { data += chunk; if (data.length > 2e6) throw new Error('too big'); }
  return data ? JSON.parse(data) : {};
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
    const live = db.streams.filter(s => s.live).map(s => ({ ...s, host: publicUser(db.users.find(u => u.id === s.hostId)) }));
    const creators = db.users.filter(u => !u.banned).map(publicUser);
    send(res, 200, { me: publicUser(me), gifts: GIFTS, packs: PACKS, settings: SETTINGS,
      withdrawMethods: WITHDRAW_METHODS, streams: live, creators });
  },
  'POST /api/signup': async (req, res) => {
    const b = await readBody(req);
    if (!b.displayName || !b.username || !b.password || b.password.length < 6) return send(res, 400, { error: 'Name, username and password (6+ chars) required' });
    if (!['male', 'female'].includes(b.gender)) return send(res, 400, { error: 'Select male or female' });
    if (!ageOk(b.dob)) return send(res, 400, { error: 'You must be 18 or older' });
    if (!b.mobile || !b.email || !/@/.test(b.email)) return send(res, 400, { error: 'Mobile number and valid email required' });
    if (db.users.some(u => u.username.toLowerCase() === b.username.toLowerCase())) return send(res, 409, { error: 'Username already taken' });
    const u = makeUser({ displayName: b.displayName, username: b.username, email: b.email, phone: b.mobile,
      gender: b.gender, dob: b.dob, country: b.country || '', bio: b.bio || '', password: b.password });
    db.users.push(u); tx(u.id, 'welcome', SETTINGS.welcomeCoins, 0, 'Welcome bonus — test coins, no real money');
    const t = sessionToken(u.id);
    send(res, 200, { me: publicUser(u) }, { 'Set-Cookie': `glow_session=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000` });
  },
  'POST /api/login': async (req, res) => {
    const b = await readBody(req);
    const u = db.users.find(x => x.username.toLowerCase() === String(b.username || '').toLowerCase());
    if (!u || hashPw(String(b.password || ''), u.salt) !== u.pwHash) return send(res, 401, { error: 'Wrong username or password' });
    if (u.banned) return send(res, 403, { error: 'Account banned by admin' });
    const t = sessionToken(u.id);
    send(res, 200, { me: publicUser(u) }, { 'Set-Cookie': `glow_session=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000` });
  },
  'POST /api/logout': (req, res, me) => { me.sessions = []; save(); send(res, 200, { ok: true }, { 'Set-Cookie': 'glow_session=; Path=/; Max-Age=0' }); },
  'POST /api/profile': async (req, res, me) => {
    const b = await readBody(req);
    if (b.displayName) me.displayName = b.displayName;
    if (b.bio !== undefined) me.bio = b.bio;
    if (b.country) me.country = b.country;
    if (b.videoCallTarget) me.videoCallTarget = Math.max(1, +b.videoCallTarget || 500);
    save(); send(res, 200, { me: publicUser(me) });
  },
  'POST /api/follow': async (req, res, me) => {
    const b = await readBody(req);
    const target = db.users.find(u => u.id === b.userId);
    if (!target || target.id === me.id) return send(res, 400, { error: 'Invalid user' });
    const i = db.follows.findIndex(f => f.from === me.id && f.to === target.id);
    if (i >= 0) { db.follows.splice(i, 1); target.followers--; me.following--; }
    else { db.follows.push({ from: me.id, to: target.id }); target.followers++; me.following++; }
    save(); send(res, 200, { following: i < 0 });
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
      entryCoins: Math.max(0, +b.entryCoins || 100), live: true, viewers: [], likes: 0, startedAt: now(), unlockedBy: [me.id] };
    db.streams.push(s); save(); send(res, 200, { stream: s });
  },
  'POST /api/stream/end': async (req, res, me) => {
    db.streams.forEach(s => { if (s.hostId === me.id) s.live = false; });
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
    if (!s.viewers.includes(me.id)) { s.viewers.push(me.id); save(); }
    const locked = s.mode === 'premium' && !s.unlockedBy.includes(me.id) && !me.isAdmin;
    send(res, 200, { stream: { ...s, host: publicUser(db.users.find(u => u.id === s.hostId)) }, locked,
      comments: db.comments.filter(c => c.streamId === s.id).slice(-100) });
  },
  'POST /api/stream/unlock': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId && x.live);
    if (!s) return send(res, 404, { error: 'Stream not found' });
    if (s.unlockedBy.includes(me.id)) return send(res, 200, { ok: true });
    if (me.coins < s.entryCoins) return send(res, 400, { error: 'Not enough coins' });
    me.coins -= s.entryCoins; s.unlockedBy.push(me.id);
    creditHost(s.hostId, s.entryCoins, me, 'Premium entry');
    save(); send(res, 200, { ok: true, coins: me.coins });
  },
  'POST /api/comment': async (req, res, me) => {
    const b = await readBody(req);
    const c = { id: id(), streamId: b.streamId, userId: me.id, username: me.username, text: String(b.text || '').slice(0, 300), createdAt: now() };
    db.comments.push(c); save(); send(res, 200, { comment: c });
  },
  'POST /api/like': async (req, res, me) => {
    const b = await readBody(req);
    const s = db.streams.find(x => x.id === b.streamId);
    if (s) { s.likes++; save(); }
    send(res, 200, { likes: s ? s.likes : 0 });
  },
  'POST /api/gift': async (req, res, me) => {
    const b = await readBody(req);
    const gift = GIFTS.find(g => g.id === b.giftId);
    const s = db.streams.find(x => x.id === b.streamId && x.live);
    if (!gift || !s) return send(res, 400, { error: 'Invalid gift or stream' });
    if (me.coins < gift.coins) return send(res, 400, { error: 'Not enough coins — recharge (test mode)' });
    me.coins -= gift.coins;
    creditHost(s.hostId, gift.coins, me, gift.name + ' gift');
    if (s.mode === 'premium' && gift.coins >= s.entryCoins && !s.unlockedBy.includes(me.id)) s.unlockedBy.push(me.id);
    db.comments.push({ id: id(), streamId: s.id, userId: me.id, username: me.username,
      text: `${gift.emoji} sent ${gift.name} (${gift.coins} coins)`, createdAt: now() });
    save(); send(res, 200, { coins: me.coins });
  },
  // private messages: 3-message rule
  'POST /api/message': async (req, res, me) => {
    const b = await readBody(req);
    const to = db.users.find(u => u.id === b.toId);
    if (!to || to.id === me.id) return send(res, 400, { error: 'Invalid user' });
    if (db.blocks.some(x => x.from === to.id && x.to === me.id)) return send(res, 403, { error: 'Blocked' });
    const thread = db.messages.filter(m => (m.from === me.id && m.to === to.id) || (m.from === to.id && m.to === me.id));
    const theyReplied = thread.some(m => m.from === to.id);
    const mine = thread.filter(m => m.from === me.id).length;
    if (!me.isAdmin && !theyReplied && mine >= 3)
      return send(res, 403, { error: '3 messages sent. Chat will open only if the host replies.' });
    const m = { id: id(), from: me.id, to: to.id, text: String(b.text || '').slice(0, 1000), createdAt: now(), read: false };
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
    send(res, 200, { messages: thread, chatOpen: theyReplied || me.isAdmin, remaining: theyReplied ? null : Math.max(0, 3 - mine),
      giftProgress: db.giftTotals[giftKey(me.id, otherId)] || 0, videoCallTarget: host ? host.videoCallTarget : 500 });
  },
  'GET /api/conversations': (req, res, me) => {
    const ids = new Set();
    db.messages.forEach(m => { if (m.from === me.id) ids.add(m.to); if (m.to === me.id) ids.add(m.from); });
    send(res, 200, { conversations: [...ids].map(i => publicUser(db.users.find(u => u.id === i))).filter(Boolean) });
  },
  // video call: only after gifts reach host target. Signalling via polling.
  'POST /api/call/start': async (req, res, me) => {
    const b = await readBody(req);
    const host = db.users.find(u => u.id === b.toId);
    if (!host) return send(res, 400, { error: 'Invalid user' });
    const sent = db.giftTotals[giftKey(me.id, host.id)] || 0;
    if (!me.isAdmin && sent < host.videoCallTarget)
      return send(res, 403, { error: `Video call locked — send gifts worth ${host.videoCallTarget} coins first (you sent ${sent})` });
    const call = { id: id(), from: me.id, to: host.id, status: 'ringing', offer: b.offer || null, answer: null, ice: [], createdAt: now() };
    db.calls.push(call); save(); send(res, 200, { callId: call.id });
  },
  'GET /api/call/incoming': (req, res, me) => {
    const c = db.calls.find(x => x.to === me.id && x.status === 'ringing');
    send(res, 200, { call: c ? { id: c.id, from: publicUser(db.users.find(u => u.id === c.from)), offer: c.offer } : null });
  },
  'POST /api/call/answer': async (req, res, me) => {
    const b = await readBody(req);
    const c = db.calls.find(x => x.id === b.callId && x.to === me.id);
    if (!c) return send(res, 404, { error: 'Call not found' });
    c.status = b.decline ? 'declined' : 'active'; c.answer = b.answer || null; save();
    send(res, 200, { ok: true });
  },
  'POST /api/call/ice': async (req, res, me) => {
    const b = await readBody(req);
    const c = db.calls.find(x => x.id === b.callId && (x.from === me.id || x.to === me.id));
    if (!c) return send(res, 404, { error: 'Call not found' });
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
    db.reports.push({ id: id(), from: me.id, about: b.userId, reason: String(b.reason || '').slice(0, 500), status: 'open', createdAt: now() });
    save(); send(res, 200, { ok: true });
  },
  'POST /api/block': async (req, res, me) => {
    const b = await readBody(req);
    if (!db.blocks.some(x => x.from === me.id && x.to === b.userId)) db.blocks.push({ from: me.id, to: b.userId });
    save(); send(res, 200, { ok: true });
  },
  'GET /api/wallet': (req, res, me) => {
    send(res, 200, { coins: me.coins, diamonds: me.diamonds, balanceSar: me.balanceSar,
      transactions: db.transactions.filter(t => t.userId === me.id).slice(-50).reverse(),
      withdrawals: db.withdrawals.filter(w => w.userId === me.id) });
  },
  // admin (Shakir only)
  'GET /api/admin': (req, res, me) => {
    if (!me.isAdmin) return send(res, 403, { error: 'Admin only' });
    send(res, 200, { users: db.users.map(publicUser), streams: db.streams.slice(-50).reverse(),
      transactions: db.transactions.slice(-100).reverse(), withdrawals: db.withdrawals.slice().reverse(),
      reports: db.reports, ownerRevenueSar: +db.ownerRevenueSar.toFixed(2), settings: SETTINGS, gifts: GIFTS });
  },
  'POST /api/admin/withdraw': async (req, res, me) => {
    if (!me.isAdmin) return send(res, 403, { error: 'Admin only' });
    const b = await readBody(req);
    const w = db.withdrawals.find(x => x.id === b.id && x.status === 'pending');
    if (!w) return send(res, 404, { error: 'Withdrawal not found' });
    w.status = b.approve ? 'approved' : 'rejected';
    if (!b.approve) { const u = db.users.find(x => x.id === w.userId); if (u) u.balanceSar = +(u.balanceSar + w.amountSar).toFixed(2); }
    save(); send(res, 200, { ok: true, note: 'Test mode: approval records the decision; real payout needs a payment account.' });
  },
  'POST /api/admin/ban': async (req, res, me) => {
    if (!me.isAdmin) return send(res, 403, { error: 'Admin only' });
    const b = await readBody(req);
    const u = db.users.find(x => x.id === b.userId && !x.isAdmin);
    if (u) { u.banned = !!b.ban; u.sessions = []; save(); }
    send(res, 200, { ok: true });
  },
  'POST /api/admin/coins': async (req, res, me) => {
    if (!me.isAdmin) return send(res, 403, { error: 'Admin only' });
    const b = await readBody(req);
    const u = db.users.find(x => x.id === b.userId);
    if (u) { u.coins = Math.max(0, u.coins + (+b.coins || 0)); tx(u.id, 'admin_adjust', +b.coins || 0, 0, 'Admin coin adjustment'); save(); }
    send(res, 200, { ok: true });
  },
};

function creditHost(hostId, coins, fromUser, detail) {
  const host = db.users.find(u => u.id === hostId);
  if (!host) return;
  const hostDiamonds = Math.floor(coins * SETTINGS.hostPct / 100);
  host.diamonds += hostDiamonds;
  db.ownerRevenueSar += coins * SETTINGS.coinSar * SETTINGS.ownerPct / 100;
  db.giftTotals[giftKey(fromUser.id, hostId)] = (db.giftTotals[giftKey(fromUser.id, hostId)] || 0) + coins;
  tx(hostId, 'gift_earning', 0, hostDiamonds, `${detail} from @${fromUser.username}: ${coins} coins, host 60% = ${hostDiamonds} diamonds`);
  tx(fromUser.id, 'gift_sent', -coins, 0, `${detail} to @${host.username}: ${coins} coins`);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/health') return send(res, 200, { ok: true, app: 'Glow Live', testMode: true });
    if (url.pathname.startsWith('/api/')) {
      const key = req.method + ' ' + url.pathname;
      const handler = routes[key];
      if (!handler) return send(res, 404, { error: 'Not found' });
      const open = ['POST /api/signup', 'POST /api/login'].includes(key);
      const me = authUser(req);
      if (!open && !me) return send(res, 401, { error: 'Login required' });
      if (me && me.banned && !me.isAdmin) return send(res, 403, { error: 'Account banned' });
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
    send(res, 500, { error: 'Server error' });
  }
});

loadState().then(state => {
  db = state; seedAdmin();
  server.listen(PORT, () => console.log(`Glow Live running on port ${PORT} (test mode, storage: ${pgPool ? 'Postgres' : DATA_FILE})`));
}).catch(e => { console.error('Failed to load state', e); process.exit(1); });
