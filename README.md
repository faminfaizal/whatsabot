# WA Auto Messenger (whatsabot)

WhatsApp automation for a team: each person links their own WhatsApp by QR code, then sends single or bulk
messages now or on a schedule. An admin panel manages users, credits and limits. A separate app in
[`parking-permit/`](parking-permit/parkpermit/CLAUDE.md) runs a building parking-permit approval workflow on its
own WhatsApp number.

It uses the unofficial WhatsApp Web protocol through [Baileys](https://github.com/WhiskeySockets/Baileys) (no browser
needed). Use it responsibly: WhatsApp can ban numbers that send spam.

---

## Run it

**Production: Docker.** See [`DEPLOY.md`](DEPLOY.md). `docker compose up -d --build` starts whatsabot on port 8058
and the parking-permit app on 8059.

**Local development** (Node 20+):
```bash
cd server && npm install && npm start      # API + sockets on :5000
cd client && npm install && npm start      # React dev server on :3000, proxies /api to :5000
```
Open http://localhost:3000. A production build (`npm run build` in `client/`) is served by the API server itself.

Starting the server reconnects every linked WhatsApp session saved under `server/sessions/`, so do not run a second
copy against the same folder, or against the production data.

## Configure (`server/.env`, or the container's `.env.whatsabot`)

```env
PORT=5000
CLIENT_URL=http://localhost:3000

# Admin panel: login stays disabled until all three are set (no defaults, 32+ char secret)
ADMIN_USERNAME=admin
ADMIN_PASSWORD=
ADMIN_JWT_SECRET=

# Defaults for new users (editable later in the admin panel)
DEFAULT_CREDITS=100
MIN_DELAY_MS=3000
MAX_DELAY_MS=8000
MAX_PER_RUN=50
MAX_PER_HOUR=30
MAX_PER_DAY=200
SAFE_HOURS_START=8
SAFE_HOURS_END=21
AUTO_PAUSE_FAILURES=3
COOLDOWN_MINUTES=5
```
Scraper settings (`SCRAPER_FEED_URL`, `SCRAPER_CALLBACK_URL`, `SCRAPER_CALLBACK_KEY`) are optional.

## Using it

1. Open the app and click **Connect New WhatsApp**, then scan the QR code (WhatsApp → Linked devices).
2. In the **Send** tab, pick recipients (click contacts on the left, type numbers, or upload a CSV with a `number`
   column), write the message (`{{name}}` and CSV columns become per-person placeholders), choose **Now** or
   **Later** (with an optional repeat), and send.
3. **Logs** and **Dashboard** show what was sent. The admin panel is at `/admin`.

The server keeps the linked session, so scheduled messages are sent even when no browser is open.

## How it works

```
client/      React app (CRA)               server/
  Send, Logs, Dashboard, Admin               index.js       Express + Socket.io, serves client/build
                                             whatsapp.js    Baileys sessions: connect, reconnect, QR, send
                                             queue.js       persistent send queue + 1-minute scheduler
                                             routes.js      REST API (user token / admin JWT)
                                             db.js          SQLite (better-sqlite3): users, schedules, queue, tokens
                                             scraper.js     optional import of messages from an external feed
                                             csv.js         CSV reader/writer for the shared contacts file
```

- **Storage:** SQLite at `server/data/whatsabot.db`, per-session WhatsApp logins in `server/sessions/<id>/auth/`.
- **Sign-in:** each browser gets a random session token when it links a phone; it is sent with every request.
  A session ID alone grants nothing. The admin panel uses a separate JWT login with a lockout after repeated failures.
- **Queue:** messages are saved before sending, so a restart does not lose them. A message for an offline session
  waits (up to 24 h) instead of failing.

## Anti-ban measures

- Random delay between sends (3–8 s by default) through one global queue
- Per-run cap, auto-pause with a cool-down after consecutive failures
- Credits: each user starts with 100, 1 credit per successful message, failed sends cost nothing
- The admin panel can pause the queue, ban a user or change limits at any time

Daily and hourly limits and the safe-hours window are stored per user and editable in the admin panel but are not
enforced by the queue yet.

## Ports

| Service | Dev | Docker |
|---|---|---|
| whatsabot (API, sockets, built client) | 5000 (+ client dev server 3000) | 8058 |
| parking permit app | 5100 | 8059 |
