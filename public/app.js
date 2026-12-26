// Nido app shell. Access token lives in memory only (never localStorage);
// the refresh token is an HttpOnly cookie rotated by the server on every refresh.
'use strict';
const $ = (s, el=document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let accessToken = null, me = null, wallet = null, unread = 0, ws = null, currentView = 'home', chatTimer = null;
let gateAnswered = false; // "Are you admin?" gate, once per login session

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 3200); }
async function api(path, opts = {}) {
  const res = await fetch(path, { method: opts.method || 'GET', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && accessToken && !opts.noRetry) {
    if (await refreshSession()) return api(path, { ...opts, noRetry: true });
  }
  if (!res.ok) throw new Error(data.error || ('Request failed: ' + res.status));
  return data;
}
async function refreshSession() {
  try {
    const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
    if (!res.ok) return false;
    const d = await res.json();
    accessToken = d.accessToken; me = d.user; wallet = d.wallet;
    return true;
  } catch { return false; }
}
function connectWs() {
  try {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: accessToken }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.event === 'notification') { unread++; renderNav(); toast('🔔 ' + m.title); }
      if (m.event === 'message' && currentView === 'chat') render();
    };
    ws.onclose = () => { ws = null; }; // polling fallback in chat view
  } catch {}
}
const avatar = (u, size) => `<div class="avatar" ${size?`style="width:${size}px;height:${size}px;flex-basis:${size}px"`:''}
  style="background:linear-gradient(135deg,hsl(${u.avatarHue||265} 85% 55%),hsl(${(u.avatarHue||265)+70} 90% 50%))">${esc((u.username||'?')[0].toUpperCase())}<span class="dot ${u.online?'on':''}"></span></div>`;
const coins = () => `<span class="coins">${wallet?.balance ?? 0} Nido Coins</span>`;
const isStaff = () => me && me.role !== 'USER';

const VIEWS = [
  ['home','🏠','Home'], ['quests','🎯','Quests'], ['store','🛍️','Store'], ['friends','👥','Friends'],
  ['chat','💬','Chat'], ['games','🎮','Games'], ['notifications','🔔','Alerts'], ['profile','👤','Profile'],
];
function renderNav() {
  const items = [...VIEWS, ...(isStaff() ? [['admin','🛡️','Admin']] : [])];
  const html = items.map(([v, icon, label]) =>
    `<button class="navbtn ${currentView===v?'active':''}" data-view="${v}"><span>${icon}</span>${label}
     ${v==='notifications'&&unread?`<span class="badge">${unread}</span>`:''}</button>`).join('');
  $('#sidebar').innerHTML = `<div class="logo"><img src="/icon.svg" alt="">NIDO</div>${html}
    <div style="margin-top:auto" class="card"><div class="row">${avatar(me)}<div><b>${esc(me.username)}</b><div class="muted">${esc(me.role)}</div></div></div>
    <div style="margin-top:8px">${coins()}</div></div>`;
  $('#bottomnav').innerHTML = items.slice(0, 8).map(([v, icon, label]) =>
    `<button class="navbtn ${currentView===v?'active':''}" data-view="${v}"><span>${icon}</span>${label}
     ${v==='notifications'&&unread?`<span class="badge">${unread}</span>`:''}</button>`).join('');
  document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => go(b.dataset.view));
}
function go(view, push = true) {
  currentView = view;
  if (push) history.pushState({ view }, '', view === 'home' ? '/' : '/' + view);
  render();
}
window.addEventListener('popstate', () => { currentView = location.pathname.slice(1) || 'home'; render(); });
window.addEventListener('online', () => $('#offline').hidden = true);
window.addEventListener('offline', () => $('#offline').hidden = false);

async function render() {
  clearInterval(chatTimer);
  if (!me) return renderAuth();
  if (!gateAnswered) return renderAdminGate();
  renderNav();
  const main = $('#main');
  try { await ({ home: viewHome, quests: viewQuests, store: viewStore, friends: viewFriends, chat: viewChat,
    games: viewGames, notifications: viewNotifications, profile: viewProfile, admin: viewAdmin }[currentView] || viewHome)(main); }
  catch (e) { main.innerHTML = `<div class="card"><h2>⚠️ ${esc(e.message)}</h2><button class="btn" onclick="location.reload()">Retry</button></div>`; }
}


