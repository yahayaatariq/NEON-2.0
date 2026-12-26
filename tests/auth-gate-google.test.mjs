import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createApp, parseOwnerEmails, isOwnerEmail, verifyGoogleIdToken } from '../src/server.mjs';

function makeClient(base) {
  let cookie = '', token = null;
  async function call(method, path, body, opts = {}) {
    const res = await fetch(base + path, { method, redirect: 'manual',
      headers: { 'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(opts.headers || {}) },
      body: body ? JSON.stringify(body) : undefined });
    const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
    for (const c of cookies) {
      const pair = c.split(';')[0];
      const name = pair.split('=')[0];
      const rest = cookie.split('; ').filter(x => x && !x.startsWith(name + '='));
      if (!pair.endsWith('=')) rest.push(pair);
      cookie = rest.join('; ');
    }
    const data = await res.json().catch(() => ({}));
    if (data.accessToken) token = data.accessToken;
    return { status: res.status, data, headers: res.headers };
  }
  return { call, get cookie() { return cookie; } };
}

async function withApp(opts, fn) {
  const app = createApp({ dbPath: ':memory:', ...opts });
  const port = await app.listen(0, '127.0.0.1');
  try { await fn(`http://127.0.0.1:${port}`, app); }
  finally { await app.close(); }
}

test('owner-email allowlist parsing is case-insensitive and exact', () => {
  assert.deepEqual(parseOwnerEmails(' Owner@Example.com, a@b.co ,owner@example.com'),
    ['owner@example.com', 'a@b.co']);
  assert.equal(isOwnerEmail('OWNER@example.com', 'owner@example.com'), true);
  assert.equal(isOwnerEmail('owner2@example.com', 'owner@example.com'), false);
  assert.equal(isOwnerEmail('', 'owner@example.com'), false);
});

test('admin gate: No opens user app, Yes is denied for USER, request + owner approval promotes', async () => {
  await withApp({ bootstrapOwner: true }, async (base) => {
    const owner = makeClient(base), player = makeClient(base);
    await owner.call('POST', '/api/auth/register',
      { username: 'owner1', email: 'owner1@example.com', password: 'supersecret1' });
    const reg = await player.call('POST', '/api/auth/register',
      { username: 'player9', email: 'p9@example.com', password: 'password123' });
    assert.equal(reg.data.user.role, 'USER');
    assert.equal(reg.data.user.email, 'p9@example.com'); // self view shows own email on the gate
    const found = await owner.call('GET', '/api/users/search?q=player9');
    assert.equal(found.data.users[0].email, undefined); // other people's emails stay private

    const no = await player.call('POST', '/api/auth/admin-gate', { choice: 'no' });
    assert.equal(no.status, 200); assert.equal(no.data.access, 'user'); assert.equal(no.data.redirect, 'home');

    const yes = await player.call('POST', '/api/auth/admin-gate', { choice: 'yes' });
    assert.equal(yes.status, 403);
    assert.equal(yes.data.access, 'denied');
    assert.equal(yes.data.canRequestAccess, true);
    // Denial must not have granted anything:
    assert.equal((await player.call('GET', '/api/admin/overview')).status, 403);
    assert.equal((await player.call('POST', '/api/auth/admin-gate', { choice: 'maybe' })).status, 400);

    const req1 = await player.call('POST', '/api/auth/admin-access-request', { message: 'please' });
    assert.equal(req1.status, 201);
    const req2 = await player.call('POST', '/api/auth/admin-access-request', { message: 'again' });
    assert.equal(req2.data.duplicate, true);
    assert.equal((await player.call('GET', '/api/admin/access-requests')).status, 403);

    const ownerYes = await owner.call('POST', '/api/auth/admin-gate', { choice: 'yes' });
    assert.equal(ownerYes.status, 200); assert.equal(ownerYes.data.access, 'admin');

    const list = await owner.call('GET', '/api/admin/access-requests');
    assert.equal(list.data.requests.length, 1);
    assert.equal(list.data.requests[0].username, 'player9');
    const review = await owner.call('POST',
      `/api/admin/access-requests/${list.data.requests[0].id}/review`,
      { decision: 'approve', role: 'ADMIN' });
    assert.equal(review.status, 200);
    const yesNow = await player.call('POST', '/api/auth/admin-gate', { choice: 'yes' });
    assert.equal(yesNow.status, 200); assert.equal(yesNow.data.role, 'ADMIN');
  });
});

test('google sign-in refuses when not configured', async () => {
  await withApp({ google: { clientId: '', clientSecret: '', redirectUri: '' } }, async (base) => {
    const c = makeClient(base);
    const status = await c.call('GET', '/api/auth/google/status');
    assert.deepEqual(status.data, { configured: false });
    const start = await c.call('GET', '/api/auth/google/start');
    assert.equal(start.status, 503);
  });
});

// Build a fake Google: RSA keypair, JWKS document, signed ID tokens.
function fakeGoogle({ email, emailVerified = true, nonceRef }) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key-1', alg: 'RS256', use: 'sig' };
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  function idToken() {
    const head = b64u({ alg: 'RS256', kid: 'test-key-1', typ: 'JWT' });
    const claims = b64u({ iss: 'https://accounts.google.com', aud: 'dummy-client-id',
      sub: 'google-sub-' + email, email, email_verified: emailVerified,
      nonce: nonceRef.value, exp: Math.floor(Date.now() / 1000) + 600 });
    const sig = sign('sha256', Buffer.from(`${head}.${claims}`), privateKey).toString('base64url');
    return `${head}.${claims}.${sig}`;
  }
  const fetchMock = async (url) => {
    if (String(url).includes('oauth2.googleapis.com/token'))
      return { ok: true, json: async () => ({ id_token: idToken(), access_token: 'x' }) };
    if (String(url).includes('oauth2/v3/certs'))
      return { ok: true, json: async () => ({ keys: [jwk] }) };
    throw new Error('unexpected fetch ' + url);
  };
  return { fetchMock, jwk, idToken };
}

