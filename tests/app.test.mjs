import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.mjs';

let app, base;
before(async () => {
  app = createApp({ dbPath: ':memory:', bootstrapOwner: true });
  const port = await app.listen(0);
  base = `http://127.0.0.1:${port}`;
});
after(async () => { await app.close(); });

function client() {
  let cookie = '', token = null;
  async function call(method, path, body) {
    const res = await fetch(base + path, { method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data.accessToken) token = data.accessToken;
    return { status: res.status, data, setCookie };
  }
  return { call, get cookie() { return cookie; }, set cookie(v) { cookie = v; },
    get token() { return token; } };
}

test('health + register: first user is OWNER only with bootstrap flag, welcome coins in ledger', async () => {
  const anon = client();
  const h = await anon.call('GET', '/api/health');
  assert.equal(h.status, 200); assert.equal(h.data.ok, true);
  const owner = client();
  const r = await owner.call('POST', '/api/auth/register',
    { username: 'yahyaa', email: 'yahyaa@example.com', password: 'supersecret1' });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.role, 'OWNER');
  assert.equal(r.data.wallet.balance, 250);
  assert.match(r.setCookie, /HttpOnly/);
  const w = await owner.call('GET', '/api/wallet');
  assert.equal(w.data.ledgerVerified, true);
  assert.equal(w.data.transactions[0].kind, 'welcome_bonus');
  globalThis.owner = owner;
});

test('persistent login: refresh rotates token, old refresh token reuse revokes session', async () => {
  const owner = globalThis.owner;
  const oldCookie = owner.cookie;
  const r1 = await owner.call('POST', '/api/auth/refresh');
  assert.equal(r1.status, 200);
  assert.notEqual(owner.cookie, oldCookie); // rotated
  // Rotate once more so oldCookie falls outside the 30s grace window
  // (the grace itself is covered in auth-gate-google.test.mjs):
  const r2 = await owner.call('POST', '/api/auth/refresh');
  assert.equal(r2.status, 200);
  const thief = client(); thief.cookie = oldCookie;
  const reuse = await thief.call('POST', '/api/auth/refresh');
  assert.equal(reuse.status, 401); // reuse detected -> session revoked
  const after = await owner.call('POST', '/api/auth/refresh');
  assert.equal(after.status, 401);
  // log back in for later tests
  const login = await owner.call('POST', '/api/auth/login', { username: 'yahyaa', password: 'supersecret1' });
  assert.equal(login.status, 200);
});

test('role denial: normal user cannot use admin APIs or grant self admin', async () => {
  const user = client();
  const r = await user.call('POST', '/api/auth/register',
    { username: 'player1', email: 'p1@example.com', password: 'password123' });
  assert.equal(r.data.user.role, 'USER');
  assert.equal((await user.call('GET', '/api/admin/overview')).status, 403);
  assert.equal((await user.call('PATCH', `/api/admin/users/${r.data.user.id}/role`, { role: 'ADMIN' })).status, 403);
  assert.equal((await user.call('POST', '/api/admin/coins/give', { userId: r.data.user.id, amount: 9999 })).status, 403);
  globalThis.player = user; globalThis.playerId = r.data.user.id;
});

test('coin ledger idempotency + daily claim cannot double-pay', async () => {
  const user = globalThis.player;
  const a = await user.call('POST', '/api/wallet/daily-claim', { idempotencyKey: 'test-daily-1' });
  assert.equal(a.data.amount, 100);
  const b = await user.call('POST', '/api/wallet/daily-claim', { idempotencyKey: 'test-daily-1' });
  assert.equal(b.data.duplicate, true); assert.equal(b.data.amount, 0);
  const c = await user.call('POST', '/api/wallet/daily-claim', { idempotencyKey: 'different-key' });
  assert.equal(c.data.duplicate, true); // same day ref blocks it too
  const w = await user.call('GET', '/api/wallet');
  assert.equal(w.data.wallet.balance, 350);
  assert.equal(w.data.ledgerVerified, true);
});

test('quest progress + claim, duplicate claim prevented', async () => {
  const user = globalThis.player;
  const { data } = await user.call('GET', '/api/quests');
  const quest = data.quests.find(q => q.target === 1);
  await user.call('POST', `/api/quests/${quest.id}/progress`, { amount: 1 });
  const claim = await user.call('POST', `/api/quests/${quest.id}/claim`, {});
  assert.equal(claim.data.amount, quest.reward);
  const again = await user.call('POST', `/api/quests/${quest.id}/claim`, {});
  assert.equal(again.data.duplicate, true); assert.equal(again.data.amount, 0);
});

test('store purchase is atomic: insufficient funds changes nothing, success debits once', async () => {
  const user = globalThis.player;
  const store = await user.call('GET', '/api/store');
  const expensive = store.data.products.find(p => p.price > store.data.wallet.balance);
  const fail = await user.call('POST', '/api/store/purchase', { productId: expensive.id, idempotencyKey: 'buy-expensive' });
  assert.equal(fail.status, 402);
  let after = await user.call('GET', '/api/store');
  assert.equal(after.data.wallet.balance, store.data.wallet.balance);
  assert.equal(after.data.inventory.length, 0);
  const cheap = store.data.products.find(p => p.price <= store.data.wallet.balance);
  const ok = await user.call('POST', '/api/store/purchase', { productId: cheap.id, idempotencyKey: 'buy-cheap' });
  assert.equal(ok.status, 200);
  const dup = await user.call('POST', '/api/store/purchase', { productId: cheap.id, idempotencyKey: 'buy-cheap' });
  assert.equal(dup.data.duplicate, true);
  after = await user.call('GET', '/api/store');
  assert.equal(after.data.wallet.balance, store.data.wallet.balance - cheap.price);
  assert.equal(after.data.inventory.length, 1);
  const equip = await user.call('POST', `/api/store/${cheap.id}/equip`, {});
  assert.equal(equip.status, 200);
});

