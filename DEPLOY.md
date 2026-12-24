# 🚀 NeonSquad 2.0 — Put the backend online (simple guide)

The app needs its backend running on the internet with HTTPS, so phones and
computers can log in, chat, and keep their Neon Coins. Everything is prepared:
`Dockerfile`, `render.yaml`, and `fly.toml` are in this folder. **You only need
to pick a host, create your account there, and paste a few settings.** Nobody
can do that part for you, because the account (and any payment) must be yours.

## First, the one setting that makes you the OWNER 👑

On whichever host you pick, set this environment variable:

```
NEONSQUAD_OWNER_EMAILS=yahyaatariq2030@gmail.com
```

Then sign in to NeonSquad with **Continue with Google** using that Gmail.
Because Google verifies the email, the server makes that account `OWNER`
automatically. As OWNER you can open the Admin Panel and promote other users
to ADMIN / MODERATOR / etc., give coins, ban users, and approve admin-access
requests. There is **no admin code/password** — that is deliberate, so nobody
who learns a code can become admin.

(`render.yaml` and `fly.toml` already contain this setting. If you use another
host, add it yourself in that host's environment-variable settings.)

## Pick a host (3 good options)

| Host | Good for | Watch out |
|---|---|---|
| **Render** ⭐ recommended | Easiest: connect the code, it reads `render.yaml`, free HTTPS domain included | The **persistent disk** (where the database lives) needs a paid instance — a small monthly cost. Without a disk, data is wiped on restart. |
| **Fly.io** | Cheap, fast, real persistent volume, `fly.toml` included | Needs installing the `flyctl` command-line tool and a payment card on file. |
| **Railway / a small VPS** | Flexible, volumes available | Railway usage-based billing can surprise you; a VPS (e.g. Hetzner) is cheapest but you manage updates/HTTPS yourself. |

A custom domain is **optional** — every host above gives you an HTTPS address
like `https://neonsquad.onrender.com`, which is enough to launch and test.
Add your own domain later if you want.

⚠️ **Important:** keep the backend at **1 instance/server**. NeonSquad uses a
SQLite database file on a persistent disk; running two copies at once would
split the data. One small instance is plenty to start.

## Recommended path: Render, step by step

1. Put this project in a GitHub repository (private is fine).
2. Create an account at render.com and connect GitHub.
3. **New → Blueprint**, choose the repository. Render reads `render.yaml` and
   creates the `neonsquad` web service with a 1 GB persistent disk at `/data`.
   Choose a **paid instance type** (needed for the disk) — check Render's
   current pricing before confirming.
4. When Render asks for the `sync: false` variables, you can leave the Google
   ones empty for the first deploy, or fill them now (see Google setup below).
5. Deploy. When it finishes, open `https://YOUR-APP.onrender.com/api/health` —
   you should see `{"ok":true,...}`.
6. Open `https://YOUR-APP.onrender.com`, tap **Continue with Google**, and sign
   in with **yahyaatariq2030@gmail.com**. On the "Are you admin?" screen choose
   **Yes, I am an admin** — the Admin Panel should open because you are OWNER.
7. In Google Cloud Console, add your real redirect URI (next section), and set
   `GOOGLE_REDIRECT_URI` on Render to match it exactly, then redeploy.

### Fly.io alternative (short version)

```bash
fly auth login
fly launch --no-deploy          # uses fly.toml; pick a unique app name
fly volumes create neonsquad_data --size 1
fly secrets set GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... \
  GOOGLE_REDIRECT_URI=https://YOUR-APP.fly.dev/api/auth/google/callback
fly deploy
fly open /api/health
```

## Google sign-in setup (needed for "Continue with Google")

1. Go to **console.cloud.google.com** → create/select a project.
2. **APIs & Services → OAuth consent screen**: choose External, app name
   "NeonSquad 2.0", your support email, save. (While the app is in "Testing"
   mode, add your Gmail under **Test users**, or publish the consent screen.)
3. **APIs & Services → Credentials → Create credentials → OAuth client ID** →
   Application type **Web application**.
4. Under **Authorized redirect URIs**, add BOTH of these (exact match matters):
   - Local testing: `http://localhost:4173/api/auth/google/callback`
   - Production: `https://YOUR-DOMAIN/api/auth/google/callback`
     (replace YOUR-DOMAIN with your Render/Fly address or custom domain)
5. Copy the **Client ID** and **Client secret** into your host's environment
   variables: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and set
   `GOOGLE_REDIRECT_URI` to the production URI from step 4.
6. Redeploy/restart the backend. The Google button enables itself when all
   three variables are set (check `GET /api/auth/google/status`).

Never put the client secret in the app code or share it in chat — it lives
only in the host's environment settings.

## Environment variables checklist

| Variable | Production value |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | set by the host automatically (app also defaults to 4173) |
| `NEONSQUAD_DB` | `/data/neonsquad.db` (on the persistent disk/volume) |
| `NEONSQUAD_SECURE_COOKIES` | `1` (HTTPS only cookies) |
| `NEONSQUAD_OWNER_EMAILS` | `yahyaatariq2030@gmail.com` |
| `GOOGLE_CLIENT_ID` | from Google Cloud Console |
| `GOOGLE_CLIENT_SECRET` | from Google Cloud Console (secret!) |
| `GOOGLE_REDIRECT_URI` | `https://YOUR-DOMAIN/api/auth/google/callback` |
| `NEONSQUAD_BOOTSTRAP_OWNER` | `0` (only `1` for a first password registration, then back to `0`) |

## After deploying — verify (2 minutes)

1. `GET https://YOUR-DOMAIN/api/health` → `{"ok":true,...}`
2. `GET https://YOUR-DOMAIN/api/auth/google/status` → `{"configured":true}`
3. Sign in with Google as **yahyaatariq2030@gmail.com** → "Are you admin?" →
   **Yes** → Admin Panel opens (you are OWNER).
4. Create a second normal account → "Are you admin?" → **Yes** → it must say
   the account has no admin access, and offer **Request admin access**.
5. As OWNER, open Admin Panel → **Admin access requests** → Approve as ADMIN.
   That user can now pass the gate. This is how you gift admin — no codes.
6. Restart/redeploy the service once and confirm accounts/coins are still
   there (proves the persistent disk is really attached).

## Backups

Your whole database is one file: `/data/neonsquad.db`. Download/copy it
regularly (host disk snapshots, or `fly ssh sftp` / a scheduled copy). Test a
restore before you have real users you care about.
