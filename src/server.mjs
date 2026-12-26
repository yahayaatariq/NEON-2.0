// Nido backend — zero-dependency Node (http + node:sqlite + hand-rolled RFC6455 WebSocket).
import { createServer } from 'node:http';
import { createHash, createHmac, createPublicKey, randomBytes, randomUUID, scryptSync, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, tx } from './db.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(ROOT, 'public');
export const ROLES = ['OWNER', 'HEAD_ADMIN', 'ADMIN', 'MODERATOR', 'SUPPORT', 'USER'];
const RANK = Object.fromEntries(ROLES.map((r, i) => [r, ROLES.length - i]));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (m) => { throw new HttpError(400, m); };
const nowIso = () => new Date().toISOString();
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const b64u = (b) => Buffer.from(b).toString('base64url');

function hashPassword(pw) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: scryptSync(pw, salt, 64).toString('hex') };
}
function verifyPassword(pw, salt, hash) {
  const got = scryptSync(pw, salt, 64);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}
const validUsername = (u) => /^[A-Za-z0-9_.-]{3,24}$/.test(u || '');
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e || '') && e.length <= 254;
const cleanText = (s, max) => typeof s === 'string' && s.trim().length > 0 && s.length <= max ? s.trim() : null;

export function parseOwnerEmails(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(',');
  return [...new Set(list.map(e => String(e).trim().toLowerCase()).filter(Boolean))];
}
export function isOwnerEmail(email, ownerEmails) {
  return parseOwnerEmails(ownerEmails).includes(String(email || '').trim().toLowerCase());
}
// Verify a Google ID token (RS256) against Google's JWKS. Exported for unit tests;
// jwks is the parsed https://www.googleapis.com/oauth2/v3/certs document.
export function verifyGoogleIdToken(idToken, { clientId, nonce, jwks } = {}) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new HttpError(401, 'invalid Google ID token');
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  } catch { throw new HttpError(401, 'invalid Google ID token'); }
  if (header.alg !== 'RS256' || !header.kid) throw new HttpError(401, 'invalid Google ID token');
  const jwk = (jwks?.keys || []).find(k => k.kid === header.kid);
  if (!jwk) throw new HttpError(401, 'unknown Google signing key');
  let ok = false;
  try {
    ok = cryptoVerify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  } catch { ok = false; }
  if (!ok) throw new HttpError(401, 'Google ID token signature check failed');
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss))
    throw new HttpError(401, 'invalid Google token issuer');
  if (claims.aud !== clientId) throw new HttpError(401, 'Google token was not issued for this app');
  if (!claims.exp || claims.exp < Date.now() / 1000) throw new HttpError(401, 'Google token expired');
  if (nonce && claims.nonce !== nonce) throw new HttpError(401, 'Google token nonce mismatch');
  if (claims.email_verified !== true && claims.email_verified !== 'true')
    throw new HttpError(403, 'Google email is not verified');
  if (!validEmail(claims.email) || !claims.sub) throw new HttpError(401, 'Google token missing email/subject');
  return claims;
}