// First screen after every login / session restore. The server checks the
// account's real role — there is no admin code to type, by design.
function renderAdminGate(denied = false) {
  $('#sidebar').innerHTML = ''; $('#bottomnav').innerHTML = '';
  const who = `<b>${esc(me.username)}</b>${me.email ? ` (${esc(me.email)})` : ''} — ${esc(me.role)}`;
  $('#main').innerHTML = `<div class="authwrap"><div class="card" style="text-align:center">
    <img src="/icon.svg" width="72" alt="">
    ${denied ? `<h2>🛡️ No admin access on this account</h2>
      <p class="muted">You are signed in as ${who}.<br>
      Admin rights are given by the owner from the Admin Panel — there is no admin code.</p>
      <p>This account is not the OWNER. To become OWNER, tap the button below,
      then choose your owner Gmail with <b>Continue with Google</b>.</p>
      <div class="row" style="justify-content:center;flex-wrap:wrap">
        <button class="btn" id="gateLogout">Log out and sign in with Google</button>
        <button class="btn ghost" id="gateContinue">Continue as normal user</button>
        <button class="btn ghost" id="gateRequest">Request admin access</button></div>
      <p class="muted" id="gateMsg"></p>`
    : `<h2>Are you admin?</h2>
      <p class="muted">Signed in as ${who}</p>
      <p>If you are the owner, tap <b>Yes, I am an admin</b>.</p>
      <div class="row" style="justify-content:center;flex-wrap:wrap">
        <button class="btn ghost" id="gateNo">No, I am not admin</button>
        <button class="btn" id="gateYes">Yes, I am an admin</button></div>
      <p style="margin-top:12px"><button class="btn ghost" id="gateLogout">Log out / switch account</button></p>
      <p class="muted" id="gateMsg"></p>`}
    </div></div>`;
  const finish = (view) => { gateAnswered = true; go(view); };
  const logoutBtn = $('#gateLogout');
  if (logoutBtn) logoutBtn.onclick = async () => {
    try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch {}
    accessToken = null; me = null; wallet = null; unread = 0; gateAnswered = false;
    if (ws) ws.close();
    currentView = 'home'; history.replaceState({ view: 'home' }, '', '/');
    render();
  };
  const no = $('#gateNo'), yes = $('#gateYes');
  if (no) no.onclick = async () => {
    try { await api('/api/auth/admin-gate', { method: 'POST', body: { choice: 'no' } }); } catch {}
    finish('home');
  };
  if (yes) yes.onclick = async () => {
    try {
      const d = await api('/api/auth/admin-gate', { method: 'POST', body: { choice: 'yes' } });
      if (d.access === 'admin') finish('admin');
    } catch (e) { renderAdminGate(true); }
  };
  const cont = $('#gateContinue');
  if (cont) cont.onclick = () => finish('home');
  const reqBtn = $('#gateRequest');
  if (reqBtn) reqBtn.onclick = async () => {
    try {
      const d = await api('/api/auth/admin-access-request', { method: 'POST',
        body: { message: prompt('Message for the owner (optional):') || '' } });
      $('#gateMsg').textContent = d.duplicate
        ? 'Your request is already pending — the owner will review it.'
        : '✅ Request sent. The owner can approve it in the Admin Panel.';
      reqBtn.disabled = true;
    } catch (e) { $('#gateMsg').textContent = e.message; }
  };
}
function renderAuth() {
  $('#sidebar').innerHTML = ''; $('#bottomnav').innerHTML = '';
  $('#main').innerHTML = `<div class="authwrap"><div class="card" style="text-align:center">
    <img src="/icon.svg" width="84" alt=""><h2>NIDO</h2>
    <p class="muted">The gaming social app. Friends, chat, quests, Nido Coins and mini-games.</p></div>
    <div class="card"><div class="row"><button class="btn" id="tabLogin">Log in</button>
    <button class="btn ghost" id="tabRegister">Create account</button></div>
    <form id="authForm" style="margin-top:14px">
      <div id="emailRow" hidden><label>Email<input name="email" type="email" autocomplete="email"></label></div>
      <label>Username<input name="username" required autocomplete="username"></label>
      <label>Password<input name="password" type="password" required autocomplete="current-password"></label>
      <label class="row" style="margin:8px 0"><input type="checkbox" checked disabled style="width:auto"> Remember me (stay logged in on this device)</label>
      <button class="btn" style="width:100%" id="authSubmit">Log in</button>
      <p class="muted" id="authError"></p></form>
    <div style="text-align:center;margin-top:10px"><div class="muted">— or —</div>
      <button class="btn ghost" id="googleBtn" style="width:100%;margin-top:8px" disabled>
        Continue with Google</button>
      <p class="muted" id="googleNote">Checking Google sign-in…</p></div></div></div>`;
  let mode = 'login';
  const setMode = (m) => { mode = m; $('#emailRow').hidden = m === 'login';
    $('#authSubmit').textContent = m === 'login' ? 'Log in' : 'Create account + get welcome coins';
    $('#tabLogin').className = 'btn' + (m === 'login' ? '' : ' ghost');
    $('#tabRegister').className = 'btn' + (m === 'register' ? '' : ' ghost'); };
  fetch('/api/auth/google/status').then(r => r.json()).then(d => {
    const btn = $('#googleBtn'); if (!btn) return;
    if (d.configured) { btn.disabled = false; $('#googleNote').textContent = 'Use your Google / Gmail account.';
      btn.onclick = () => { location.href = '/api/auth/google/start'; }; }
    else $('#googleNote').textContent =
      'Google sign-in is not set up yet — the owner must add Google credentials on the server (see README).';
  }).catch(() => { const n = $('#googleNote'); if (n) n.textContent = 'Google sign-in unavailable right now.'; });
  const gq = new URLSearchParams(location.search);
  if (gq.get('google') === 'error') {
    const err = $('#authError');
    err.className = '';
    err.style.cssText = 'background:#450a0a;border:2px solid #f43f5e;border-radius:12px;padding:14px;color:#fff;font-size:18px;line-height:1.5';
    err.innerHTML = '⚠️ Google sign-in did not complete.<br>Reason: <b style="font-size:22px">'
      + esc(gq.get('reason') || 'error') + '</b><br>Take a screenshot of this screen and send it to buddy, then tap Continue with Google to try again.';
  }
  $('#tabLogin').onclick = () => setMode('login');
  $('#tabRegister').onclick = () => setMode('register');
  $('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const d = await api('/api/auth/' + mode, { method: 'POST',
        body: { username: fd.get('username'), email: fd.get('email'), password: fd.get('password') } });
      accessToken = d.accessToken; me = d.user; wallet = d.wallet; gateAnswered = false;
      connectWs(); toast(`Welcome, ${me.username}! 🎮`); render();
    } catch (err) { $('#authError').textContent = err.message; }
  };
}

async function viewHome(main) {
  const [w, q, board] = await Promise.all([api('/api/wallet'), api('/api/quests'), api('/api/games/leaderboard')]);
  wallet = w.wallet; renderNav();
  main.innerHTML = `<h2>Hey ${esc(me.username)} 👋</h2>
    <div class="grid"><div class="card"><div class="muted">Nido Coins wallet</div>${coins()}
      <p class="muted">Lifetime earned: ${wallet.lifetime_earned} · Spent: ${wallet.total_spent}<br>
      Ledger verified: ${w.ledgerVerified ? '✅' : '⚠️'}</p>
      <button class="btn" id="daily">Claim daily reward</button></div>
    <div class="card"><h3>🎯 Active quests</h3>${q.quests.slice(0,3).map(x =>
      `<p>${esc(x.title)} — ${x.progress}/${x.target} · ${x.reward} Nido Coins ${x.claimed?'✅':''}</p>`).join('') || '<p class="muted">No quests yet.</p>'}
      <button class="btn ghost" data-go="quests">All quests</button></div>
    <div class="card"><h3>🏆 Arcade leaderboard</h3>${board.leaderboard.slice(0,5).map((r,i) =>
      `<p>${i+1}. ${esc(r.username)} — ${r.earned} Nido Coins (${r.plays} plays)</p>`).join('') || '<p class="muted">Play a mini-game to get on the board.</p>'}
      <button class="btn ghost" data-go="games">Play games</button></div></div>
    <div class="card"><h3>Recent transactions</h3>${txTable(w.transactions.slice(0,8))}</div>`;
  $('#daily').onclick = async () => {
    const d = await api('/api/wallet/daily-claim', { method: 'POST', body: { idempotencyKey: 'daily-ui-' + new Date().toISOString().slice(0,10) + '-' + me.id } });
    toast(d.duplicate ? 'Daily reward already claimed today' : `+${d.amount} Nido Coins!`); render();
  };
  main.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
}
const txTable = (txs) => txs.length ? `<table><tr><th>When</th><th>Type</th><th>Amount</th><th>Balance</th></tr>
  ${txs.map(t => `<tr><td>${esc(t.created_at)}</td><td>${esc(t.kind)}</td>
  <td style="color:${t.amount>0?'#4ade80':'#fb7185'}">${t.amount>0?'+':''}${t.amount}</td><td>${t.balance_after}</td></tr>`).join('')}</table>`
  : '<p class="muted">No transactions yet.</p>';