test('google start redirects with PKCE/state; callback creates owner for allowlisted email', async () => {
  const nonceRef = { value: '' };
  const fake = fakeGoogle({ email: 'boss@example.com', nonceRef });
  await withApp({
    google: { clientId: 'dummy-client-id', clientSecret: 'dummy-secret',
      redirectUri: 'http://127.0.0.1/api/auth/google/callback' },
    googleFetch: fake.fetchMock,
    ownerEmails: 'boss@example.com',
  }, async (base) => {
    const c = makeClient(base);
    assert.equal((await c.call('GET', '/api/auth/google/status')).data.configured, true);
    const start = await c.call('GET', '/api/auth/google/start');
    assert.equal(start.status, 302);
    const loc = new URL(start.headers.get('location'));
    assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(loc.searchParams.get('client_id'), 'dummy-client-id');
    assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(loc.searchParams.get('code_challenge'));
    assert.ok(loc.searchParams.get('state'));
    assert.ok(!start.headers.get('location').includes('dummy-secret'));
    nonceRef.value = loc.searchParams.get('nonce');

    // Wrong state is rejected before any token exchange:
    const bad = await c.call('GET', '/api/auth/google/callback?code=abc&state=wrong');
    assert.match(bad.headers.get('location'), /google=error/);

    // Fresh start (cookie was cleared), then a correct callback:
    const start2 = await c.call('GET', '/api/auth/google/start');
    const loc2 = new URL(start2.headers.get('location'));
    nonceRef.value = loc2.searchParams.get('nonce');
    const cb = await c.call('GET',
      `/api/auth/google/callback?code=authcode&state=${loc2.searchParams.get('state')}`);
    assert.equal(cb.status, 302);
    assert.match(cb.headers.get('location'), /google=success/);
    assert.match(c.cookie, /ns_refresh=/);

    const refresh = await c.call('POST', '/api/auth/refresh');
    assert.equal(refresh.status, 200);
    assert.equal(refresh.data.user.role, 'OWNER'); // allowlisted verified email
    assert.equal(refresh.data.wallet.balance, 250); // welcome bonus via ledger
    const gate = await c.call('POST', '/api/auth/admin-gate', { choice: 'yes' });
    assert.equal(gate.data.access, 'admin');
  });
});