test('friends + private chat + unread + read receipts + notifications', async () => {
  const owner = globalThis.owner, player = globalThis.player;
  const search = await player.call('GET', '/api/users/search?q=yahyaa');
  const ownerId = search.data.users[0].id;
  assert.equal((await player.call('POST', '/api/friends/request', { userId: ownerId })).status, 201);
  const ownerFriends = await owner.call('GET', '/api/friends');
  assert.equal(ownerFriends.data.incoming.length, 1);
  await owner.call('POST', `/api/friends/${ownerFriends.data.incoming[0].id}/accept`, {});
  const conv = await player.call('POST', '/api/conversations', { userId: ownerId });
  const convId = conv.data.conversation.id;
  const sent = await player.call('POST', `/api/conversations/${convId}/messages`, { body: 'GG! 🔥' });
  assert.equal(sent.status, 201);
  const ownerConvs = await owner.call('GET', '/api/conversations');
  assert.equal(ownerConvs.data.conversations[0].unread, 1);
  const msgs = await owner.call('GET', `/api/conversations/${convId}/messages`);
  assert.equal(msgs.data.messages[0].body, 'GG! 🔥');
  await owner.call('POST', `/api/conversations/${convId}/read`, {});
  const reread = await player.call('GET', `/api/conversations/${convId}/messages`);
  assert.ok(reread.data.messages[0].read_at);
  const notifs = await owner.call('GET', '/api/notifications');
  assert.ok(notifs.data.notifications.some(n => n.type === 'message'));
  // outsider cannot read the conversation
  const outsider = client();
  await outsider.call('POST', '/api/auth/register', { username: 'outsider', email: 'o@example.com', password: 'password123' });
  assert.equal((await outsider.call('GET', `/api/conversations/${convId}/messages`)).status, 404);
  globalThis.outsider = outsider;
});

test('mini-game score reward through ledger + cooldown + spin once per day', async () => {
  const user = globalThis.player;
  const before = (await user.call('GET', '/api/wallet')).data.wallet.balance;
  const score = await user.call('POST', '/api/games/score', { game: 'clicker', score: 80 });
  assert.equal(score.status, 200); assert.equal(score.data.reward, 8);
  const cooldown = await user.call('POST', '/api/games/score', { game: 'clicker', score: 80 });
  assert.equal(cooldown.status, 429);
  const spin1 = await user.call('POST', '/api/games/spin', {});
  const spin2 = await user.call('POST', '/api/games/spin', {});
  assert.equal(spin2.data.duplicate, true);
  const afterBal = (await user.call('GET', '/api/wallet')).data.wallet.balance;
  assert.equal(afterBal, before + 8 + spin1.data.prize);
});

test('admin: giveaway idempotent, ban revokes sessions immediately', async () => {
  const owner = globalThis.owner, outsider = globalThis.outsider;
  const me = await outsider.call('GET', '/api/me');
  const give = await owner.call('POST', '/api/admin/coins/give',
    { userId: me.data.user.id, amount: 500, reason: 'test giveaway', idempotencyKey: 'give-test-1' });
  assert.equal(give.status, 200);
  const giveAgain = await owner.call('POST', '/api/admin/coins/give',
    { userId: me.data.user.id, amount: 500, reason: 'test giveaway', idempotencyKey: 'give-test-1' });
  assert.equal(giveAgain.data.results[0].duplicate, true);
  assert.equal((await outsider.call('GET', '/api/wallet')).data.wallet.balance, 750);
  const ban = await owner.call('POST', `/api/admin/users/${me.data.user.id}/ban`, { reason: 'testing' });
  assert.equal(ban.status, 200);
  assert.equal((await outsider.call('GET', '/api/me')).status, 401); // access token dead
  assert.equal((await outsider.call('POST', '/api/auth/refresh')).status, 401); // refresh dead (session revoked by ban)
  assert.equal((await outsider.call('POST', '/api/auth/login',
    { username: 'outsider', password: 'password123' })).status, 403);
  await owner.call('POST', `/api/admin/users/${me.data.user.id}/unban`, {});
  assert.equal((await outsider.call('POST', '/api/auth/login',
    { username: 'outsider', password: 'password123' })).status, 200);
});

test('logout-all revokes every session', async () => {
  const c1 = client(), c2 = client();
  await c1.call('POST', '/api/auth/login', { username: 'player1', password: 'password123' });
  await c2.call('POST', '/api/auth/login', { username: 'player1', password: 'password123' });
  assert.equal((await c1.call('GET', '/api/auth/sessions')).data.sessions.length >= 2, true);
  await c1.call('POST', '/api/auth/logout-all', {});
  assert.equal((await c2.call('GET', '/api/me')).status, 401);
  assert.equal((await c2.call('POST', '/api/auth/refresh')).status, 401);
});
