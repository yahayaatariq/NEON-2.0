# 🎮 NeonSquad 2.0 — Enter the Neon World

A premium dark neon-purple / electric-blue **gaming social application** (Discord-style):
friends, real-time private chat, quests, a Neon Coins economy with an immutable ledger,
a cosmetic store + inventory, 8 mini-games, notifications, and a full staff Admin Panel.

It is built as **one shared app core** with native shells per platform:

| Platform | Shell | Store |
|---|---|---|
| Android phone/tablet | Capacitor (`capacitor.config.json`) | Google Play |
| iPhone / iPad | Capacitor (same config) | Apple App Store |
| Windows | Tauri (`src-tauri/`) | Microsoft Store |
| macOS | Tauri (same config) | Mac App Store / direct DMG |

The backend is a zero-dependency Node.js API + SQLite database. The app UI is an
app-style SPA (splash screen, bottom navigation on mobile, sidebar on desktop,
offline app-shell cache) — it is **not** a marketing website, and every button is
wired to the real backend. There are no mock transactions and no hardcoded admin password.

> **Honest status:** the shared app + backend are complete and tested on Linux.
> Native Android/iOS/Windows/macOS binaries were **not** produced in this environment
> (no Android SDK/JDK, Xcode, Windows, or Rust toolchain here) — the project configs
> for all four are included, and the exact build/signing steps are below. Do not claim
> a platform build exists until it has been generated and tested on that platform.

## مکمل خلاصہ — اردو میں (Yahyaa کے لیے)

یہ NeonSquad 2.0 ہے: ایک گیمنگ سوشل ایپ، ویب سائٹ نہیں۔ اس کا مقصد ہے کہ یہ
Android (Play Store)، iPhone/iPad (App Store)، Windows (Microsoft Store) اور
macOS پر ڈاؤن لوڈ ہو سکے۔ اس وقت مکمل سورس کوڈ، بیک اینڈ اور ڈیٹا بیس تیار ہیں
اور **16 میں سے 16 ٹیسٹ پاس** ہیں۔ اسٹور والی حتمی فائلیں ابھی نہیں بنیں، کیونکہ
ان کے لیے ہر پلیٹ فارم کے اپنے ٹولز اور Yahyaa کے اپنے ڈویلپر اکاؤنٹس درکار ہیں۔

### ایپ میں کیا کیا ہے

- **لاگ اِن اور ”Are you admin؟“ اسکرین:** لاگ اِن کے بعد پہلی اسکرین پر سوال آتا ہے۔
  **”No, I am not admin“** دبانے سے عام ایپ کھلتی ہے۔ **”Yes, I am an admin“**
  دبانے سے سرور اکاؤنٹ کا اصل کردار چیک کرتا ہے؛ صرف اصل ایڈمن کو ایڈمن پینل
  ملتا ہے۔ عام صارف ایڈمن بننے کی درخواست بھیج سکتا ہے اور مالک اسے منظور کر کے
  ایڈمن بنا سکتا ہے۔
- **کوئی خفیہ ایڈمن کوڈ نہیں:** ایپ میں کوئی مشترکہ ایڈمن پاس ورڈ/کوڈ نہیں رکھا گیا،
  کیونکہ جو بھی وہ کوڈ جان لے وہ ایڈمن بن جائے گا۔ ایڈمن صرف سرور پر موجود کردار
  سے بنتا ہے۔
- **Google / Gmail سے لاگ اِن:** لاگ اِن اسکرین پر ”Continue with Google“ کا بٹن ہے۔
  مالک کی ای میل `yahyaatariq2030@gmail.com` ہے؛ اسی Gmail سے تصدیق شدہ Google
  لاگ اِن کرنے پر اکاؤنٹ **OWNER** بنے گا اور ایڈمن پینل سے دوسروں کو ایڈمن بنا سکے گا۔
  یہ ای میل ڈیپلائمنٹ سیٹنگ `NEONSQUAD_OWNER_EMAILS` میں رکھی گئی ہے، ایپ کے کوڈ میں نہیں۔
  لائیو Google لاگ اِن کے لیے Yahyaa کو اپنے Google Cloud میں OAuth سیٹنگ بنانی ہوگی
  (مراحل نیچے ”Google sign-in setup“ میں ہیں)؛ خفیہ معلومات صرف ہوسٹ کی سیٹنگ میں
  ڈالیں، کوڈ یا چیٹ میں نہیں۔