async function viewQuests(main) {
  const { quests } = await api('/api/quests');
  main.innerHTML = `<h2>🎯 Quests</h2><div class="grid">${quests.map(q => `<div class="card">
    <div class="muted">${esc(q.category)}</div><h3>${esc(q.title)}</h3><p>${esc(q.description)}</p>
    <div class="progress"><i style="width:${Math.min(100, q.progress/q.target*100)}%"></i></div>
    <p class="muted">${q.progress}/${q.target} · Reward ${q.reward} Nido Coins</p>
    ${q.claimed ? '<button class="btn ghost" disabled>Claimed ✅</button>'
      : q.progress >= q.target ? `<button class="btn" data-claim="${q.id}">Claim ${q.reward} Nido Coins</button>`
      : `<button class="btn ghost" data-progress="${q.id}">Log progress +1</button>`}</div>`).join('')}</div>`;
  main.querySelectorAll('[data-progress]').forEach(b => b.onclick = async () => {
    await api(`/api/quests/${b.dataset.progress}/progress`, { method: 'POST', body: { amount: 1 } }); render(); });
  main.querySelectorAll('[data-claim]').forEach(b => b.onclick = async () => {
    const d = await api(`/api/quests/${b.dataset.claim}/claim`, { method: 'POST', body: {} });
    toast(d.duplicate ? 'Already claimed' : `+${d.amount} Nido Coins!`); render(); });
}

async function viewStore(main) {
  const d = await api('/api/store'); wallet = d.wallet; renderNav();
  const owned = new Map(d.inventory.map(i => [i.product_id, i]));
  main.innerHTML = `<h2>🛍️ Nido Store</h2><div class="card">Balance: ${coins()}</div>
    <div class="grid">${d.products.map(p => { const inv = owned.get(p.id); return `<div class="card">
      <div class="muted">${esc(p.category)} · <span class="rarity-${esc(p.rarity)}">${esc(p.rarity)}</span></div>
      <h3>${esc(p.name)}</h3><p>${esc(p.description)}</p><p><b>${p.price} Nido Coins</b></p>
      ${inv ? `<button class="btn ${inv.equipped?'ghost':''}" data-equip="${p.id}" data-on="${inv.equipped}">${inv.equipped?'Unequip':'Equip'}</button>`
            : `<button class="btn" data-buy="${p.id}">Buy</button>`}</div>`; }).join('')}</div>
    <div class="card"><h3>Purchase history</h3>${d.purchases.length
      ? `<table>${d.purchases.map(p => `<tr><td>${esc(p.created_at)}</td><td>Product #${p.product_id}</td><td>-${p.price} Nido Coins</td></tr>`).join('')}</table>`
      : '<p class="muted">Nothing purchased yet.</p>'}</div>`;
  main.querySelectorAll('[data-buy]').forEach(b => b.onclick = async () => {
    try { await api('/api/store/purchase', { method: 'POST',
      body: { productId: Number(b.dataset.buy), idempotencyKey: 'buy-' + me.id + '-' + b.dataset.buy + '-' + Date.now() } });
      toast('Purchased! 🎉'); render(); } catch (e) { toast(e.message); } });
  main.querySelectorAll('[data-equip]').forEach(b => b.onclick = async () => {
    await api(`/api/store/${b.dataset.equip}/${b.dataset.on === '1' ? 'unequip' : 'equip'}`, { method: 'POST', body: {} }); render(); });
}

async function viewFriends(main) {
  const d = await api('/api/friends');
  const person = (f, actions) => `<div class="card"><div class="row">${avatar(f.user)}
    <div><b>${esc(f.user.username)}</b><div class="muted">${f.user.online ? '🟢 Online' : '⚫ Offline'} · ${esc(f.user.role)}</div></div>
    <span style="margin-left:auto" class="row">${actions}</span></div></div>`;
  main.innerHTML = `<h2>👥 Friends</h2>
    <div class="card"><h3>Find players</h3><div class="row"><input id="searchQ" placeholder="Search username…" style="flex:1">
    <button class="btn" id="searchBtn">Search</button></div><div id="searchResults"></div></div>
    ${d.incoming.length ? `<h3>Incoming requests</h3>${d.incoming.map(f => person(f,
      `<button class="btn small" data-accept="${f.id}">Accept</button><button class="btn small ghost" data-reject="${f.id}">Reject</button>`)).join('')}` : ''}
    <h3>My friends (${d.friends.length})</h3>
    ${d.friends.map(f => person(f, `<button class="btn small" data-chat="${f.user.id}">Chat</button>
      <button class="btn small ghost" data-remove="${f.user.id}">Remove</button>
      <button class="btn small ghost" data-report="${f.user.id}">Report</button>
      <button class="btn small ghost" data-block="${f.user.id}">Block</button>`)).join('') || '<p class="muted">No friends yet — search above.</p>'}
    ${d.outgoing.length ? `<h3>Sent requests</h3>${d.outgoing.map(f => person(f, '<span class="muted">Pending…</span>')).join('')}` : ''}`;
  $('#searchBtn').onclick = async () => {
    const { users } = await api('/api/users/search?q=' + encodeURIComponent($('#searchQ').value));
    $('#searchResults').innerHTML = users.map(u => `<div class="row" style="margin:8px 0">${avatar(u)}
      <b>${esc(u.username)}</b><span class="muted">${u.online?'🟢':'⚫'}</span>
      <button class="btn small" data-add="${u.id}" style="margin-left:auto">Add friend</button></div>`).join('')
      || '<p class="muted">No players found.</p>';
    $('#searchResults').querySelectorAll('[data-add]').forEach(b => b.onclick = async () => {
      try { await api('/api/friends/request', { method: 'POST', body: { userId: Number(b.dataset.add) } });
        toast('Friend request sent'); render(); } catch (e) { toast(e.message); } });
  };
  const wire = (sel, fn) => main.querySelectorAll(sel).forEach(b => b.onclick = () => fn(b));
  wire('[data-accept]', async b => { await api(`/api/friends/${b.dataset.accept}/accept`, { method: 'POST', body: {} }); render(); });
  wire('[data-reject]', async b => { await api(`/api/friends/${b.dataset.reject}/reject`, { method: 'POST', body: {} }); render(); });
  wire('[data-remove]', async b => { await api(`/api/friends/${b.dataset.remove}`, { method: 'DELETE' }); render(); });
  wire('[data-block]', async b => { await api(`/api/users/${b.dataset.block}/block`, { method: 'POST', body: {} }); toast('Blocked'); render(); });
  wire('[data-report]', async b => { const reason = prompt('Why are you reporting this user?');
    if (reason) { await api(`/api/users/${b.dataset.report}/report`, { method: 'POST', body: { reason } }); toast('Report sent to moderators'); } });
  wire('[data-chat]', b => { sessionStorage.setItem('ns_chat_user', b.dataset.chat); go('chat'); });
}

