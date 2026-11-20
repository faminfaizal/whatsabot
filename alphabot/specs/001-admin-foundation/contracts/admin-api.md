# Contract: Admin HTTP API (feature 001)

Served by the `alphabot` container on port 5200, published only at `10.49.39.144:8061`. JSON only. The static dashboard files come from the same origin (constitution VI).

## Rules for every route

- **Writes**: every request other than `GET`/`HEAD` needs `X-Requested-With: alphabot` and `Origin: <ADMIN_ORIGIN>`. Otherwise `403 {"error":"Request refused.","ref":"A-XXXXXX"}` and nothing changes (FR-016).
- **Errors**: always `{"error": "<generic text>", "ref": "A-XXXXXX"}`. Never an internal message, stack trace, SQL, path or hostname (FR-029).
- **Responses never contain**: password hashes, TOTP secrets (except the one enrolment response below, FR-004), session or pending tokens, or server file paths.
- **Cookies**: `ab_session` and `ab_pending`, both `HttpOnly; SameSite=Strict; Path=/`. Tokens are never in a body.
- **Headers**: `Cache-Control: no-store` on all `/api/*`, plus the security headers in research R8.
- **Body limit**: 16 KB. A malformed body gets `400 {"error":"Invalid request.","ref"}` and is not audited.
- **Auth levels**:
  - `public`: no cookie needed.
  - `pending:<step>`: a valid `ab_pending` cookie for that step.
  - `session`: a valid `ab_session` that has been revalidated against the DB (R7).
  - `owner`: a session whose current role is `owner`.

## Health

### `GET /healthz` (public)
- `200 {"status":"ok"}`: the process is up and the DB answered `SELECT 1` within 2 s.
- `503 {"status":"unhealthy"}`: otherwise.
- Nothing else is ever included (FR-035).

## Sign-in flow

### `POST /api/auth/login` (public)
Request: `{"username": string, "password": string, "code"?: "123456"}`

| Outcome | Status | Body | Cookies |
|---|---|---|---|
| Enrolled, password and code OK, no change needed | 200 | `{"next":"done"}` | sets `ab_session`, clears `ab_pending` |
| One-time or bootstrap password OK (and code OK if enrolled) | 200 | `{"next":"change_password"}` | sets `ab_pending` (step `change_password`) |
| Own password OK, not enrolled | 200 | `{"next":"enrol"}` | sets `ab_pending` (step `enrol`) |
| Any failure: unknown user, wrong password, missing, wrong or reused code, disabled, expired one-time password, lockout | 401 | `{"error":"Sign-in failed. Check your details and try again.","ref"}` | none |
| DB unavailable | 503 | same `error` text, with `ref` | none |

- Audit: `admin_login` (only when `next` is `done`), `admin_login_failed`, `admin_lockout` (FR-017a).
- On `done`, any previous session of that admin ends (FR-013a).

### `POST /api/auth/first-password` (pending:change_password)
Request: `{"newPassword": string}`
- `200 {"next":"done"|"enrol"}`. The flow continues to enrolment if not enrolled. On `done` it sets `ab_session`, and the code was already checked at login.
- `400 {"error":"Password doesn't meet the rules.","ref"}`: the rules are listed on the page (12 to 128 characters, not the username, not a common default, not the same as the one-time password).
- Audit: `password_changed` (`first_sign_in: true`), plus `admin_login` on `done`.

### `GET /api/auth/enrol` (pending:enrol)
- `200 {"issuer":"AlphaBot","account":"<username>","manualKey":"<base32, grouped by 4>","qr":"/api/auth/enrol/qr.svg"}`
- This is the only response that ever contains a secret (FR-004). The secret is created on the first call and kept in the pending flow.

### `GET /api/auth/enrol/qr.svg` (pending:enrol)
- `200 image/svg+xml`, the `otpauth://totp/AlphaBot:<username>?secret=…&issuer=AlphaBot&digits=6&period=30` URI as a QR code. `Cache-Control: no-store`.

### `POST /api/auth/enrol` (pending:enrol)
Request: `{"code":"123456"}`
- `200 {"next":"done"}`: sets `ab_session` and clears `ab_pending`.
- `401`: generic failure. The flow stays open until its TTL runs out.
- Audit: `2fa_enrolled`, then `admin_login`.

### `POST /api/auth/logout` (session)
- `204`. The session ends even if the audit write fails (spec Assumptions). Audit: `admin_logout`.

### `GET /api/me` (session)
- `200 {"username":"…","role":"owner"|"admin"|"auditor"}`

### `POST /api/me/password` (session)
Request: `{"currentPassword": string, "newPassword": string}`
- `204`. The current session stays (FR-009b).
- A wrong current password gets `401` generic and counts towards the lockout. A rule failure gets `400`.
- Audit: `password_changed` (`first_sign_in: false`).

## Admins (FR-018 to FR-021)

### `GET /api/admins` (session: any role)
```json
{"admins":[{"id":3,"username":"siti","role":"admin","status":"active",
  "enrolled":true,"oneTimePassword":"none"|"pending"|"expired",
  "lastLoginAt":"2026-11-20T08:15:02.123Z"|null,"createdAt":"…"}]}
```

### Owner actions (owner; every one is audited, with result `ok` or `denied`)

| Route | Body | Success | Audit event |
|---|---|---|---|
| `POST /api/admins` | `{"username","role","oneTimePassword"}` | `201 {"id"}` | `admin_added` |
| `POST /api/admins/:id/role` | `{"role"}` | `204` | `admin_role_changed` |
| `POST /api/admins/:id/disable` | — | `204`; the target's sessions end | `admin_disabled` |
| `POST /api/admins/:id/enable` | `{"oneTimePassword"}` | `204`; TOTP cleared, must change password | `admin_enabled` |
| `POST /api/admins/:id/reset-2fa` | — | `204`; the target's sessions end | `2fa_reset` |
| `POST /api/admins/:id/reset-password` | `{"oneTimePassword"}` | `204`; the target's sessions end, TOTP kept | `password_reset` |
| `POST /api/admins/:id/revoke-sessions` | — | `204` | `admin_session_revoked` |

- `403 {"error":"Not allowed.","ref"}`: the caller is not an owner. Audited with result `denied`.
- `409 {"error":"The last active owner can't be disabled or demoted.","ref"}`: audited with result `denied`.
- `409 {"error":"That username is taken.","ref"}`: on add.
- `404 {"error":"Not found.","ref"}`: unknown `:id`.
- `400`: invalid username, role or password rules.
- `503 {"error":"Couldn't save. Try again.","ref"}`: the DB or audit write failed, and nothing changed (FR-025).

## Static files

- `GET /`, `/password.html`, `/enrol.html`, `/app.html`, `/assets/*`, `/js/*`: static files, not authenticated (they hold no data). Each page fetches `/api/me` or follows the `next` value to decide what to show.