export function createApp(opts = {}) {
  const db = openDb(opts.dbPath || process.env.NEONSQUAD_DB || join(ROOT, 'data', 'neonsquad.db'));
  const secret = db.prepare("SELECT value FROM settings WHERE key='jwt_secret'").get().value;
  const bootstrapOwner = opts.bootstrapOwner ?? (process.env.NEONSQUAD_BOOTSTRAP_OWNER === '1');
  const secureCookies = opts.secureCookies ??
    (process.env.NEONSQUAD_SECURE_COOKIES === '1' || process.env.NODE_ENV === 'production');
  const google = {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: process.env.GOOGLE_REDIRECT_URI || '',
    ...(opts.google || {}),
  };
  const googleConfigured = () => !!(google.clientId && google.clientSecret && google.redirectUri);
  const googleFetch = opts.googleFetch || fetch;
  const ownerEmails = parseOwnerEmails(opts.ownerEmails ?? process.env.NEONSQUAD_OWNER_EMAILS);
  let googleJwksCache = { at: 0, jwks: null };
  const sockets = new Map(); // userId -> Set<socket>
  const authHits = new Map(); // ip+name -> [timestamps]

  const setting = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
  const publicUser = (u) => u && ({ id: u.id, username: u.username, role: u.role, isStaff: RANK[u.role] >= RANK.SUPPORT,
    bio: u.bio, avatarHue: u.avatar_hue,
    banned: !!u.banned, createdAt: u.created_at,
    online: !!u.last_seen_at && (Date.now() - Date.parse(u.last_seen_at.replace(' ', 'T') + 'Z')) < 90_000 });
  // Only for the signed-in user themself: lets them see which email this
  // account uses on the admin gate. Never use for other people's profiles.
  const selfUser = (u) => u && ({ ...publicUser(u), email: u.email,
    hasPassword: u.password_set !== 0, googleLinked: !!u.google_sub });
  const audit = (actorId, action, target, details) =>
    db.prepare('INSERT INTO audit_logs(actor_id,action,target,details) VALUES(?,?,?,?)')
      .run(actorId ?? null, action, target ? String(target) : null, details ? JSON.stringify(details) : null);
  function notify(userId, type, title, body = '', data = null) {
    const r = db.prepare('INSERT INTO notifications(user_id,type,title,body,data) VALUES(?,?,?,?,?)')
      .run(userId, type, title, body, data ? JSON.stringify(data) : null);
    push(userId, { event: 'notification', id: Number(r.lastInsertRowid), type, title });
    return Number(r.lastInsertRowid);
  }
  function push(userId, obj) {
    for (const s of sockets.get(userId) || []) { try { s.write(wsFrame(JSON.stringify(obj))); } catch {} }
  }

  // ---- Nido Coins: immutable ledger, atomic, idempotent ----
  function applyCoinsTx(userId, amount, kind, ref, idempotencyKey = null, meta = null) {
    if (!Number.isInteger(amount) || amount === 0) bad('amount must be a non-zero integer');
    if (idempotencyKey) {
      const prev = db.prepare('SELECT * FROM coin_ledger WHERE idempotency_key=?').get(idempotencyKey);
      if (prev) {
        if (prev.user_id !== userId) bad('idempotency key already used');
        return { duplicate: true, balance: prev.balance_after, ledgerId: prev.id };
      }
    }
    const prevRef = db.prepare('SELECT * FROM coin_ledger WHERE ref=?').get(ref);
    if (prevRef) return { duplicate: true, balance: prevRef.balance_after, ledgerId: prevRef.id };
    db.prepare('INSERT OR IGNORE INTO wallets(user_id) VALUES(?)').run(userId);
    const w = db.prepare('SELECT * FROM wallets WHERE user_id=?').get(userId);
    const balance = w.balance + amount;
    if (balance < 0) throw new HttpError(402, 'insufficient Nido Coins');
    db.prepare(`UPDATE wallets SET balance=?, lifetime_earned=lifetime_earned+?, total_spent=total_spent+? WHERE user_id=?`)
      .run(balance, amount > 0 ? amount : 0, amount < 0 ? -amount : 0, userId);
    const r = db.prepare('INSERT INTO coin_ledger(user_id,amount,balance_after,kind,ref,idempotency_key,meta) VALUES(?,?,?,?,?,?,?)')
      .run(userId, amount, balance, kind, ref, idempotencyKey, meta ? JSON.stringify(meta) : null);
    return { duplicate: false, balance, ledgerId: Number(r.lastInsertRowid) };
  }
  const applyCoins = (...a) => tx(db, () => applyCoinsTx(...a));
  const walletOf = (userId) => db.prepare('SELECT * FROM wallets WHERE user_id=?').get(userId)
    || { user_id: userId, balance: 0, lifetime_earned: 0, total_spent: 0 };

  // ---- Auth tokens ----
  function accessToken(user, sessionId) {
    const payload = b64u(JSON.stringify({ sub: user.id, role: user.role, sid: sessionId, exp: Math.floor(Date.now() / 1000) + 900 }));
    const sig = createHmac('sha256', secret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }
  function verifyAccess(token) {
    if (!token || !token.includes('.')) return null;
    const [payload, sig] = token.split('.');
    const want = createHmac('sha256', secret).update(payload).digest('base64url');
    if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
    let p; try { p = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return null; }
    if (p.exp < Date.now() / 1000) return null;
    const session = db.prepare('SELECT * FROM sessions WHERE id=? AND revoked=0').get(p.sid);
    if (!session || session.user_id !== p.sub) return null;
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(p.sub);
    if (!user || user.banned) return null;
    return { user, session };
  }
  function issueSession(res, user, req) {
    const sessionId = randomUUID();
    const refresh = randomBytes(32).toString('base64url');
    const expires = new Date(Date.now() + 30 * 864e5).toISOString();
    db.prepare('INSERT INTO sessions(id,user_id,refresh_hash,user_agent,ip,expires_at,last_used_at) VALUES(?,?,?,?,?,?,datetime(\'now\'))')
      .run(sessionId, user.id, sha(refresh), String(req.headers['user-agent'] || '').slice(0, 200), req.socket.remoteAddress || '', expires);
    setRefreshCookie(res, sessionId, refresh);
    return accessToken(user, sessionId);
  }
  function setRefreshCookie(res, sessionId, refresh) {
    res.setHeader('Set-Cookie', `ns_refresh=${sessionId}.${refresh}; HttpOnly; Path=/api/auth; SameSite=Lax; Max-Age=${30 * 86400}${secureCookies ? '; Secure' : ''}`);
  }
  function clearRefreshCookie(res) {
    res.setHeader('Set-Cookie', `ns_refresh=; HttpOnly; Path=/api/auth; SameSite=Lax; Max-Age=0${secureCookies ? '; Secure' : ''}`);
  }
  function rateLimit(req, name) {
    const key = `${req.socket.remoteAddress}:${String(name || '').toLowerCase()}`;
    const cutoff = Date.now() - 60_000;
    const hits = (authHits.get(key) || []).filter((t) => t > cutoff);
    if (hits.length >= 20) throw new HttpError(429, 'too many attempts, wait a minute');
    hits.push(Date.now()); authHits.set(key, hits);
  }
  function requireAuth(req) {
    const auth = verifyAccess((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (!auth) throw new HttpError(401, 'login required');
    db.prepare("UPDATE users SET last_seen_at=datetime('now') WHERE id=?").run(auth.user.id);
    return auth;
  }
  function requireRole(req, minRole) {
    const auth = requireAuth(req);
    if (RANK[auth.user.role] < RANK[minRole]) throw new HttpError(403, 'insufficient permissions');
    return auth;
  }

  // ---- HTTP plumbing ----
  function send(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  }
  async function readBody(req) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 1_000_000) bad('body too large'); chunks.push(c); }
    if (!chunks.length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { bad('invalid JSON'); }
  }
  const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map(s => s.trim().split(/=(.*)/s).slice(0, 2)).filter(([k]) => k));
  const idem = (body, fallback) => cleanText(body.idempotencyKey || '', 120) || fallback;

  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, parts: pattern.split('/').filter(Boolean), handler });

  route('GET', '/api/health', (req, res) => send(res, 200, { ok: true, app: setting('app_name'), time: nowIso() }));
  route('GET', '/api/config', (req, res) => send(res, 200, { appName: setting('app_name'), maintenance: setting('maintenance') === '1' }));

  // ---- Google / Gmail sign-in (OAuth 2.0 + OpenID Connect, PKCE + state + nonce) ----
  // Configured only by env vars; no credentials in code. Admin rights NEVER come from
  // a shared code: they come from the account's server-side role, the owner-email
  // allowlist below (verified Google email only), or promotion in the Admin Panel.
  const oauthCookie = (value, maxAge) =>
    `ns_oauth=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`;
  function redirect(res, location) { res.writeHead(302, { Location: location }); res.end(); }
  route('GET', '/api/auth/google/status', (req, res) =>
    send(res, 200, { configured: googleConfigured() }));
  route('GET', '/api/auth/google/start', (req, res) => {
    if (!googleConfigured())
      throw new HttpError(503, 'Google sign-in is not configured yet (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI)');
    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const payload = b64u(JSON.stringify({ state, nonce, verifier, exp: Date.now() + 600_000 }));
    const sig = createHmac('sha256', secret).update(payload).digest('base64url');
    res.setHeader('Set-Cookie', oauthCookie(`${payload}.${sig}`, 600));
    const q = new URLSearchParams({ client_id: google.clientId, redirect_uri: google.redirectUri,
      response_type: 'code', scope: 'openid email profile', state, nonce,
      code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
    redirect(res, `https://accounts.google.com/o/oauth2/v2/auth?${q}`);
  });
  route('GET', '/api/auth/google/callback', async (req, res, p, body, url) => {
    const fail = (reason) => { console.warn('google sign-in failed:', reason);
      res.setHeader('Set-Cookie', oauthCookie('', 0));
      redirect(res, `/?google=error&reason=${encodeURIComponent(reason)}`); };
    if (!googleConfigured()) return fail('not_configured');
    if (url.searchParams.get('error')) return fail('cancelled');
    const code = url.searchParams.get('code'), state = url.searchParams.get('state');
    const raw = cookies(req).ns_oauth || '';
    const dot = raw.lastIndexOf('.');
    if (!code || !state || dot < 1) return fail('missing_code_or_state');
    const payload = raw.slice(0, dot), sig = raw.slice(dot + 1);
    const want = createHmac('sha256', secret).update(payload).digest('base64url');
    if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want)))
      return fail('bad_state_cookie');
    let saved; try { saved = JSON.parse(Buffer.from(payload, 'base64url').toString()); }
    catch { return fail('bad_state_cookie'); }
    if (saved.exp < Date.now() || saved.state !== state) return fail('state_mismatch');
    try {
      const tokenRes = await googleFetch('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: google.clientId, client_secret: google.clientSecret,
          code, grant_type: 'authorization_code', redirect_uri: google.redirectUri,
          code_verifier: saved.verifier }).toString() });
      const tokens = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokens.id_token) return fail('token_exchange_failed');
      if (!googleJwksCache.jwks || Date.now() - googleJwksCache.at > 3600_000) {
        const jwksRes = await googleFetch('https://www.googleapis.com/oauth2/v3/certs');
        if (!jwksRes.ok) return fail('jwks_unavailable');
        googleJwksCache = { at: Date.now(), jwks: await jwksRes.json() };
      }
      const claims = verifyGoogleIdToken(tokens.id_token,
        { clientId: google.clientId, nonce: saved.nonce, jwks: googleJwksCache.jwks });
      const email = claims.email.toLowerCase();
      const ownerByEmail = isOwnerEmail(email, ownerEmails);
      let user = db.prepare('SELECT * FROM users WHERE google_sub=?').get(claims.sub)
        || db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').get(email);
      if (user?.banned) return fail('account_banned');
      if (!user) {
        user = tx(db, () => {
          const baseName = (email.split('@')[0].replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 20) || 'player')
            .padEnd(3, 'x');
          let username = baseName, n = 1;
          while (db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE').get(username))
            username = `${baseName.slice(0, 20)}${++n}`;
          // Random unknown password: Google accounts sign in with Google, not a password.
          const { salt, hash } = hashPassword(randomBytes(32).toString('hex'));
          const isFirst = db.prepare('SELECT COUNT(*) c FROM users').get().c === 0;
          const role = ownerByEmail || (isFirst && bootstrapOwner) ? 'OWNER' : 'USER';
          const r = db.prepare(`INSERT INTO users(username,email,password_hash,password_salt,google_sub,password_set,role,avatar_hue,last_seen_at)
            VALUES(?,?,?,?,?,0,?,?,datetime('now'))`)
            .run(username, email, hash, salt, claims.sub, role, Math.floor(Math.random() * 360));
          const id = Number(r.lastInsertRowid);
          db.prepare('INSERT INTO wallets(user_id) VALUES(?)').run(id);
          const bonus = Number(setting('welcome_bonus') || 0);
          if (bonus > 0) applyCoinsTx(id, bonus, 'welcome_bonus', `welcome:${id}`);
          return db.prepare('SELECT * FROM users WHERE id=?').get(id);
        });
        notify(user.id, 'welcome', `Welcome to ${setting('app_name')}!`, 'Your welcome Nido Coins are in your wallet.');
      } else {
        tx(db, () => {
          if (!user.google_sub)
            db.prepare('UPDATE users SET google_sub=? WHERE id=?').run(claims.sub, user.id);
          if (ownerByEmail && user.role !== 'OWNER') {
            db.prepare("UPDATE users SET role='OWNER' WHERE id=?").run(user.id);
            audit(user.id, 'auth.owner_email_promotion', user.id);
          }
          db.prepare("UPDATE users SET last_seen_at=datetime('now') WHERE id=?").run(user.id);
        });
        user = db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
      }
      audit(user.id, 'auth.google_login', user.id, { role: user.role });
      issueSession(res, user, req); // sets HttpOnly refresh cookie
      res.appendHeader('Set-Cookie', oauthCookie('', 0));
      redirect(res, '/?google=success');
    } catch (e) {
      if (!e.status) console.error(e);
      return fail(e.status ? 'verification_failed' : 'google_login_failed');
    }
  });

  // ---- Post-login "Are you admin?" gate (server decides from the real role) ----
  route('POST', '/api/auth/admin-gate', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    if (body.choice === 'no')
      return send(res, 200, { access: 'user', role: user.role, redirect: 'home' });
    if (body.choice !== 'yes') bad('choice must be "yes" or "no"');
    if (RANK[user.role] >= RANK.SUPPORT)
      return send(res, 200, { access: 'admin', role: user.role, redirect: 'admin' });
    audit(user.id, 'auth.admin_gate_denied', user.id, { role: user.role });
    return send(res, 403, { access: 'denied', role: user.role, canRequestAccess: true,
      error: 'This account does not have admin access. Admin rights are given by the owner from the Admin Panel — there is no admin code to type.' });
  });
  route('POST', '/api/auth/admin-access-request', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    if (RANK[user.role] >= RANK.SUPPORT)
      return send(res, 200, { ok: true, alreadyStaff: true, role: user.role });
    const message = String(body.message || '').slice(0, 500);
    let id;
    try {
      id = Number(db.prepare('INSERT INTO admin_access_requests(user_id,message) VALUES(?,?)')
        .run(user.id, message).lastInsertRowid);
    } catch (e) {
      if (/UNIQUE/.test(e.message)) {
        const prev = db.prepare("SELECT id FROM admin_access_requests WHERE user_id=? AND status='pending'").get(user.id);
        return send(res, 200, { ok: true, duplicate: true, id: prev?.id });
      }
      throw e;
    }
    for (const staff of db.prepare("SELECT id FROM users WHERE role IN ('OWNER','HEAD_ADMIN') AND banned=0").all())
      notify(staff.id, 'admin_access_request', `${user.username} requested admin access`, message);
    audit(user.id, 'auth.admin_access_request', id);
    send(res, 201, { ok: true, id, status: 'pending' });
  });

  route('POST', '/api/auth/register', async (req, res, p, body) => {
    rateLimit(req, body.username);
    if (!validUsername(body.username)) bad('username must be 3-24 chars: letters, numbers, _ . -');
    if (!validEmail(body.email)) bad('valid email required');
    if (typeof body.password !== 'string' || body.password.length < 8) bad('password must be at least 8 characters');
    const { salt, hash } = hashPassword(body.password);
    let user;
    try {
      user = tx(db, () => {
        const isFirst = db.prepare('SELECT COUNT(*) c FROM users').get().c === 0;
        const role = (isFirst && bootstrapOwner) ? 'OWNER' : 'USER';
        const r = db.prepare('INSERT INTO users(username,email,password_hash,password_salt,role,avatar_hue,last_seen_at) VALUES(?,?,?,?,?,?,datetime(\'now\'))')
          .run(body.username, body.email, hash, salt, role, Math.floor(Math.random() * 360));
        const id = Number(r.lastInsertRowid);
        db.prepare('INSERT INTO wallets(user_id) VALUES(?)').run(id);
        const bonus = Number(setting('welcome_bonus') || 0);
        if (bonus > 0) applyCoinsTx(id, bonus, 'welcome_bonus', `welcome:${id}`);
        return db.prepare('SELECT * FROM users WHERE id=?').get(id);
      });
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'username or email already taken');
      throw e;
    }
    notify(user.id, 'welcome', `Welcome to ${setting('app_name')}!`, 'Your welcome Nido Coins are in your wallet.');
    audit(user.id, 'auth.register', user.id, { role: user.role });
    const token = issueSession(res, user, req);
    send(res, 201, { accessToken: token, user: selfUser(user), wallet: walletOf(user.id) });
  });

  route('POST', '/api/auth/login', async (req, res, p, body) => {
    rateLimit(req, body.username);
    const user = db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE OR email=? COLLATE NOCASE')
      .get(String(body.username || ''), String(body.username || ''));
    if (!user || typeof body.password !== 'string' || !verifyPassword(body.password, user.password_salt, user.password_hash))
      throw new HttpError(401, 'invalid username or password');
    if (user.banned) throw new HttpError(403, `account banned${user.ban_reason ? ': ' + user.ban_reason : ''}`);
    db.prepare("UPDATE users SET last_seen_at=datetime('now') WHERE id=?").run(user.id);
    const token = issueSession(res, user, req);
    audit(user.id, 'auth.login', user.id);
    send(res, 200, { accessToken: token, user: selfUser(user), wallet: walletOf(user.id) });
  });

  route('POST', '/api/auth/refresh', async (req, res) => {
    const raw = cookies(req).ns_refresh || '';
    const dot = raw.indexOf('.');
    if (dot < 1) throw new HttpError(401, 'no session');
    const sessionId = raw.slice(0, dot), refresh = raw.slice(dot + 1);
    const session = db.prepare('SELECT * FROM sessions WHERE id=?').get(sessionId);
    if (!session || session.revoked || Date.parse(session.expires_at) < Date.now()) throw new HttpError(401, 'session expired');
    const presented = sha(refresh);
    const inGrace = session.prev_refresh_hash && presented === session.prev_refresh_hash
      && session.prev_refresh_until && session.prev_refresh_until > Date.now();
    if (presented !== session.refresh_hash && !inGrace) {
      // Reused/rotated token presented outside the grace window: treat as
      // compromise, revoke the session.
      db.prepare('UPDATE sessions SET revoked=1 WHERE id=?').run(sessionId);
      clearRefreshCookie(res);
      throw new HttpError(401, 'session revoked');
    }
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(session.user_id);
    if (!user || user.banned) { db.prepare('UPDATE sessions SET revoked=1 WHERE id=?').run(sessionId); throw new HttpError(403, 'account unavailable'); }
    if (!inGrace) {
      const next = randomBytes(32).toString('base64url'); // rotate on every refresh
      // Keep the just-rotated token valid for 30s: a second refresh already in
      // flight (double tap, reload while Render wakes) must not revoke the
      // session. That request gets an access token; the browser's cookie jar
      // already holds the new cookie from the first response.
      db.prepare("UPDATE sessions SET refresh_hash=?, prev_refresh_hash=?, prev_refresh_until=?, last_used_at=datetime('now') WHERE id=?")
        .run(sha(next), session.refresh_hash, Date.now() + 30_000, sessionId);
      setRefreshCookie(res, sessionId, next);
    }
    send(res, 200, { accessToken: accessToken(user, sessionId), user: selfUser(user), wallet: walletOf(user.id) });
  });

  route('POST', '/api/auth/logout', async (req, res) => {
    const { session } = requireAuth(req);
    db.prepare('UPDATE sessions SET revoked=1 WHERE id=?').run(session.id);
    clearRefreshCookie(res);
    send(res, 200, { ok: true });
  });
  route('POST', '/api/auth/logout-all', async (req, res) => {
    const { user } = requireAuth(req);
    db.prepare('UPDATE sessions SET revoked=1 WHERE user_id=?').run(user.id);
    clearRefreshCookie(res);
    audit(user.id, 'auth.logout_all', user.id);
    send(res, 200, { ok: true });
  });
  route('GET', '/api/auth/sessions', async (req, res) => {
    const { user, session } = requireAuth(req);
    const rows = db.prepare('SELECT id,user_agent,ip,created_at,last_used_at,expires_at FROM sessions WHERE user_id=? AND revoked=0 ORDER BY created_at DESC').all(user.id);
    send(res, 200, { sessions: rows.map(r => ({ ...r, current: r.id === session.id })) });
  });
  route('DELETE', '/api/auth/sessions/:id', async (req, res, p) => {
    const { user } = requireAuth(req);
    db.prepare('UPDATE sessions SET revoked=1 WHERE id=? AND user_id=?').run(p.id, user.id);
    send(res, 200, { ok: true });
  });
  route('GET', '/api/me', async (req, res) => {
    const { user } = requireAuth(req);
    const unread = db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read_at IS NULL').get(user.id).c;
    send(res, 200, { user: selfUser(user), wallet: walletOf(user.id), unreadNotifications: unread });
  });
  route('PATCH', '/api/me', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const bio = typeof body.bio === 'string' ? body.bio.slice(0, 300) : user.bio;
    const hue = Number.isInteger(body.avatarHue) ? ((body.avatarHue % 360) + 360) % 360 : user.avatar_hue;
    db.prepare('UPDATE users SET bio=?, avatar_hue=? WHERE id=?').run(bio, hue, user.id);
    send(res, 200, { user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(user.id)) });
  });
  route('POST', '/api/me/change-password', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    if (!verifyPassword(String(body.currentPassword || ''), user.password_salt, user.password_hash))
      throw new HttpError(401, 'current password is wrong');
    if (typeof body.newPassword !== 'string' || body.newPassword.length < 8) bad('new password must be at least 8 characters');
    const { salt, hash } = hashPassword(body.newPassword);
    tx(db, () => {
      db.prepare('UPDATE users SET password_hash=?,password_salt=?,password_set=1 WHERE id=?').run(hash, salt, user.id);
      db.prepare('UPDATE sessions SET revoked=1 WHERE user_id=?').run(user.id);
    });
    clearRefreshCookie(res);
    audit(user.id, 'auth.change_password', user.id);
    send(res, 200, { ok: true, note: 'all sessions revoked, log in again' });
  });
  route('POST', '/api/me/heartbeat', async (req, res) => { requireAuth(req); send(res, 200, { ok: true }); });

  // Delete own account permanently. Password accounts confirm with their
  // password; Google-only accounts (random unknown password) type DELETE.
  // The sole OWNER cannot delete: the app would be left with no owner.
  route('DELETE', '/api/me', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    rateLimit(req, 'delete-account:' + user.id);
    if (user.password_set !== 0) {
      if (!verifyPassword(String(body.password || ''), user.password_salt, user.password_hash))
        throw new HttpError(401, 'password is wrong — account not deleted');
    } else if (String(body.confirmText || '').trim() !== 'DELETE') {
      bad('type DELETE to confirm account deletion');
    }
    if (user.role === 'OWNER') {
      const owners = db.prepare("SELECT COUNT(*) c FROM users WHERE role='OWNER' AND banned=0").get().c;
      if (owners <= 1)
        throw new HttpError(409, 'You are the only OWNER. Make another account OWNER first, then delete, otherwise the app will have no owner.');
    }
    tx(db, () => {
      // Rows without ON DELETE CASCADE are cleaned/anonymized first so other
      // users' data stays intact; cascades remove sessions, wallet, ledger,
      // inventory, quests, friends, chats, notifications and scores.
      db.prepare('DELETE FROM purchases WHERE user_id=?').run(user.id);
      db.prepare('DELETE FROM reports WHERE reporter_id=? OR reported_user_id=?').run(user.id, user.id);
      db.prepare('UPDATE reports SET resolved_by=NULL WHERE resolved_by=?').run(user.id);
      db.prepare('DELETE FROM announcements WHERE author_id=?').run(user.id);
      db.prepare('UPDATE admin_access_requests SET reviewed_by=NULL WHERE reviewed_by=?').run(user.id);
      db.prepare('UPDATE audit_logs SET actor_id=NULL WHERE actor_id=?').run(user.id);
      db.prepare('DELETE FROM users WHERE id=?').run(user.id);
      audit(null, 'auth.account_deleted', user.id, { role: user.role });
    });
    for (const sock of sockets.get(user.id) || []) { try { sock.destroy(); } catch {} }
    sockets.delete(user.id);
    clearRefreshCookie(res);
    send(res, 200, { ok: true, deleted: true });
  });

  // ---- Users & friends ----
  route('GET', '/api/users/search', async (req, res, p, body, url) => {
    const { user } = requireAuth(req);
    const q = `%${String(url.searchParams.get('q') || '').slice(0, 40)}%`;
    const rows = db.prepare('SELECT * FROM users WHERE username LIKE ? AND id<>? AND banned=0 ORDER BY username LIMIT 25').all(q, user.id);
    send(res, 200, { users: rows.map(publicUser) });
  });
  route('GET', '/api/users/:id', async (req, res, p) => {
    requireAuth(req);
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(Number(p.id));
    if (!u) throw new HttpError(404, 'user not found');
    const equipped = db.prepare(`SELECT pr.* FROM inventory i JOIN products pr ON pr.id=i.product_id WHERE i.user_id=? AND i.equipped=1`).all(u.id);
    const friendCount = db.prepare("SELECT COUNT(*) c FROM friendships WHERE status='accepted' AND (requester_id=? OR addressee_id=?)").get(u.id, u.id).c;
    send(res, 200, { user: publicUser(u), equipped, friendCount });
  });
  route('GET', '/api/friends', async (req, res) => {
    const { user } = requireAuth(req);
    const rows = db.prepare(`SELECT f.*, ru.username req_name, au.username addr_name FROM friendships f
      JOIN users ru ON ru.id=f.requester_id JOIN users au ON au.id=f.addressee_id
      WHERE f.requester_id=? OR f.addressee_id=? ORDER BY f.id DESC`).all(user.id, user.id);
    const shape = (f) => ({ id: f.id, status: f.status, direction: f.requester_id === user.id ? 'outgoing' : 'incoming',
      user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(f.requester_id === user.id ? f.addressee_id : f.requester_id)) });
    send(res, 200, { friends: rows.filter(f => f.status === 'accepted').map(shape),
      incoming: rows.filter(f => f.status === 'pending' && f.addressee_id === user.id).map(shape),
      outgoing: rows.filter(f => f.status === 'pending' && f.requester_id === user.id).map(shape) });
  });
  route('POST', '/api/friends/request', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const targetId = Number(body.userId);
    if (!Number.isInteger(targetId) || targetId === user.id) bad('invalid user');
    const target = db.prepare('SELECT * FROM users WHERE id=? AND banned=0').get(targetId);
    if (!target) throw new HttpError(404, 'user not found');
    if (db.prepare('SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)').get(user.id, targetId, targetId, user.id))
      throw new HttpError(403, 'blocked');
    const existing = db.prepare('SELECT * FROM friendships WHERE (requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?)')
      .get(user.id, targetId, targetId, user.id);
    if (existing && existing.status !== 'rejected') throw new HttpError(409, 'friendship already exists or pending');
    if (existing) db.prepare("UPDATE friendships SET requester_id=?,addressee_id=?,status='pending' WHERE id=?").run(user.id, targetId, existing.id);
    else db.prepare('INSERT INTO friendships(requester_id,addressee_id) VALUES(?,?)').run(user.id, targetId);
    notify(targetId, 'friend_request', `${user.username} sent you a friend request`);
    send(res, 201, { ok: true });
  });
  for (const action of ['accept', 'reject']) {
    route('POST', `/api/friends/:id/${action}`, async (req, res, p) => {
      const { user } = requireAuth(req);
      const f = db.prepare('SELECT * FROM friendships WHERE id=? AND addressee_id=? AND status=\'pending\'').get(Number(p.id), user.id);
      if (!f) throw new HttpError(404, 'request not found');
      db.prepare('UPDATE friendships SET status=? WHERE id=?').run(action === 'accept' ? 'accepted' : 'rejected', f.id);
      if (action === 'accept') notify(f.requester_id, 'friend_accepted', `${user.username} accepted your friend request`);
      send(res, 200, { ok: true });
    });
  }
  route('DELETE', '/api/friends/:userId', async (req, res, p) => {
    const { user } = requireAuth(req);
    db.prepare('DELETE FROM friendships WHERE (requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?)')
      .run(user.id, Number(p.userId), Number(p.userId), user.id);
    send(res, 200, { ok: true });
  });
  route('POST', '/api/users/:id/block', async (req, res, p) => {
    const { user } = requireAuth(req);
    db.prepare('INSERT OR IGNORE INTO blocks(blocker_id,blocked_id) VALUES(?,?)').run(user.id, Number(p.id));
    send(res, 200, { ok: true });
  });
  route('DELETE', '/api/users/:id/block', async (req, res, p) => {
    const { user } = requireAuth(req);
    db.prepare('DELETE FROM blocks WHERE blocker_id=? AND blocked_id=?').run(user.id, Number(p.id));
    send(res, 200, { ok: true });
  });
  route('POST', '/api/users/:id/report', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const reason = cleanText(body.reason, 500); if (!reason) bad('reason required');
    db.prepare('INSERT INTO reports(reporter_id,reported_user_id,reason) VALUES(?,?,?)').run(user.id, Number(p.id), reason);
    send(res, 201, { ok: true });
  });

  // ---- Wallet / quests / store ----
  route('GET', '/api/wallet', async (req, res) => {
    const { user } = requireAuth(req);
    const txs = db.prepare('SELECT id,amount,balance_after,kind,ref,created_at FROM coin_ledger WHERE user_id=? ORDER BY id DESC LIMIT 100').all(user.id);
    const ledgerSum = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM coin_ledger WHERE user_id=?').get(user.id).s;
    send(res, 200, { wallet: walletOf(user.id), transactions: txs, ledgerVerified: ledgerSum === walletOf(user.id).balance });
  });
  route('POST', '/api/wallet/daily-claim', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const day = new Date().toISOString().slice(0, 10);
    const amount = Number(setting('daily_reward') || 0);
    const result = applyCoins(user.id, amount, 'daily_reward', `daily:${user.id}:${day}`, idem(body, `daily:${user.id}:${day}`));
    if (!result.duplicate) notify(user.id, 'coins', `+${amount} Nido Coins`, 'Daily reward claimed');
    send(res, 200, { ...result, amount: result.duplicate ? 0 : amount });
  });
  route('GET', '/api/quests', async (req, res) => {
    const { user } = requireAuth(req);
    const rows = db.prepare(`SELECT q.*, COALESCE(qp.progress,0) progress, COALESCE(qp.claimed,0) claimed
      FROM quests q LEFT JOIN quest_progress qp ON qp.quest_id=q.id AND qp.user_id=?
      WHERE q.active=1 AND (q.expires_at IS NULL OR q.expires_at>datetime('now')) ORDER BY q.id`).all(user.id);
    send(res, 200, { quests: rows });
  });
  route('POST', '/api/quests/:id/progress', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const quest = db.prepare('SELECT * FROM quests WHERE id=? AND active=1').get(Number(p.id));
    if (!quest) throw new HttpError(404, 'quest not found');
    const amount = Math.min(10, Math.max(1, Number(body.amount) || 1));
    db.prepare(`INSERT INTO quest_progress(user_id,quest_id,progress) VALUES(?,?,?)
      ON CONFLICT(user_id,quest_id) DO UPDATE SET progress=MIN(?,progress+excluded.progress)`)
      .run(user.id, quest.id, Math.min(quest.target, amount), quest.target);
    const row = db.prepare('SELECT * FROM quest_progress WHERE user_id=? AND quest_id=?').get(user.id, quest.id);
    send(res, 200, { progress: row.progress, target: quest.target, claimed: !!row.claimed });
  });
  route('POST', '/api/quests/:id/claim', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const quest = db.prepare('SELECT * FROM quests WHERE id=? AND active=1').get(Number(p.id));
    if (!quest) throw new HttpError(404, 'quest not found');
    const result = tx(db, () => {
      const row = db.prepare('SELECT * FROM quest_progress WHERE user_id=? AND quest_id=?').get(user.id, quest.id);
      if (!row || row.progress < quest.target) throw new HttpError(400, 'quest not complete');
      if (row.claimed) return { duplicate: true, balance: walletOf(user.id).balance, amount: 0 };
      db.prepare("UPDATE quest_progress SET claimed=1, claimed_at=datetime('now') WHERE user_id=? AND quest_id=?").run(user.id, quest.id);
      const r = applyCoinsTx(user.id, quest.reward, 'quest_reward', `quest:${quest.id}:${user.id}`, idem(body, `quest:${quest.id}:${user.id}`));
      return { ...r, amount: r.duplicate ? 0 : quest.reward };
    });
    if (!result.duplicate) notify(user.id, 'quest', `Quest complete: ${quest.title}`, `+${quest.reward} Nido Coins`);
    send(res, 200, result);
  });
  route('GET', '/api/store', async (req, res) => {
    const { user } = requireAuth(req);
    const products = db.prepare('SELECT * FROM products WHERE active=1 ORDER BY price').all();
    const inventory = db.prepare(`SELECT i.*, pr.name, pr.category, pr.css, pr.rarity FROM inventory i
      JOIN products pr ON pr.id=i.product_id WHERE i.user_id=?`).all(user.id);
    const purchases = db.prepare('SELECT * FROM purchases WHERE user_id=? ORDER BY id DESC LIMIT 50').all(user.id);
    send(res, 200, { products, inventory, purchases, wallet: walletOf(user.id) });
  });
  route('POST', '/api/store/purchase', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const product = db.prepare('SELECT * FROM products WHERE id=? AND active=1').get(Number(body.productId));
    if (!product) throw new HttpError(404, 'product not found');
    const key = idem(body, `purchase:${user.id}:${product.id}:${randomUUID()}`);
    const result = tx(db, () => {
      const prev = db.prepare('SELECT * FROM coin_ledger WHERE idempotency_key=?').get(key);
      if (prev) return { duplicate: true, balance: prev.balance_after };
      if (db.prepare('SELECT 1 FROM inventory WHERE user_id=? AND product_id=?').get(user.id, product.id))
        throw new HttpError(409, 'already owned');
      const ref = `purchase:${user.id}:${product.id}`;
      const r = product.price === 0 ? { balance: walletOf(user.id).balance }
        : applyCoinsTx(user.id, -product.price, 'store_purchase', ref, key, { productId: product.id });
      db.prepare('INSERT INTO inventory(user_id,product_id) VALUES(?,?)').run(user.id, product.id);
      db.prepare('INSERT INTO purchases(user_id,product_id,price,ledger_ref) VALUES(?,?,?,?)').run(user.id, product.id, product.price, ref);
      return { duplicate: false, balance: r.balance };
    });
    if (!result.duplicate) notify(user.id, 'purchase', `Purchased ${product.name}`, `-${product.price} Nido Coins`);
    send(res, 200, result);
  });
  for (const action of ['equip', 'unequip']) {
    route('POST', `/api/store/:productId/${action}`, async (req, res, p) => {
      const { user } = requireAuth(req);
      const item = db.prepare(`SELECT i.*, pr.category FROM inventory i JOIN products pr ON pr.id=i.product_id
        WHERE i.user_id=? AND i.product_id=?`).get(user.id, Number(p.productId));
      if (!item) throw new HttpError(404, 'item not in inventory');
      tx(db, () => {
        if (action === 'equip') db.prepare(`UPDATE inventory SET equipped=0 WHERE user_id=? AND product_id IN
          (SELECT id FROM products WHERE category=?)`).run(user.id, item.category);
        db.prepare('UPDATE inventory SET equipped=? WHERE user_id=? AND product_id=?')
          .run(action === 'equip' ? 1 : 0, user.id, item.product_id);
      });
      send(res, 200, { ok: true });
    });
  }

  // ---- Chat ----
  const convFor = (userId, otherId) => {
    const [a, b] = [userId, otherId].sort((x, y) => x - y);
    db.prepare('INSERT OR IGNORE INTO conversations(user_a,user_b) VALUES(?,?)').run(a, b);
    return db.prepare('SELECT * FROM conversations WHERE user_a=? AND user_b=?').get(a, b);
  };
  route('GET', '/api/conversations', async (req, res) => {
    const { user } = requireAuth(req);
    const rows = db.prepare(`SELECT c.*, (SELECT body FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) last_body,
      (SELECT created_at FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) last_at,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id=c.id AND m.sender_id<>? AND m.read_at IS NULL) unread
      FROM conversations c WHERE c.user_a=? OR c.user_b=? ORDER BY COALESCE(last_at,c.created_at) DESC`).all(user.id, user.id, user.id);
    send(res, 200, { conversations: rows.map(c => ({ ...c,
      other: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(c.user_a === user.id ? c.user_b : c.user_a)) })) });
  });
  route('POST', '/api/conversations', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const otherId = Number(body.userId);
    if (!Number.isInteger(otherId) || otherId === user.id) bad('invalid user');
    if (!db.prepare('SELECT 1 FROM users WHERE id=? AND banned=0').get(otherId)) throw new HttpError(404, 'user not found');
    if (db.prepare('SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)').get(user.id, otherId, otherId, user.id))
      throw new HttpError(403, 'blocked');
    send(res, 201, { conversation: convFor(user.id, otherId) });
  });
  function memberConv(userId, convId) {
    const c = db.prepare('SELECT * FROM conversations WHERE id=? AND (user_a=? OR user_b=?)').get(Number(convId), userId, userId);
    if (!c) throw new HttpError(404, 'conversation not found');
    return c;
  }
  route('GET', '/api/conversations/:id/messages', async (req, res, p) => {
    const { user } = requireAuth(req);
    const c = memberConv(user.id, p.id);
    const messages = db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY id ASC LIMIT 200').all(c.id);
    send(res, 200, { conversation: c, messages });
  });
  route('POST', '/api/conversations/:id/messages', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const c = memberConv(user.id, p.id);
    const otherId = c.user_a === user.id ? c.user_b : c.user_a;
    if (db.prepare('SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)').get(user.id, otherId, otherId, user.id))
      throw new HttpError(403, 'blocked');
    const text = cleanText(body.body, 2000); if (!text) bad('message required (max 2000 chars)');
    const imageUrl = typeof body.imageUrl === 'string' && /^https:\/\//.test(body.imageUrl) ? body.imageUrl.slice(0, 500) : null;
    const r = db.prepare('INSERT INTO messages(conversation_id,sender_id,body,image_url) VALUES(?,?,?,?)').run(c.id, user.id, text, imageUrl);
    const message = db.prepare('SELECT * FROM messages WHERE id=?').get(Number(r.lastInsertRowid));
    notify(otherId, 'message', `New message from ${user.username}`, text.slice(0, 120), { conversationId: c.id });
    push(otherId, { event: 'message', conversationId: c.id, message });
    send(res, 201, { message });
  });
  route('POST', '/api/conversations/:id/read', async (req, res, p) => {
    const { user } = requireAuth(req);
    const c = memberConv(user.id, p.id);
    db.prepare("UPDATE messages SET read_at=datetime('now') WHERE conversation_id=? AND sender_id<>? AND read_at IS NULL").run(c.id, user.id);
    send(res, 200, { ok: true });
  });
  route('POST', '/api/messages/:id/report', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const m = db.prepare('SELECT * FROM messages WHERE id=?').get(Number(p.id));
    if (!m) throw new HttpError(404, 'message not found');
    memberConv(user.id, m.conversation_id);
    const reason = cleanText(body.reason, 500); if (!reason) bad('reason required');
    db.prepare('INSERT INTO reports(reporter_id,reported_user_id,message_id,reason) VALUES(?,?,?,?)').run(user.id, m.sender_id, m.id, reason);
    send(res, 201, { ok: true });
  });

  // ---- Notifications ----
  route('GET', '/api/notifications', async (req, res) => {
    const { user } = requireAuth(req);
    const rows = db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100').all(user.id);
    send(res, 200, { notifications: rows, unread: rows.filter(n => !n.read_at).length });
  });
  route('POST', '/api/notifications/read-all', async (req, res) => {
    const { user } = requireAuth(req);
    db.prepare("UPDATE notifications SET read_at=datetime('now') WHERE user_id=? AND read_at IS NULL").run(user.id);
    send(res, 200, { ok: true });
  });
  route('POST', '/api/notifications/:id/read', async (req, res, p) => {
    const { user } = requireAuth(req);
    db.prepare("UPDATE notifications SET read_at=datetime('now') WHERE id=? AND user_id=?").run(Number(p.id), user.id);
    send(res, 200, { ok: true });
  });

  // ---- Mini-games (server-capped rewards, cooldowns, daily cap) ----
  const GAMES = { clicker: { maxScore: 500, per: 10 }, reaction: { maxScore: 1000, per: 20 },
    memory: { maxScore: 100, per: 2 }, guessing: { maxScore: 100, per: 2 },
    trivia: { maxScore: 100, per: 2 }, rps: { maxScore: 10, per: 1 }, arcade: { maxScore: 10000, per: 200 } };
  route('POST', '/api/games/score', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const spec = GAMES[body.game]; if (!spec) bad('unknown game');
    const score = Number(body.score);
    if (!Number.isFinite(score) || score < 0 || score > spec.maxScore) bad('score out of range');
    const recent = db.prepare(`SELECT COUNT(*) c FROM game_scores WHERE user_id=? AND game=?
      AND created_at > datetime('now','-5 seconds')`).get(user.id, body.game).c;
    if (recent > 0) throw new HttpError(429, 'game cooldown — wait a few seconds');
    const earnedToday = db.prepare(`SELECT COALESCE(SUM(reward),0) s FROM game_scores WHERE user_id=?
      AND date(created_at)=date('now')`).get(user.id).s;
    let reward = Math.min(50, Math.floor(score / spec.per));
    reward = Math.max(0, Math.min(reward, 300 - earnedToday)); // 300 Nido Coins/day game cap
    const result = tx(db, () => {
      const r = db.prepare('INSERT INTO game_scores(user_id,game,score,reward) VALUES(?,?,?,?)')
        .run(user.id, body.game, Math.floor(score), reward);
      const id = Number(r.lastInsertRowid);
      const bal = reward > 0
        ? applyCoinsTx(user.id, reward, 'game_reward', `game:${id}`, idem(body, `game:${id}`)).balance
        : walletOf(user.id).balance;
      return { scoreId: id, reward, balance: bal };
    });
    if (reward > 0) notify(user.id, 'coins', `+${reward} Nido Coins`, `${body.game} reward`);
    send(res, 200, result);
  });
  route('POST', '/api/games/spin', async (req, res, p, body) => {
    const { user } = requireAuth(req);
    const day = new Date().toISOString().slice(0, 10);
    const prizes = [0, 10, 25, 50, 100, 25, 10, 250];
    const idx = Math.floor(Math.random() * prizes.length);
    const prize = prizes[idx];
    const result = tx(db, () => {
      const prev = db.prepare("SELECT * FROM game_scores WHERE user_id=? AND game='spin' AND date(created_at)=date('now')").get(user.id);
      if (prev) return { duplicate: true, prize: prev.reward, balance: walletOf(user.id).balance };
      const r = db.prepare("INSERT INTO game_scores(user_id,game,score,reward) VALUES(?,'spin',?,?)").run(user.id, idx, prize);
      const bal = prize > 0 ? applyCoinsTx(user.id, prize, 'spin_reward', `spin:${user.id}:${day}`, idem(body, `spin:${user.id}:${day}`)).balance
        : walletOf(user.id).balance;
      return { duplicate: false, prize, segment: idx, balance: bal };
    });
    send(res, 200, result);
  });
  route('GET', '/api/games/leaderboard', async (req, res) => {
    requireAuth(req);
    const rows = db.prepare(`SELECT u.username, SUM(g.reward) earned, COUNT(*) plays FROM game_scores g
      JOIN users u ON u.id=g.user_id GROUP BY g.user_id ORDER BY earned DESC LIMIT 20`).all();
    send(res, 200, { leaderboard: rows });
  });

  // ---- Admin (all server-authorized; hiding UI is never the security) ----
  route('GET', '/api/admin/overview', async (req, res) => {
    requireRole(req, 'SUPPORT');
    const one = (sql) => db.prepare(sql).get().c;
    send(res, 200, {
      users: one('SELECT COUNT(*) c FROM users'), banned: one('SELECT COUNT(*) c FROM users WHERE banned=1'),
      messages: one('SELECT COUNT(*) c FROM messages'), friendships: one("SELECT COUNT(*) c FROM friendships WHERE status='accepted'"),
      coinsInCirculation: one('SELECT COALESCE(SUM(balance),0) c FROM wallets'),
      openReports: one("SELECT COUNT(*) c FROM reports WHERE status='open'"),
      purchases: one('SELECT COUNT(*) c FROM purchases'),
      recentUsers: db.prepare('SELECT id,username,role,banned,created_at FROM users ORDER BY id DESC LIMIT 10').all(),
      ledgerByKind: db.prepare('SELECT kind,COUNT(*) n,SUM(amount) total FROM coin_ledger GROUP BY kind').all(),
    });
  });
  route('GET', '/api/admin/users', async (req, res, p, body, url) => {
    requireRole(req, 'SUPPORT');
    const q = `%${String(url.searchParams.get('q') || '').slice(0, 40)}%`;
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 25));
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const rows = db.prepare(`SELECT u.id,u.username,u.email,u.role,u.banned,u.ban_reason,u.created_at,u.last_seen_at,
      COALESCE(w.balance,0) balance FROM users u LEFT JOIN wallets w ON w.user_id=u.id
      WHERE u.username LIKE ? OR u.email LIKE ? ORDER BY u.id LIMIT ? OFFSET ?`).all(q, q, limit, offset);
    send(res, 200, { users: rows });
  });
  route('PATCH', '/api/admin/users/:id/role', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'HEAD_ADMIN');
    if (!ROLES.includes(body.role)) bad('invalid role');
    const target = db.prepare('SELECT * FROM users WHERE id=?').get(Number(p.id));
    if (!target) throw new HttpError(404, 'user not found');
    if (target.role === 'OWNER' && actor.role !== 'OWNER') throw new HttpError(403, 'only OWNER can change an OWNER');
    if (body.role === 'OWNER' && actor.role !== 'OWNER') throw new HttpError(403, 'only OWNER can grant OWNER');
    db.prepare('UPDATE users SET role=? WHERE id=?').run(body.role, target.id);
    audit(actor.id, 'admin.role_change', target.id, { from: target.role, to: body.role });
    notify(target.id, 'role', `Your role is now ${body.role}`);
    send(res, 200, { ok: true });
  });
  for (const action of ['ban', 'unban']) {
    route('POST', `/api/admin/users/:id/${action}`, async (req, res, p, body) => {
      const { user: actor } = requireRole(req, 'MODERATOR');
      const target = db.prepare('SELECT * FROM users WHERE id=?').get(Number(p.id));
      if (!target) throw new HttpError(404, 'user not found');
      if (RANK[target.role] >= RANK[actor.role] && target.id !== actor.id)
        throw new HttpError(403, 'cannot moderate someone at or above your rank');
      tx(db, () => {
        db.prepare('UPDATE users SET banned=?, ban_reason=? WHERE id=?')
          .run(action === 'ban' ? 1 : 0, action === 'ban' ? String(body.reason || 'moderation').slice(0, 300) : null, target.id);
        if (action === 'ban') db.prepare('UPDATE sessions SET revoked=1 WHERE user_id=?').run(target.id);
      });
      audit(actor.id, `admin.${action}`, target.id, { reason: body.reason || null });
      send(res, 200, { ok: true });
    });
  }
  route('POST', '/api/admin/coins/give', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'ADMIN');
    const amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 1_000_000) bad('invalid amount');
    const key = idem(body, `admin-give:${actor.id}:${randomUUID()}`);
    let recipients;
    if (body.all) recipients = db.prepare('SELECT id FROM users WHERE banned=0').all().map(r => r.id);
    else {
      const t = db.prepare('SELECT id FROM users WHERE id=?').get(Number(body.userId));
      if (!t) throw new HttpError(404, 'user not found');
      recipients = [t.id];
    }
    const results = tx(db, () => recipients.map(uid =>
      ({ userId: uid, ...applyCoinsTx(uid, amount, amount > 0 ? 'admin_giveaway' : 'admin_adjustment',
        `${key}:${uid}`, `${key}:${uid}`, { by: actor.id, reason: String(body.reason || '').slice(0, 200) }) })));
    for (const r of results) if (!r.duplicate) notify(r.userId, 'coins', `${amount > 0 ? '+' : ''}${amount} Nido Coins`, String(body.reason || 'Admin giveaway'));
    audit(actor.id, 'admin.coins_give', body.all ? 'all' : body.userId, { amount, count: recipients.length });
    send(res, 200, { ok: true, results });
  });
  route('POST', '/api/admin/quests', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'ADMIN');
    const title = cleanText(body.title, 120); if (!title) bad('title required');
    const target = Number(body.target), reward = Number(body.reward);
    if (!Number.isInteger(target) || target < 1 || !Number.isInteger(reward) || reward < 0) bad('invalid target/reward');
    const r = db.prepare('INSERT INTO quests(title,description,category,target,reward,expires_at) VALUES(?,?,?,?,?,?)')
      .run(title, String(body.description || '').slice(0, 500), String(body.category || 'daily').slice(0, 30), target, reward, body.expiresAt || null);
    audit(actor.id, 'admin.quest_create', Number(r.lastInsertRowid));
    send(res, 201, { id: Number(r.lastInsertRowid) });
  });
  route('PATCH', '/api/admin/quests/:id', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'ADMIN');
    const q = db.prepare('SELECT * FROM quests WHERE id=?').get(Number(p.id));
    if (!q) throw new HttpError(404, 'quest not found');
    db.prepare('UPDATE quests SET title=?,description=?,category=?,target=?,reward=?,active=? WHERE id=?').run(
      cleanText(body.title, 120) || q.title, String(body.description ?? q.description).slice(0, 500),
      String(body.category ?? q.category).slice(0, 30),
      Number.isInteger(Number(body.target)) && Number(body.target) > 0 ? Number(body.target) : q.target,
      Number.isInteger(Number(body.reward)) && Number(body.reward) >= 0 ? Number(body.reward) : q.reward,
      body.active === undefined ? q.active : (body.active ? 1 : 0), q.id);
    audit(actor.id, 'admin.quest_update', q.id);
    send(res, 200, { ok: true });
  });
  route('DELETE', '/api/admin/quests/:id', async (req, res, p) => {
    const { user: actor } = requireRole(req, 'ADMIN');
    db.prepare('DELETE FROM quests WHERE id=?').run(Number(p.id));
    audit(actor.id, 'admin.quest_delete', p.id);
    send(res, 200, { ok: true });
  });
  route('GET', '/api/admin/quests', async (req, res) => {
    requireRole(req, 'SUPPORT');
    send(res, 200, { quests: db.prepare('SELECT * FROM quests ORDER BY id').all() });
  });
  route('POST', '/api/admin/products', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'ADMIN');
    const name = cleanText(body.name, 120); if (!name) bad('name required');
    const price = Number(body.price);
    if (!Number.isInteger(price) || price < 0) bad('invalid price');
    const r = db.prepare('INSERT INTO products(name,description,category,price,rarity,css) VALUES(?,?,?,?,?,?)')
      .run(name, String(body.description || '').slice(0, 500), String(body.category || 'badge').slice(0, 30), price,
        String(body.rarity || 'common').slice(0, 20), String(body.css || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40));
    audit(actor.id, 'admin.product_create', Number(r.lastInsertRowid));
    send(res, 201, { id: Number(r.lastInsertRowid) });
  });
  route('PATCH', '/api/admin/products/:id', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'ADMIN');
    const pr = db.prepare('SELECT * FROM products WHERE id=?').get(Number(p.id));
    if (!pr) throw new HttpError(404, 'product not found');
    db.prepare('UPDATE products SET name=?,price=?,active=? WHERE id=?').run(
      cleanText(body.name, 120) || pr.name,
      Number.isInteger(Number(body.price)) && Number(body.price) >= 0 ? Number(body.price) : pr.price,
      body.active === undefined ? pr.active : (body.active ? 1 : 0), pr.id);
    audit(actor.id, 'admin.product_update', pr.id);
    send(res, 200, { ok: true });
  });
  route('GET', '/api/admin/products', async (req, res) => {
    requireRole(req, 'SUPPORT');
    send(res, 200, { products: db.prepare('SELECT * FROM products ORDER BY id').all() });
  });
  route('GET', '/api/admin/reports', async (req, res) => {
    requireRole(req, 'MODERATOR');
    const rows = db.prepare(`SELECT r.*, ru.username reporter, tu.username reported FROM reports r
      JOIN users ru ON ru.id=r.reporter_id LEFT JOIN users tu ON tu.id=r.reported_user_id
      ORDER BY r.status='open' DESC, r.id DESC LIMIT 100`).all();
    send(res, 200, { reports: rows });
  });
  route('POST', '/api/admin/reports/:id/resolve', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'MODERATOR');
    const status = body.status === 'dismissed' ? 'dismissed' : 'resolved';
    db.prepare('UPDATE reports SET status=?, resolved_by=? WHERE id=?').run(status, actor.id, Number(p.id));
    audit(actor.id, 'admin.report_resolve', p.id, { status });
    send(res, 200, { ok: true });
  });
  route('POST', '/api/admin/announcements', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'ADMIN');
    const title = cleanText(body.title, 160); if (!title) bad('title required');
    const text = String(body.body || '').slice(0, 1000);
    const r = db.prepare('INSERT INTO announcements(author_id,title,body) VALUES(?,?,?)').run(actor.id, title, text);
    for (const u of db.prepare('SELECT id FROM users WHERE banned=0').all()) notify(u.id, 'announcement', title, text);
    audit(actor.id, 'admin.announcement', Number(r.lastInsertRowid));
    send(res, 201, { id: Number(r.lastInsertRowid) });
  });
  route('GET', '/api/admin/access-requests', async (req, res) => {
    requireRole(req, 'HEAD_ADMIN');
    send(res, 200, { requests: db.prepare(`SELECT r.*, u.username, u.email, u.role current_role
      FROM admin_access_requests r JOIN users u ON u.id=r.user_id
      ORDER BY r.status='pending' DESC, r.id DESC LIMIT 100`).all() });
  });
  route('POST', '/api/admin/access-requests/:id/review', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'HEAD_ADMIN');
    const r = db.prepare("SELECT * FROM admin_access_requests WHERE id=? AND status='pending'").get(Number(p.id));
    if (!r) throw new HttpError(404, 'pending request not found');
    const approve = body.decision === 'approve';
    if (!approve && body.decision !== 'reject') bad('decision must be "approve" or "reject"');
    const role = approve ? (body.role || 'ADMIN') : null;
    if (approve && !ROLES.includes(role)) bad('invalid role');
    if (approve && role === 'OWNER' && actor.role !== 'OWNER')
      throw new HttpError(403, 'only OWNER can grant OWNER');
    tx(db, () => {
      db.prepare(`UPDATE admin_access_requests SET status=?, reviewed_by=?, granted_role=?,
        reviewed_at=datetime('now') WHERE id=?`)
        .run(approve ? 'approved' : 'rejected', actor.id, role, r.id);
      if (approve) db.prepare('UPDATE users SET role=? WHERE id=?').run(role, r.user_id);
    });
    audit(actor.id, approve ? 'admin.access_request_approve' : 'admin.access_request_reject', r.user_id, { role });
    notify(r.user_id, 'role', approve ? `Admin access approved — your role is now ${role}`
      : 'Your admin access request was not approved');
    send(res, 200, { ok: true, status: approve ? 'approved' : 'rejected', role });
  });
  route('GET', '/api/admin/audit', async (req, res) => {
    requireRole(req, 'ADMIN');
    send(res, 200, { logs: db.prepare(`SELECT a.*, u.username actor FROM audit_logs a
      LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 200`).all() });
  });
  route('GET', '/api/admin/settings', async (req, res) => {
    requireRole(req, 'HEAD_ADMIN');
    send(res, 200, { settings: Object.fromEntries(
      db.prepare("SELECT key,value FROM settings WHERE key<>'jwt_secret'").all().map(r => [r.key, r.value])) });
  });
  route('PATCH', '/api/admin/settings', async (req, res, p, body) => {
    const { user: actor } = requireRole(req, 'HEAD_ADMIN');
    for (const k of ['app_name', 'welcome_bonus', 'daily_reward', 'maintenance']) {
      if (body[k] !== undefined) db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run(k, String(body[k]).slice(0, 100));
    }
    audit(actor.id, 'admin.settings_update', null, body);
    send(res, 200, { ok: true });
  });
  route('GET', '/api/admin/chat/recent', async (req, res) => {
    requireRole(req, 'MODERATOR');
    send(res, 200, { messages: db.prepare(`SELECT m.*, u.username sender FROM messages m
      JOIN users u ON u.id=m.sender_id ORDER BY m.id DESC LIMIT 100`).all() });
  });
  route('DELETE', '/api/admin/messages/:id', async (req, res, p) => {
    const { user: actor } = requireRole(req, 'MODERATOR');
    db.prepare('DELETE FROM messages WHERE id=?').run(Number(p.id));
    audit(actor.id, 'admin.message_delete', p.id);
    send(res, 200, { ok: true });
  });

  // ---- Server / static / SPA fallback ----
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:");
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) {
        const parts = url.pathname.split('/').filter(Boolean);
        for (const r of routes) {
          if (r.method !== req.method || r.parts.length !== parts.length) continue;
          const params = {}; let match = true;
          r.parts.forEach((part, i) => {
            if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(parts[i]);
            else if (part !== parts[i]) match = false;
          });
          if (!match) continue;
          const body = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req) : {};
          await r.handler(req, res, params, body, url);
          return;
        }
        return send(res, 404, { error: 'not found' });
      }
      // Static app shell + SPA deep links (e.g. /admin, /chat/3)
      let file = normalize(url.pathname).replace(/^(\.\.[/\\])+/, '');
      if (file === '/' || !extname(file)) file = '/index.html';
      try {
        const data = await readFile(join(PUBLIC, file));
        res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream',
          'Cache-Control': file === '/index.html' ? 'no-cache' : 'public, max-age=3600' });
        res.end(data);
      } catch { send(res, 404, { error: 'not found' }); }
    } catch (e) {
      if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'internal error' });
      if (!e.status) console.error(e);
    }
  });

  // ---- Minimal RFC6455 WebSocket (auth via first message, token never in URL) ----
  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws' || !req.headers['sec-websocket-key']) { socket.destroy(); return; }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let authedUserId = null, buffer = Buffer.alloc(0);
    const cleanup = () => { if (authedUserId) sockets.get(authedUserId)?.delete(socket); };
    socket.on('close', cleanup); socket.on('error', cleanup);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 0x0f;
        let len = buffer[1] & 0x7f, offset = 2;
        if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); offset = 4; }
        else if (len === 127) { socket.destroy(); return; }
        const masked = buffer[1] & 0x80;
        if (buffer.length < offset + (masked ? 4 : 0) + len) return;
        let payload = buffer.subarray(offset + (masked ? 4 : 0), offset + (masked ? 4 : 0) + len);
        if (masked) {
          const mask = buffer.subarray(offset, offset + 4);
          payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
        }
        buffer = buffer.subarray(offset + (masked ? 4 : 0) + len);
        if (opcode === 8) { socket.end(); return; }
        if (opcode === 9) { socket.write(wsFrame(payload, 0x0a)); continue; }
        if (opcode !== 1) continue;
        try {
          const msg = JSON.parse(payload.toString());
          if (msg.type === 'auth' && !authedUserId) {
            const auth = verifyAccess(msg.token);
            if (!auth) { socket.write(wsFrame(JSON.stringify({ event: 'auth_error' }))); socket.end(); return; }
            authedUserId = auth.user.id;
            if (!sockets.has(authedUserId)) sockets.set(authedUserId, new Set());
            sockets.get(authedUserId).add(socket);
            socket.write(wsFrame(JSON.stringify({ event: 'ready' })));
          } else if (msg.type === 'ping') socket.write(wsFrame(JSON.stringify({ event: 'pong' })));
        } catch {}
      }
    });
  });

  return { server, db,
    listen(port = 0, host = process.env.HOST || '0.0.0.0') {
      return new Promise(r => server.listen(port, host, () => r(server.address().port))); },
    close() { for (const set of sockets.values()) for (const s of set) s.destroy();
      return new Promise(r => server.close(() => { try { db.close(); } catch {} r(); })); } };
}

function wsFrame(data, opcode = 0x01) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
  let header;
  if (payload.length < 126) header = Buffer.from([0x80 | opcode, payload.length]);
  else if (payload.length < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(payload.length, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(payload.length), 2); }
  return Buffer.concat([header, payload]);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 4173);
  const app = createApp();
  app.listen(port).then(p => console.log(`Nido running at http://localhost:${p}`));
}