test('google callback: normal email gets USER; unverified email is rejected', async () => {
  for (const [email, verified, expect] of [
    ['regular@example.com', true, 'USER'],
    ['sneaky@example.com', false, null],
  ]) {
    const nonceRef = { value: '' };
    const fake = fakeGoogle({ email, emailVerified: verified, nonceRef });
    await withApp({
      google: { clientId: 'dummy-client-id', clientSecret: 'dummy-secret',
        redirectUri: 'http://127.0.0.1/api/auth/google/callback' },
      googleFetch: fake.fetchMock,
      ownerEmails: 'boss@example.com',
    }, async (base) => {
      const c = makeClient(base);
      const start = await c.call('GET', '/api/auth/google/start');
      const loc = new URL(start.headers.get('location'));
      nonceRef.value = loc.searchParams.get('nonce');
      const cb = await c.call('GET',
        `/api/auth/google/callback?code=authcode&state=${loc.searchParams.get('state')}`);
      if (expect) {
        assert.match(cb.headers.get('location'), /google=success/);
        const refresh = await c.call('POST', '/api/auth/refresh');
        assert.equal(refresh.data.user.role, expect);
        assert.equal((await c.call('POST', '/api/auth/admin-gate', { choice: 'yes' })).status, 403);
      } else {
        assert.match(cb.headers.get('location'), /google=error/);
        assert.equal((await c.call('POST', '/api/auth/refresh')).status, 401);
      }
    });
  }
});

test('verifyGoogleIdToken rejects wrong audience and bad signature', () => {
  const nonceRef = { value: 'n1' };
  const fake = fakeGoogle({ email: 'a@example.com', nonceRef });
  const token = fake.idToken();
  const claims = verifyGoogleIdToken(token,
    { clientId: 'dummy-client-id', nonce: 'n1', jwks: { keys: [fake.jwk] } });
  assert.equal(claims.email, 'a@example.com');
  assert.throws(() => verifyGoogleIdToken(token,
    { clientId: 'other-app', nonce: 'n1', jwks: { keys: [fake.jwk] } }), /not issued for this app/);
  const tampered = token.slice(0, -4) + 'AAAA';
  assert.throws(() => verifyGoogleIdToken(tampered,
    { clientId: 'dummy-client-id', nonce: 'n1', jwks: { keys: [fake.jwk] } }), /signature/);
});

test('delete account: wrong password blocked, correct deletes, sessions revoked, others unaffected', async () => {
  await withApp({ bootstrapOwner: true }, async (base) => {
    const owner = makeClient(base), player = makeClient(base), other = makeClient(base);
    await owner.call('POST', '/api/auth/register',
      { username: 'boss1', email: 'boss1@example.com', password: 'supersecret1' });
    await player.call('POST', '/api/auth/register',
      { username: 'gone1', email: 'gone1@example.com', password: 'password123' });
    await other.call('POST', '/api/auth/register',
      { username: 'stay1', email: 'stay1@example.com', password: 'password123' });
    assert.equal((await player.call('GET', '/api/me')).data.user.hasPassword, true);

    const wrong = await player.call('DELETE', '/api/me', { password: 'wrongpass' });
    assert.equal(wrong.status, 401);
    assert.equal((await player.call('GET', '/api/me')).status, 200); // still alive

    const del = await player.call('DELETE', '/api/me', { password: 'password123' });
    assert.equal(del.status, 200); assert.equal(del.data.deleted, true);
    assert.equal((await player.call('GET', '/api/me')).status, 401); // session revoked
    assert.equal((await player.call('POST', '/api/auth/refresh')).status, 401);
    assert.equal((await player.call('POST', '/api/auth/login',
      { username: 'gone1', password: 'password123' })).status, 401);
    // Other users unaffected:
    assert.equal((await other.call('GET', '/api/me')).status, 200);
    const found = await owner.call('GET', '/api/users/search?q=gone1');
    assert.equal(found.data.users.length, 0);
    // Username/email are free again after deletion:
    const again = makeClient(base);
    assert.equal((await again.call('POST', '/api/auth/register',
      { username: 'gone1', email: 'gone1@example.com', password: 'password123' })).status, 201);
  });
});