let activeConv = null;
async function viewChat(main) {
  const { conversations } = await api('/api/conversations');
  const wantedUser = sessionStorage.getItem('ns_chat_user');
  if (wantedUser) {
    sessionStorage.removeItem('ns_chat_user');
    const { conversation } = await api('/api/conversations', { method: 'POST', body: { userId: Number(wantedUser) } });
    activeConv = conversation.id;
    return viewChat(main);
  }
  let messages = [], other = null;
  if (activeConv) {
    const d = await api(`/api/conversations/${activeConv}/messages`);
    messages = d.messages;
    other = conversations.find(c => c.id === activeConv)?.other;
    await api(`/api/conversations/${activeConv}/read`, { method: 'POST', body: {} });
  }
  main.innerHTML = `<h2>💬 Messages</h2><div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">
    <div>${conversations.map(c => `<div class="card" style="cursor:pointer" data-conv="${c.id}">
      <div class="row">${avatar(c.other)}<div><b>${esc(c.other.username)}</b>
      <div class="muted">${esc((c.last_body || 'Say hi 👋').slice(0, 42))}</div></div>
      ${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</div></div>`).join('')
      || '<div class="card muted">No conversations yet. Add a friend, then tap Chat.</div>'}</div>
    <div class="card">${activeConv ? `<h3>${esc(other?.username || 'Chat')}</h3>
      <div class="chatlog" id="chatlog">${messages.map(m => `<div class="msg ${m.sender_id===me.id?'mine':''}">
        ${esc(m.body)}${m.image_url?`<br><img src="${esc(m.image_url)}" style="max-width:220px;border-radius:10px">`:''}
        <small>${esc(m.created_at)}${m.sender_id===me.id ? (m.read_at ? ' · ✓✓ read' : ' · ✓ sent') : ''}</small>
        ${m.sender_id!==me.id?`<button class="btn small ghost" data-msgreport="${m.id}">Report</button>`:''}</div>`).join('')}</div>
      <form id="sendForm" class="row" style="margin-top:10px"><input name="body" placeholder="Message… 😀" style="flex:1" required maxlength="2000">
      <button class="btn">Send</button></form>`
      : '<p class="muted">Pick a conversation.</p>'}</div></div>`;
  const log = $('#chatlog'); if (log) log.scrollTop = log.scrollHeight;
  main.querySelectorAll('[data-conv]').forEach(c => c.onclick = () => { activeConv = Number(c.dataset.conv); render(); });
  main.querySelectorAll('[data-msgreport]').forEach(b => b.onclick = async () => {
    const reason = prompt('Why report this message?');
    if (reason) { await api(`/api/messages/${b.dataset.msgreport}/report`, { method: 'POST', body: { reason } }); toast('Reported'); } });
  const form = $('#sendForm');
  if (form) form.onsubmit = async (e) => {
    e.preventDefault();
    await api(`/api/conversations/${activeConv}/messages`, { method: 'POST', body: { body: new FormData(form).get('body') } });
    render();
  };
  chatTimer = setInterval(() => { if (currentView === 'chat' && !document.hidden) render(); }, 5000); // polling fallback
}

async function submitScore(game, score) {
  try {
    const d = await api('/api/games/score', { method: 'POST', body: { game, score } });
    toast(`Score ${Math.floor(score)} — +${d.reward} Nido Coins 🎉`);
    const w = await api('/api/wallet'); wallet = w.wallet; renderNav();
    return d;
  } catch (e) { toast(e.message); }
}
async function viewGames(main) {
  main.innerHTML = `<h2>🎮 Mini-Games</h2><p class="muted">Rewards are capped server-side (max 300 Nido Coins/day from games) with cooldowns.</p>
  <div class="grid">
    <div class="card"><h3>👆 Clicker</h3><p class="muted">Click as fast as you can for 10 seconds.</p>
      <button class="btn bigbtn" id="clickerBtn">START</button><p id="clickerInfo"></p></div>
    <div class="card"><h3>⚡ Reaction</h3><p class="muted">Tap when it turns green.</p>
      <button class="btn bigbtn ghost" id="reactionBtn">START</button><p id="reactionInfo"></p></div>
    <div class="card"><h3>🧠 Memory Match</h3><p class="muted">Match all 4 pairs.</p><div id="memoryBoard" class="grid" style="grid-template-columns:repeat(4,1fr)"></div>
      <button class="btn" id="memoryStart">Start</button><p id="memoryInfo"></p></div>
    <div class="card"><h3>🔢 Number Guessing</h3><p class="muted">Guess 1–100. Fewer tries = more points.</p>
      <div class="row"><input id="guessInput" type="number" min="1" max="100" style="flex:1"><button class="btn" id="guessBtn">Guess</button></div><p id="guessInfo"></p></div>
    <div class="card"><h3>❓ Trivia</h3><p>Which game studio made Minecraft?</p>
      ${['Mojang','Valve','Nintendo','Epic'].map(a => `<button class="btn ghost" data-trivia="${a}" style="margin:3px">${a}</button>`).join('')}<p id="triviaInfo"></p></div>
    <div class="card"><h3>🎡 Daily Spin</h3><div class="spinwheel" id="wheel">🎡</div>
      <button class="btn" id="spinBtn" style="width:100%">Spin (once a day)</button><p id="spinInfo"></p></div>
    <div class="card"><h3>✊ Rock Paper Scissors</h3><p class="muted">Best of 5 vs the Nido Bot.</p>
      ${['✊','✋','✌️'].map((e,i) => `<button class="btn ghost bigbtn" style="width:auto;font-size:30px" data-rps="${i}">${e}</button>`).join(' ')}<p id="rpsInfo"></p></div>
    <div class="card"><h3>🕹️ Nido Arcade</h3><p class="muted">Dodge for 15s: move with ← → or tap sides.</p>
      <canvas id="arcade" width="260" height="180" style="background:#150b31;border-radius:14px;width:100%"></canvas>
      <button class="btn" id="arcadeStart">Start</button><p id="arcadeInfo"></p></div>
  </div>`;
  // Clicker
  let clicks = 0, clicking = false;
  $('#clickerBtn').onclick = () => {
    if (!clicking) { clicking = true; clicks = 0; $('#clickerBtn').textContent = 'CLICK! 10';
      let t = 10; const iv = setInterval(() => { t--; $('#clickerBtn').textContent = 'CLICK! ' + t;
        if (t <= 0) { clearInterval(iv); clicking = false; $('#clickerBtn').textContent = 'START';
          $('#clickerInfo').textContent = clicks + ' clicks'; submitScore('clicker', clicks); } }, 1000);
    } else { clicks++; $('#clickerInfo').textContent = clicks + ' clicks'; }
  };
  // Reaction
  let reactState = 'idle', reactStart = 0, reactTimer;
  $('#reactionBtn').onclick = () => {
    const btn = $('#reactionBtn');
    if (reactState === 'idle') { reactState = 'wait'; btn.textContent = 'Wait for green…'; btn.style.background = '#7f1d1d';
      reactTimer = setTimeout(() => { reactState = 'go'; reactStart = performance.now();
        btn.textContent = 'TAP!'; btn.style.background = '#16a34a'; }, 900 + Math.random() * 2200); }
    else if (reactState === 'wait') { clearTimeout(reactTimer); reactState = 'idle';
      btn.textContent = 'Too soon! START'; btn.style.background = ''; }
    else { const ms = Math.round(performance.now() - reactStart); reactState = 'idle';
      btn.textContent = 'START'; btn.style.background = '';
      $('#reactionInfo').textContent = ms + ' ms';
      submitScore('reaction', Math.max(0, 1000 - ms)); }
  };
  // Memory
  $('#memoryStart').onclick = () => {
    const faces = ['🎮','🚀','💎','🔥','🎮','🚀','💎','🔥'].sort(() => Math.random() - .5);
    let open = [], matched = 0, moves = 0;
    $('#memoryBoard').innerHTML = faces.map((f, i) => `<button class="btn ghost" data-mem="${i}" style="font-size:24px">?</button>`).join('');
    $('#memoryBoard').querySelectorAll('[data-mem]').forEach(b => b.onclick = () => {
      const i = Number(b.dataset.mem);
      if (b.textContent !== '?' || open.length === 2) return;
      b.textContent = faces[i]; open.push(b);
      if (open.length === 2) { moves++;
        if (faces[Number(open[0].dataset.mem)] === faces[Number(open[1].dataset.mem)]) {
          matched++; open = [];
          if (matched === 4) { $('#memoryInfo').textContent = `Done in ${moves} moves`;
            submitScore('memory', Math.max(10, 100 - (moves - 4) * 10)); }
        } else { const pair = open; open = []; setTimeout(() => pair.forEach(x => x.textContent = '?'), 650); } }
    });
  };
  // Guessing
  let secret = 1 + Math.floor(Math.random() * 100), tries = 0;
  $('#guessBtn').onclick = () => {
    const g = Number($('#guessInput').value); if (!g) return; tries++;
    if (g === secret) { $('#guessInfo').textContent = `🎉 Correct in ${tries} tries!`;
      submitScore('guessing', Math.max(10, 110 - tries * 10));
      secret = 1 + Math.floor(Math.random() * 100); tries = 0; }
    else $('#guessInfo').textContent = g < secret ? '⬆️ Higher' : '⬇️ Lower';
  };
  // Trivia
  main.querySelectorAll('[data-trivia]').forEach(b => b.onclick = () => {
    const ok = b.dataset.trivia === 'Mojang';
    $('#triviaInfo').textContent = ok ? '✅ Correct!' : '❌ It was Mojang.';
    submitScore('trivia', ok ? 100 : 10);
  });
  // Spin (server decides prize, once/day)
  $('#spinBtn').onclick = async () => {
    $('#wheel').style.transform = `rotate(${720 + Math.random() * 360}deg)`;
    const d = await api('/api/games/spin', { method: 'POST', body: {} });
    $('#spinInfo').textContent = d.duplicate ? `Already spun today (won ${d.prize} Nido Coins)` : `🎉 You won ${d.prize} Nido Coins!`;
    const w = await api('/api/wallet'); wallet = w.wallet; renderNav();
  };
  // RPS best of 5
  let rpsWins = 0, rpsRounds = 0;
  main.querySelectorAll('[data-rps]').forEach(b => b.onclick = () => {
    const mine = Number(b.dataset.rps), bot = Math.floor(Math.random() * 3);
    const names = ['✊','✋','✌️'];
    if (mine !== bot && (mine - bot + 3) % 3 === 1) rpsWins++;
    rpsRounds++;
    $('#rpsInfo').textContent = `You ${names[mine]} vs Bot ${names[bot]} — wins ${rpsWins}/${rpsRounds}`;
    if (rpsRounds === 5) { submitScore('rps', rpsWins * 2); rpsWins = 0; rpsRounds = 0; }
  });
  // Arcade dodge
  $('#arcadeStart').onclick = () => {
    const cv = $('#arcade'), ctx = cv.getContext('2d');
    let x = 120, score = 0, alive = true;
    const rocks = Array.from({ length: 5 }, () => ({ x: Math.random() * 240, y: Math.random() * -180, s: 2 + Math.random() * 3 }));
    const move = (dir) => x = Math.max(0, Math.min(240, x + dir * 22));
    const key = (e) => { if (e.key === 'ArrowLeft') move(-1); if (e.key === 'ArrowRight') move(1); };
    document.addEventListener('keydown', key);
    cv.onclick = (e) => move(e.offsetX < cv.clientWidth / 2 ? -1 : 1);
    const t0 = Date.now();
    (function frame() {
      if (!alive) return;
      ctx.clearRect(0, 0, 260, 180); ctx.font = '22px serif'; ctx.fillText('🚀', x, 168);
      for (const r of rocks) { r.y += r.s; if (r.y > 185) { r.y = -20; r.x = Math.random() * 240; score += 10; }
        ctx.fillText('☄️', r.x, r.y);
        if (Math.abs(r.x - x) < 20 && r.y > 140 && r.y < 175) alive = false; }
      $('#arcadeInfo').textContent = 'Score ' + score;
      if (!alive || Date.now() - t0 > 15000) { document.removeEventListener('keydown', key);
        $('#arcadeInfo').textContent = 'Final score ' + score; submitScore('arcade', score); return; }
      requestAnimationFrame(frame);
    })();
  };
}

async function viewNotifications(main) {
  const d = await api('/api/notifications');
  unread = d.unread; renderNav();
  main.innerHTML = `<h2>🔔 Notifications</h2>
    <button class="btn ghost" id="readAll">Mark all read</button>
    <div style="height:12px"></div>
    ${d.notifications.map(n => `<div class="card" style="${n.read_at?'opacity:.65':''}">
      <b>${esc(n.title)}</b><p class="muted">${esc(n.body)} · ${esc(n.created_at)}</p>
      ${n.read_at ? '' : `<button class="btn small" data-read="${n.id}">Mark read</button>`}</div>`).join('')
      || '<div class="card muted">Nothing yet.</div>'}`;
  $('#readAll').onclick = async () => { await api('/api/notifications/read-all', { method: 'POST', body: {} }); unread = 0; render(); };
  main.querySelectorAll('[data-read]').forEach(b => b.onclick = async () => {
    await api(`/api/notifications/${b.dataset.read}/read`, { method: 'POST', body: {} }); render(); });
}

async function viewProfile(main) {
  const [d, sessions] = await Promise.all([api('/api/me'), api('/api/auth/sessions')]);
  me = { ...me, ...d.user }; wallet = d.wallet; renderNav();
  main.innerHTML = `<h2>👤 Profile & Settings</h2>
    <div class="card"><div class="row">${avatar(me, 72)}<div><h3>${esc(me.username)}</h3>
      <div class="muted">${esc(me.email)} · ${esc(me.role)} · member since ${esc(me.createdAt)}</div>${coins()}</div></div>
      <form id="profileForm"><label>Bio<textarea name="bio" maxlength="300">${esc(me.bio || '')}</textarea></label>
      <label>Avatar color (hue 0–359)<input name="avatarHue" type="number" min="0" max="359" value="${me.avatarHue}"></label>
      <button class="btn">Save profile</button></form></div>
    <div class="card"><h3>🔐 Security</h3>
      <p class="muted">Remember me is on: you stay logged in on this device until you log out. Sessions can be revoked anytime.</p>
      <table><tr><th>Device</th><th>Started</th><th>Last used</th><th></th></tr>
      ${sessions.sessions.map(s => `<tr><td>${esc((s.user_agent || 'Unknown').slice(0, 48))}${s.current?' (this device)':''}</td>
        <td>${esc(s.created_at)}</td><td>${esc(s.last_used_at || '')}</td>
        <td>${s.current?'':`<button class="btn small ghost" data-revoke="${s.id}">Revoke</button>`}</td></tr>`).join('')}</table>
      <form id="pwForm" style="margin-top:14px"><label>Current password<input name="currentPassword" type="password" required></label>
      <label>New password<input name="newPassword" type="password" required minlength="8"></label>
      <button class="btn ghost">Change password (logs out everywhere)</button></form>
      <div class="row" style="margin-top:16px"><button class="btn" id="logout">Log out</button>
      <button class="btn danger" id="logoutAll">Log out of all devices</button></div></div>
    <div class="card" style="border:1px solid #ff4d6d"><h3>⚠️ Danger zone</h3>
      <p class="muted">Delete your account forever: profile, Nido Coins, friends, chats and items are removed. This cannot be undone.</p>
      <button class="btn danger" id="deleteAccountBtn">🗑️ Delete account</button>
      <form id="deleteAccountForm" style="display:none;margin-top:14px">
        <p><b>Are you sure?</b> This is permanent.</p>
        ${me.hasPassword === false
          ? '<label>Type DELETE to confirm<input name="confirmText" autocomplete="off" placeholder="DELETE" required></label>'
          : '<label>Your password<input name="password" type="password" autocomplete="current-password" required></label>'}
        <div class="row"><button class="btn danger">Yes, delete forever</button>
        <button class="btn ghost" type="button" id="deleteCancel">Cancel</button></div>
      </form></div>`;
  $('#profileForm').onsubmit = async (e) => { e.preventDefault(); const fd = new FormData(e.target);
    const r = await api('/api/me', { method: 'PATCH', body: { bio: fd.get('bio'), avatarHue: Number(fd.get('avatarHue')) } });
    me = { ...me, ...r.user }; toast('Profile saved'); render(); };
  $('#pwForm').onsubmit = async (e) => { e.preventDefault(); const fd = new FormData(e.target);
    try { await api('/api/me/change-password', { method: 'POST',
      body: { currentPassword: fd.get('currentPassword'), newPassword: fd.get('newPassword') } });
      accessToken = null; me = null; gateAnswered = false; toast('Password changed — log in again'); render(); }
    catch (err) { toast(err.message); } };
  main.querySelectorAll('[data-revoke]').forEach(b => b.onclick = async () => {
    await api(`/api/auth/sessions/${b.dataset.revoke}`, { method: 'DELETE' }); render(); });
  const doLogout = async (all) => {
    await api('/api/auth/' + (all ? 'logout-all' : 'logout'), { method: 'POST', body: {} });
    accessToken = null; me = null; wallet = null; unread = 0; activeConv = null; gateAnswered = false;
    if (ws) ws.close();
    go('home');
  };
  $('#logout').onclick = () => doLogout(false);
  $('#logoutAll').onclick = () => doLogout(true);
  $('#deleteAccountBtn').onclick = () => { $('#deleteAccountForm').style.display = 'block'; };
  $('#deleteCancel').onclick = () => { $('#deleteAccountForm').style.display = 'none'; };
  $('#deleteAccountForm').onsubmit = async (e) => { e.preventDefault(); const fd = new FormData(e.target);
    try {
      await api('/api/me', { method: 'DELETE', body: me.hasPassword === false
        ? { confirmText: fd.get('confirmText') } : { password: fd.get('password') } });
      accessToken = null; me = null; wallet = null; unread = 0; activeConv = null; gateAnswered = false;
      if (ws) ws.close();
      toast('Account deleted');
      go('home');
    } catch (err) { toast(err.message); } };
}

async function viewAdmin(main) {
  if (!isStaff()) { main.innerHTML = '<div class="card"><h2>🛡️ Admin</h2><p class="muted">Staff only. Your role: ' + esc(me.role) + '</p></div>'; return; }
  const [ov, users, quests, products, reports, audit, accessReqs] = await Promise.all([
    api('/api/admin/overview'), api('/api/admin/users?limit=50'), api('/api/admin/quests'),
    api('/api/admin/products'), api('/api/admin/reports').catch(() => ({ reports: [] })),
    api('/api/admin/audit').catch(() => ({ logs: [] })),
    api('/api/admin/access-requests').catch(() => ({ requests: [] }))]);
  main.innerHTML = `<h2>🛡️ Nido Admin Panel <span class="muted">(${esc(me.role)})</span></h2>
    <div class="grid">
      ${[['👥 Users', ov.users], ['🚫 Banned', ov.banned], ['💬 Messages', ov.messages],
         ['🤝 Friendships', ov.friendships], ['🪙 Coins in circulation', ov.coinsInCirculation],
         ['🚩 Open reports', ov.openReports], ['🛍️ Purchases', ov.purchases]]
        .map(([k, v]) => `<div class="card"><div class="muted">${k}</div><div class="coins">${v}</div></div>`).join('')}
    </div>
    <div class="card"><h3>Coin ledger by type</h3><table>${ov.ledgerByKind.map(r =>
      `<tr><td>${esc(r.kind)}</td><td>${r.n} tx</td><td>${r.total} Nido Coins</td></tr>`).join('')}</table></div>
    <div class="card"><h3>👥 User management</h3>
      <div class="row"><input id="adminSearch" placeholder="Search username/email" style="flex:1">
      <button class="btn" id="adminSearchBtn">Search</button></div>
      <div style="overflow:auto"><table><tr><th>User</th><th>Role</th><th>Balance</th><th>Status</th><th>Actions</th></tr>
      ${users.users.map(u => `<tr><td><b>${esc(u.username)}</b><br><span class="muted">${esc(u.email)}</span></td>
        <td><select data-role="${u.id}" style="width:auto;margin:0">${['OWNER','HEAD_ADMIN','ADMIN','MODERATOR','SUPPORT','USER']
          .map(r => `<option ${r===u.role?'selected':''}>${r}</option>`).join('')}</select></td>
        <td>${u.balance} Nido Coins</td><td>${u.banned ? '🚫 Banned' : '✅ Active'}</td>
        <td><div class="row"><button class="btn small" data-give="${u.id}">Give coins</button>
        ${u.banned ? `<button class="btn small ghost" data-unban="${u.id}">Unban</button>`
                   : `<button class="btn small danger" data-ban="${u.id}">Ban</button>`}</div></td></tr>`).join('')}
      </table></div>
      <button class="btn ghost" id="giveAll" style="margin-top:10px">🎁 Giveaway to ALL users</button></div>
    <div class="card"><h3>🛡️ Admin access requests</h3>
      ${accessReqs.requests.length ? `<table>${accessReqs.requests.map(r =>
        `<tr><td><b>${esc(r.username)}</b><br><span class="muted">${esc(r.email)} · now ${esc(r.current_role)}</span></td>
         <td>${esc(r.message || '')}</td><td>${esc(r.status)}${r.granted_role ? ' → ' + esc(r.granted_role) : ''}</td>
         <td>${r.status === 'pending' ? `<div class="row">
           <button class="btn small" data-access-approve="${r.id}">Approve as ADMIN</button>
           <button class="btn small ghost" data-access-reject="${r.id}">Reject</button></div>` : ''}</td></tr>`).join('')}</table>`
        : '<p class="muted">No requests (Head Admin+ can review them).</p>'}</div>
    <div class="card"><h3>📣 Announcement</h3><form id="announceForm">
      <label>Title<input name="title" required maxlength="160"></label>
      <label>Message<textarea name="body" maxlength="1000"></textarea></label>
      <button class="btn">Send to everyone</button></form></div>
    <div class="card"><h3>🎯 Quest editor</h3>
      <table>${quests.quests.map(q => `<tr><td>${esc(q.title)}</td><td>${esc(q.category)}</td>
        <td>${q.target} → ${q.reward} Nido Coins</td><td>${q.active?'✅':'⏸️'}</td>
        <td><div class="row"><button class="btn small ghost" data-questtoggle="${q.id}" data-on="${q.active}">${q.active?'Disable':'Enable'}</button>
        <button class="btn small danger" data-questdel="${q.id}">Delete</button></div></td></tr>`).join('')}</table>
      <form id="questForm"><div class="row"><input name="title" placeholder="Quest title" required style="flex:2">
      <input name="category" placeholder="daily" style="flex:1"><input name="target" type="number" placeholder="Target" required style="flex:1">
      <input name="reward" type="number" placeholder="Reward (Nido Coins)" required style="flex:1">
      <button class="btn">Create quest</button></div></form></div>
    <div class="card"><h3>🛍️ Store products</h3>
      <table>${products.products.map(p => `<tr><td>${esc(p.name)}</td><td>${esc(p.category)}</td><td>${p.price} Nido Coins</td>
        <td>${p.active?'✅':'⏸️'}</td><td><button class="btn small ghost" data-prodtoggle="${p.id}" data-on="${p.active}">${p.active?'Disable':'Enable'}</button></td></tr>`).join('')}</table>
      <form id="productForm"><div class="row"><input name="name" placeholder="Product name" required style="flex:2">
      <input name="category" placeholder="badge" style="flex:1"><input name="price" type="number" placeholder="Price (Nido Coins)" required style="flex:1">
      <button class="btn">Create product</button></div></form></div>
    <div class="card"><h3>🚩 Reports</h3>${reports.reports.length ? `<table>${reports.reports.map(r =>
      `<tr><td>${esc(r.reporter)} → ${esc(r.reported || '?')}</td><td>${esc(r.reason)}</td><td>${esc(r.status)}</td>
       <td>${r.status==='open' ? `<button class="btn small" data-resolve="${r.id}">Resolve</button>
       <button class="btn small ghost" data-dismiss="${r.id}">Dismiss</button>` : ''}</td></tr>`).join('')}</table>`
      : '<p class="muted">No reports (or your role cannot view them).</p>'}</div>
    <div class="card"><h3>📜 Activity / audit log</h3>${audit.logs.length ? `<table>${audit.logs.slice(0, 40).map(l =>
      `<tr><td>${esc(l.created_at)}</td><td>${esc(l.actor || 'system')}</td><td>${esc(l.action)}</td><td>${esc(l.target || '')}</td></tr>`).join('')}</table>`
      : '<p class="muted">Admins only.</p>'}</div>
    <div class="card"><h3>⚙️ App settings</h3><form id="settingsForm">
      <label>App name<input name="app_name"></label>
      <label>Welcome bonus <input name="welcome_bonus" type="number"></label>
      <label>Daily reward <input name="daily_reward" type="number"></label>
      <button class="btn">Save settings</button><p class="muted">Head Admin+ only; server enforces this.</p></form></div>`;
  const act = async (fn) => { try { await fn(); render(); } catch (e) { toast(e.message); } };
  $('#adminSearchBtn').onclick = async () => {
    const d = await api('/api/admin/users?q=' + encodeURIComponent($('#adminSearch').value));
    toast(d.users.length + ' user(s) found — reload panel filtered view coming from search: ' +
      d.users.map(u => u.username).join(', '));
  };
  main.querySelectorAll('[data-role]').forEach(s => s.onchange = () =>
    act(() => api(`/api/admin/users/${s.dataset.role}/role`, { method: 'PATCH', body: { role: s.value } })));
  main.querySelectorAll('[data-ban]').forEach(b => b.onclick = () => {
    const reason = prompt('Ban reason?') || 'moderation';
    act(() => api(`/api/admin/users/${b.dataset.ban}/ban`, { method: 'POST', body: { reason } })); });
  main.querySelectorAll('[data-unban]').forEach(b => b.onclick = () =>
    act(() => api(`/api/admin/users/${b.dataset.unban}/unban`, { method: 'POST', body: {} })));
  const giveCoins = (body) => {
    const amount = Number(prompt('How many Nido Coins? (negative to deduct)'));
    if (!amount) return;
    act(() => api('/api/admin/coins/give', { method: 'POST',
      body: { ...body, amount, reason: prompt('Reason / giveaway name?') || 'Admin giveaway',
        idempotencyKey: 'give-' + Date.now() + '-' + Math.random().toString(36).slice(2) } }));
  };
  main.querySelectorAll('[data-give]').forEach(b => b.onclick = () => giveCoins({ userId: Number(b.dataset.give) }));
  $('#giveAll').onclick = () => giveCoins({ all: true });
  $('#announceForm').onsubmit = (e) => { e.preventDefault(); const fd = new FormData(e.target);
    act(() => api('/api/admin/announcements', { method: 'POST', body: { title: fd.get('title'), body: fd.get('body') } })); };
  $('#questForm').onsubmit = (e) => { e.preventDefault(); const fd = new FormData(e.target);
    act(() => api('/api/admin/quests', { method: 'POST', body: { title: fd.get('title'), category: fd.get('category') || 'daily',
      target: Number(fd.get('target')), reward: Number(fd.get('reward')) } })); };
  main.querySelectorAll('[data-questtoggle]').forEach(b => b.onclick = () =>
    act(() => api(`/api/admin/quests/${b.dataset.questtoggle}`, { method: 'PATCH', body: { active: b.dataset.on !== '1' } })));
  main.querySelectorAll('[data-questdel]').forEach(b => b.onclick = () =>
    act(() => api(`/api/admin/quests/${b.dataset.questdel}`, { method: 'DELETE' })));
  $('#productForm').onsubmit = (e) => { e.preventDefault(); const fd = new FormData(e.target);
    act(() => api('/api/admin/products', { method: 'POST', body: { name: fd.get('name'),
      category: fd.get('category') || 'badge', price: Number(fd.get('price')) } })); };
  main.querySelectorAll('[data-prodtoggle]').forEach(b => b.onclick = () =>
    act(() => api(`/api/admin/products/${b.dataset.prodtoggle}`, { method: 'PATCH', body: { active: b.dataset.on !== '1' } })));
  main.querySelectorAll('[data-access-approve]').forEach(b => b.onclick = () =>
    act(() => api(`/api/admin/access-requests/${b.dataset.accessApprove}/review`,
      { method: 'POST', body: { decision: 'approve', role: 'ADMIN' } })));
  main.querySelectorAll('[data-access-reject]').forEach(b => b.onclick = () =>
    act(() => api(`/api/admin/access-requests/${b.dataset.accessReject}/review`,
      { method: 'POST', body: { decision: 'reject' } })));
  main.querySelectorAll('[data-resolve]').forEach(b => b.onclick = () =>
    act(() => api(`/api/admin/reports/${b.dataset.resolve}/resolve`, { method: 'POST', body: { status: 'resolved' } })));
  main.querySelectorAll('[data-dismiss]').forEach(b => b.onclick = () =>
    act(() => api(`/api/admin/reports/${b.dataset.dismiss}/resolve`, { method: 'POST', body: { status: 'dismissed' } })));
  $('#settingsForm').onsubmit = (e) => { e.preventDefault(); const fd = new FormData(e.target);
    const body = {}; for (const k of ['app_name', 'welcome_bonus', 'daily_reward'])
      if (fd.get(k)) body[k] = fd.get(k);
    act(() => api('/api/admin/settings', { method: 'PATCH', body })); };
}

// ---- Boot: splash -> restore session (persistent login) -> app ----
(async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (!navigator.onLine) $('#offline').hidden = false;
  const path = location.pathname.slice(1);
  if (['quests','store','friends','chat','games','notifications','profile','admin'].includes(path)) currentView = path;
  const restored = await refreshSession();
  if (restored) {
    connectWs();
    try { const d = await api('/api/me'); me = d.user; unread = d.unreadNotifications; wallet = d.wallet; } catch {}
    setInterval(() => { if (me) api('/api/me/heartbeat', { method: 'POST', body: {} }).catch(() => {}); }, 45000);
  }
  setTimeout(() => { $('#splash').remove(); $('#app').hidden = false; render(); }, 650);
})();