- **ایڈمن پینل (`/admin`):** OWNER، HEAD_ADMIN، ADMIN، MODERATOR اور SUPPORT کردار؛
  صارفین کی تلاش، کردار بدلنا، بین/ان بین، Neon Coins دینا، کوئسٹ بنانا، اسٹور
  چلانا، رپورٹس، اعلانات، چیٹ نگرانی اور سرگرمی کا ریکارڈ۔ ہر ایڈمن عمل سرور پر چیک ہوتا ہے۔
- **Neon Coins:** اصل ڈیٹا بیس والا بٹوہ، خوش آمدید بونس، روزانہ انعام، مکمل لین دین
  کی تاریخ، اور ڈپلیکیٹ انعام کی روک تھام۔
- **کوئسٹ، Neon Store اور انوینٹری:** کوئسٹ مکمل کر کے انعام، کاسمیٹک چیزیں خریدنا،
  پہننا/اتارنا اور خریداری کی تاریخ۔
- **دوست اور چیٹ:** دوست تلاش کرنا، درخواستیں، آن لائن حیثیت، نجی ریئل ٹائم چیٹ،
  اَن ریڈ گنتی، ریڈ رسیدیں، بلاک اور رپورٹ۔
- **8 منی گیمز:** کلکر، ری ایکشن، میموری، نمبر گیسنگ، ٹریویا، روزانہ اسپن،
  راک پیپر سیزرز اور آرکیڈ؛ انعام سرور کی حد اور کول ڈاؤن کے ساتھ ملتا ہے۔
- **نوٹیفکیشن اور آف لائن:** ایپ کے اندر نوٹیفکیشن، آف لائن اسکرین کیش اور آف لائن بینر۔
  سکے، خریداری اور انعام ہمیشہ سرور سے تصدیق ہوتے ہیں، آف لائن نہیں۔
- **ڈیزائن:** گہرا نیون جامنی/بجلی نیلا گیمنگ ڈیزائن، کسٹم آئیکن، اسپلش اسکرین،
  موبائل پر نیچے نیویگیشن اور ڈیسک ٹاپ پر سائیڈ بار۔

### آن لائن لگانا (ڈیپلائمنٹ)

تفصیلی آسان گائیڈ **[DEPLOY.md](DEPLOY.md)** میں ہے۔ خلاصہ یہ ہے:

1. Yahyaa اپنا ہوسٹنگ اکاؤنٹ بنائے — **Render تجویز کردہ ہے** (`render.yaml` تیار ہے؛
   `fly.toml` اور `Dockerfile` بھی موجود ہیں)۔ ڈیٹا محفوظ رکھنے والی ڈسک کے لیے
   معمولی ماہانہ خرچ آ سکتا ہے۔
2. پروجیکٹ GitHub پر رکھ کر Render Blueprint سے ڈیپلائے کرے؛ ڈیٹا بیس مستقل ڈسک
   `/data/neonsquad.db` پر رہے اور بیک اینڈ صرف **ایک instance** چلے۔
3. Google Cloud میں OAuth کلائنٹ بنا کر ڈیپلائے شدہ پتے کا redirect URI شامل کرے
   اور `GOOGLE_CLIENT_ID`، `GOOGLE_CLIENT_SECRET`، `GOOGLE_REDIRECT_URI`
   ہوسٹ کی سیٹنگ میں ڈالے۔
4. دوبارہ ڈیپلائے کر کے چیک کرے: `/api/health` ٹھیک ہو، Google لاگ اِن سے مالک
   کی Gmail داخل ہو، ”Are you admin؟“ پر Yes سے ایڈمن پینل کھلے، عام اکاؤنٹ کو
   انکار ملے اور اس کی درخواست منظور ہو سکے، اور سرور دوبارہ شروع کرنے پر ڈیٹا باقی رہے۔

### اس کے بعد کے مراحل

بیک اینڈ آن لائن ہونے کے بعد Android، iPhone، Windows اور macOS کی حتمی فائلیں
ان کے اپنے ٹولز سے بنیں گی اور Yahyaa کے اپنے Google Play، Apple Developer اور
Microsoft Partner Center اکاؤنٹس سے اسٹورز پر جائیں گی۔ ہر اسٹور اپنی جانچ کے بعد
ایپ شائع کرتا ہے۔