test('delete account: sole OWNER is blocked, allowed once another OWNER exists', async () => {
  await withApp({ bootstrapOwner: true }, async (base) => {
    const owner = makeClient(base), second = makeClient(base);
    await owner.call('POST', '/api/auth/register',
      { username: 'onlyboss', email: 'onlyboss@example.com', password: 'supersecret1' });
    const blocked = await owner.call('DELETE', '/api/me', { password: 'supersecret1' });
    assert.equal(blocked.status, 409);
    assert.match(blocked.data.error, /only OWNER/);
    assert.equal((await owner.call('GET', '/api/me')).status, 200);

    const reg = await second.call('POST', '/api/auth/register',
      { username: 'boss2', email: 'boss2@example.com', password: 'password123' });
    const promote = await owner.call('PATCH', `/api/admin/users/${reg.data.user.id}/role`, { role: 'OWNER' });
    assert.equal(promote.status, 200);
    const del = await owner.call('DELETE', '/api/me', { password: 'supersecret1' });
    assert.equal(del.status, 200);
    assert.equal((await second.call('GET', '/api/me')).data.user.role, 'OWNER');
  });
});

test('delete account: Google-only account confirms by typing DELETE', async () => {
  const nonceRef = { value: '' };
  const fake = fakeGoogle({ email: 'guser@example.com', nonceRef });
  await withApp({
    google: { clientId: 'dummy-client-id', clientSecret: 'dummy-secret',
      redirectUri: 'http://127.0.0.1/api/auth/google/callback' },
    googleFetch: fake.fetchMock, ownerEmails: 'boss@example.com',
  }, async (base) => {
    const c = makeClient(base);
    const start = await c.call('GET', '/api/auth/google/start');
    const loc = new URL(start.headers.get('location'));
    nonceRef.value = loc.searchParams.get('nonce');
    await c.call('GET', `/api/auth/google/callback?code=authcode&state=${loc.searchParams.get('state')}`);
    await c.call('POST', '/api/auth/refresh');
    const me = await c.call('GET', '/api/me');
    assert.equal(me.data.user.hasPassword, false);
    assert.equal(me.data.user.googleLinked, true);
    assert.equal((await c.call('DELETE', '/api/me', { confirmText: 'delete please' })).status, 400);
    assert.equal((await c.call('GET', '/api/me')).status, 200);
    const del = await c.call('DELETE', '/api/me', { confirmText: 'DELETE' });
    assert.equal(del.status, 200); assert.equal(del.data.deleted, true);
    assert.equal((await c.call('GET', '/api/me')).status, 401);
  });
});

test('refresh grace: previous token within 30s does not revoke the session', async () => {
  await withApp({}, async (base) => {
    const c = makeClient(base);
    await c.call('POST', '/api/auth/register',
      { username: 'grace1', email: 'grace1@example.com', password: 'password123' });
    const firstCookie = c.cookie;
    const r1 = await c.call('POST', '/api/auth/refresh');
    assert.equal(r1.status, 200);
    // Second in-flight refresh still carrying the pre-rotation cookie:
    const r2 = await c.call('POST', '/api/auth/refresh', null,
      { headers: { Cookie: firstCookie } });
    assert.equal(r2.status, 200);
    // Session survives and the rotated cookie still works:
    const r3 = await c.call('POST', '/api/auth/refresh');
    assert.equal(r3.status, 200);
    assert.equal((await c.call('GET', '/api/me')).status, 200);
  });
});