## Run it now

Requires Node.js ≥ 22.5 (uses the built-in `node:sqlite`; **no `npm install` needed** to run or test).

```bash
cd neonsquad-2.0

# First run only: make the first registered account the OWNER
NEONSQUAD_BOOTSTRAP_OWNER=1 npm start
# → http://localhost:4173   (register your owner account, then restart without the flag)

npm start          # normal runs
npm test           # automated test suite (16 tests)
npm run check      # syntax check
```

Environment variables are documented in `.env.example` (`PORT`, `NEONSQUAD_DB`,
`NEONSQUAD_BOOTSTRAP_OWNER`, `NEONSQUAD_OWNER_EMAILS`, `NEONSQUAD_SECURE_COOKIES`,
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `NEONSQUAD_JWT_SECRET`).

**Deploying online:** see **[DEPLOY.md](DEPLOY.md)** — `Dockerfile`, `render.yaml`, and
`fly.toml` are ready; you pick a host (Render recommended), create your account, set the
environment variables, and deploy. The SQLite file must live on a **persistent disk/volume**
(`/data/neonsquad.db`) and the backend must run as **one instance**. For larger scale,
migrate SQLite → Postgres/Supabase using `docs/schema.sql` as the starting schema
(tables/constraints map 1:1; add Row Level Security there).

## What's implemented

- **Auth & persistent login** — scrypt password hashing; 15-minute access tokens kept in
  memory only (never `localStorage`); 30-day refresh tokens in **HttpOnly cookies, rotated on
  every refresh**, reuse of a rotated token revokes the session; Remember-Me by default;
  session list + revoke, log out, log out of all devices; change password revokes all sessions;
  bans revoke sessions immediately. First user becomes `OWNER` **only** when
  `NEONSQUAD_BOOTSTRAP_OWNER=1` is set for that registration.
- **"Are you admin?" gate + Google sign-in** — after every login/session restore, the first
  screen asks "Are you admin?". **No** opens the normal app. **Yes** asks the *server*, which
  checks the account's real role: staff (SUPPORT and above) enter the Admin Panel; a normal
  USER is told the account has no admin access and can send an **admin-access request** that
  the owner approves/rejects in the Admin Panel. There is **no admin code/password to type** —
  a shared code would let anyone who learns it become admin. **Continue with Google** uses
  OAuth 2.0 / OpenID Connect (authorization code + PKCE + state + nonce); the ID token's
  RS256 signature is verified against Google's JWKS and `iss`/`aud`/`exp`/`email_verified`
  are checked before linking/creating the account by verified email. A verified Google
  sign-in whose email is in `NEONSQUAD_OWNER_EMAILS` becomes `OWNER` server-side and can
  promote/gift admin to others from the Admin Panel.
- **Roles & Admin Panel (`/admin`)** — `OWNER > HEAD_ADMIN > ADMIN > MODERATOR > SUPPORT > USER`,
  every admin API checked server-side. Overview stats + ledger analytics, user search,
  role changes (only OWNER can grant/remove OWNER), ban/unban (can't moderate ≥ your rank),
  coin giveaways/adjustments to one user or everyone (through the ledger, idempotent),
  quest editor, store product management, reports resolve/dismiss, announcements to all users,
  chat moderation (recent messages + delete), audit/activity log, app settings.
- **Neon Coins (NC)** — real DB wallets; **immutable ledger** (`coin_ledger`) with unique refs +
  idempotency keys; atomic transactions; balance can be verified against the ledger sum
  (exposed in the wallet API/UI); welcome bonus, daily reward, quest/game/spin/admin rewards,
  store spending, full transaction history, lifetime earned / total spent.
- **Quests** — daily/weekly/social/gaming/community categories, progress tracking capped at
  target, expiry support, claim once only (duplicate claims return `duplicate: true`, pay 0).
- **Neon Store & inventory** — seeded frames/backgrounds/name colors/badges/banners/chat effects;
  atomic purchase (insufficient funds changes nothing), equip/unequip (one equipped per category),
  purchase history.
- **Friends & profiles** — user search, requests accept/reject, remove, online status via
  heartbeat/last-seen, profiles with equipped cosmetics and friend count, block + report.
- **Real-time chat** — private 1:1 conversations, WebSocket push (hand-rolled RFC6455, token
  sent in the first frame, never in the URL) with 5-second polling fallback, timestamps,
  unread counters, read receipts (✓ / ✓✓), emoji, HTTPS image attachments, block/report,
  server-side membership checks on every conversation/message.
- **Mini-games** — Clicker, Reaction, Memory Match, Number Guessing, Trivia, Daily Spin
  (server-decided prize, once/day), Rock-Paper-Scissors, Neon Arcade dodge. Scores are
  range-validated server-side, rewards capped (≤50 NC/game, ≤300 NC/day), 5-second cooldowns,
  all rewards paid through the ledger; leaderboard included.
- **Notifications** — DB-backed for friend requests/accepts, messages, coin rewards, quest
  completion, purchases, announcements, role changes; unread badge, mark read / read all,
  WebSocket push in-app. (Native APNs/FCM push needs Firebase/APNs credentials — see below.)
- **App experience** — custom SVG icon, splash/loading screen, full-screen dark neon design,
  bottom nav on mobile / sidebar on desktop, deep links (`/admin`, `/chat`, …), back-button
  support via History API, offline service-worker cache of the app shell with an offline
  banner (API is never cached: coins/purchases/rewards always need the server),
  PWA manifest (installable as a stopgap before store builds).
- **Security** — parameterized SQL everywhere, input validation, auth rate limiting,
  security headers + CSP, no secrets in the client, no tokens in `localStorage`,
  audit logging of admin actions, foreign keys / unique constraints / indexes in the schema
  (`docs/schema.sql`).

## Google sign-in setup (Yahyaa must do this — needs his Google account)

Live Google login needs OAuth credentials from Yahyaa's own Google Cloud project;
until they are set, the Google button explains it is not configured yet
(`GET /api/auth/google/status` → `{"configured":false}`) and username/password
login keeps working.

1. **console.cloud.google.com** → create/select a project.
2. **APIs & Services → OAuth consent screen** → External, app name "NeonSquad 2.0",
   support email, save. In "Testing" mode add your Gmail under **Test users**
   (or publish the consent screen).
3. **APIs & Services → Credentials → Create credentials → OAuth client ID** →
   **Web application**.
4. **Authorized redirect URIs** — add both, exact match:
   - `http://localhost:4173/api/auth/google/callback` (local testing)
   - `https://YOUR-DOMAIN/api/auth/google/callback` (deployed backend)
5. Set on the server/host (never in code or chat): `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (the production URI above),
   and `NEONSQUAD_OWNER_EMAILS` (the owner Gmail — see DEPLOY.md).
6. Restart/redeploy, then sign in with Google as the owner Gmail and choose
   **Yes, I am an admin** on the gate screen.

## Tests

`npm test` runs 16 `node:test` integration tests against a real server + in-memory DB:

1. Health, register, bootstrap OWNER, welcome coins, ledger verification
2. Refresh-token rotation; reuse of old token revokes the session
3. Normal user denied admin APIs and self-promotion
4. Daily-claim idempotency (same key **and** same day)
5. Quest claim + duplicate-claim prevention
6. Store purchase atomicity (insufficient funds = no change; success debits exactly once)
7. Friends → chat → unread → read receipts → notifications; outsider cannot read chat
8. Game rewards through ledger, cooldown, spin once/day
9. Admin giveaway idempotency; **ban revokes access + refresh immediately**; unban restores login
10. Logout-all revokes every session
11. Owner-email allowlist parsing (case-insensitive, exact match)
12. Admin gate: No → user app; Yes denied for USER (grants nothing); access request →
    owner approval promotes to ADMIN → gate passes
13. Google sign-in refuses (503) when env credentials are not configured
14. Google start redirect carries PKCE/state/nonce (no secret in URL); wrong state rejected;
    callback with a mock Google (real RSA-signed ID token + JWKS) creates the allowlisted
    owner account with welcome coins and a working session
15. Google callback: normal email → USER and gate-denied; unverified email → rejected
16. ID-token verification rejects wrong audience and tampered signature

Google tests use a mock token/JWKS endpoint with a real RSA keypair, so the full
verification path runs without real Google credentials. Live Google login still
needs Yahyaa's OAuth client (above) and has not been verified against Google itself.

## Native builds (need the real toolchains)

First deploy the backend to an HTTPS URL and set the app to call that origin
(the shells bundle `public/`; API paths in `public/app.js` must resolve to your backend —
simplest: serve the shell from the backend origin, or add an `API_BASE` prefix).

```bash
npm install            # devDependencies: Capacitor + Tauri CLIs (not needed to run/test the core)
```

**Android (Play Store)** — needs JDK 17 + Android Studio/SDK:
```bash
npx cap add android && npx cap sync android
npx cap open android   # build a signed AAB with your upload keystore
```

**iOS (App Store)** — needs **macOS + Xcode** + Apple Developer Program membership:
```bash
npx cap add ios && npx cap sync ios
npx cap open ios       # set signing team/bundle ID, archive, upload to App Store Connect
```

**Windows (Microsoft Store)** — needs **Windows** + Rust + MSVC build tools:
```bash
npm run tauri build    # produces MSI/NSIS; for the Store, package MSIX via Partner Center
```

**macOS** — needs **macOS** + Rust + Xcode; sign with a Developer ID and notarize for distribution
outside the Mac App Store, or submit via App Store Connect.

## Store publishing requirements (Yahyaa's own accounts)

Nothing can be published under someone else's identity — these accounts must be Yahyaa's
(or his company's), and each store reviews the app before it goes live:

- **Google Play:** Play Console developer account (one-time registration fee), signed AAB,
  store listing (icon, screenshots, description), privacy policy URL, data-safety form,
  content rating. New personal accounts may need a closed-testing period before production.
- **Apple App Store:** Apple Developer Program membership (annual fee), App Store Connect
  record, signing certificates/provisioning via Xcode, privacy labels + privacy policy,
  screenshots for iPhone/iPad, App Review (social/chat apps need working report/block —
  already implemented — and a demo account for reviewers).
- **Microsoft Store:** Partner Center developer account (one-time fee), reserve the app name,
  submit MSI/MSIX package, listing assets, age ratings, privacy policy URL.
- **All stores:** a public privacy policy + support email, app icon set in each store's sizes
  (source: `public/icon.svg`), screenshots from real builds, and — because NeonSquad has
  user-generated content and virtual currency — clear moderation/reporting (included) and
  terms for Neon Coins (virtual, no cash value, unless you later add real-money purchases,
  which would require each store's in-app-purchase system and extra review).

Fees and review rules change over time — check each console for current amounts/requirements.

## Known limitations / next phases

- Native binaries, store submission, and APNs/FCM push notifications require the platform
  toolchains, developer accounts, and push credentials listed above (not available on this Linux VM).
- Quest "progress" is logged by the client (capped at target, reward claim is server-verified
  and one-time); tie progress to verified events (messages sent, games played) in a later phase
  for stricter anti-abuse. Game scores are client-reported but range-checked, capped, and
  cooldown-limited; fully server-simulated games are a later phase.
- Image attachments are HTTPS URLs; direct file upload (with type/size scanning + object
  storage) is a later phase. Group chats/servers, voice, and real-money purchases are not included.
- SQLite is perfect for launch/small scale on one server; move to Postgres/Supabase + RLS
  (schema in `docs/schema.sql`) before large-scale growth.

## Project layout

```
src/server.mjs        API, auth, coins, quests, store, friends, chat, games, admin, WebSocket
src/db.mjs            SQLite schema/migrations + seed data (exported to docs/schema.sql)
public/               App shell: index.html, app.js, styles.css, icon.svg, sw.js, manifest
tests/                Integration tests (node --test): app + admin-gate/Google
Dockerfile            Production container (Node 24, non-root, /data volume, healthcheck)
render.yaml / fly.toml  One-step host configs (persistent disk/volume included)
DEPLOY.md             Simple deployment guide: host choice, owner email, Google setup
capacitor.config.json Android + iOS shell config
src-tauri/            Windows + macOS shell (Tauri config, Cargo.toml, main.rs)
docs/schema.sql       Database schema / migrations v1–v2 (incl. google_sub, admin_access_requests)
.env.example          Environment variables
```
