# Contract: Admin HTTP API additions (feature 002)

Every rule in `specs/001-admin-foundation/contracts/admin-api.md` "Rules for every route" applies unchanged: `X-Requested-With` and `Origin` on writes, generic errors with an `A-` ref, `Cache-Control: no-store`, a 16 KB body limit, and no secrets in any response.

**Auth levels used here**:
- `session`: any signed-in admin (owner, admin or auditor).
- `writer`: a session whose current role is `owner` or `admin`. An auditor gets `403 {"error":"Not allowed.","ref"}`; a refused write is audited with the route's own event, `result: denied` and `detail.why: not_allowed` (FR-042a).
- `writer-read`: a GET only owners and admins may make (FR-045a). An auditor gets `403`; refused reads are not audited (feature 001 doesn't audit reads either).

**Common errors**: `400 Invalid request.` (bad body or parameter), `404 Not found.`, `409` (state conflict, message below), `503 Service unavailable.` (database or audit write failed; nothing changed, FR-044).

All lists are capped at 200 rows per page with `?page=` (1-based). Staff-supplied text is returned as stored; the dashboard renders it with `textContent` (FR-048).

## WhatsApp link

| Route | Auth | Response / effect |
|---|---|---|
| `GET /api/wa/status` | session | `{"status":"not_linked"\|"waiting_for_scan"\|"connected"\|"reconnecting"\|"logged_out"\|"replaced"\|"refused", "since": ISO\|null, "number": "+60••••6789"\|null, "message": string\|null}`. The number is masked for every role; `message` is a fixed explanation, never a raw error |
| `POST /api/wa/link` | writer | Starts pairing and writes `wa_link_started` (FR-007). `202 {"status":"waiting_for_scan"}`; `409 Already linked.` when connected |
| `GET /api/wa/qr.svg` | writer | `200 image/svg+xml` with the current QR; `404` when no QR is showing. `Cache-Control: no-store`; never logged (FR-006) |
| `POST /api/wa/unlink` | writer | Body `{"confirm":"UNLINK"}` (FR-003). `200 {"status":"not_linked"}`; writes `wa_unlinked` (`reason: admin`) |
| `GET /api/wa/groups` | writer | `{"groups":[{"jid","subject","size"}]}` from the linked number; `409 Not connected.` when offline |
| `GET /api/wa/groups/:jid/members` | writer | `{"members":[{"key","name","number":"+60••••6789"\|null,"hidden":bool,"approver":bool}]}`. `key` is an opaque id for picking; `hidden: true` means WhatsApp gave no number yet (research W14) |

## Registrations (writer-read)

| Route | Auth | Response / effect |
|---|---|---|
| `GET /api/registrations?status=pending\|approved\|rejected\|expired&page=` | writer-read | `{"items":[{"ref","name","staffId","department","reason","lang","number","status","createdAt","expiresAt","decidedAt","decidedVia","decidedBy","role","notified":"pending"\|"sent"\|"dropped"\|null,"duplicateStaffId":bool,"rejectReason"}],"page","more"}`. Pending ones oldest first (US3). `number` is the full number (owners and admins only) |
| `POST /api/registrations/:ref/approve` | writer | Body `{"roleId": int}` (any enabled role, FR-026). `200 {"status":"approved","userId"}`; `409 {"error":"Already decided.","status":"approved"\|…,"ref"}` (FR-027), written as `user_approved` `denied` with `why: already_decided` (FR-042a); `400 Role not available.` |
| `POST /api/registrations/:ref/reject` | writer | Body `{"reason": string 0..300}`. `200 {"status":"rejected"}`; `409` as above |

## Users (writer-read)

| Route | Auth | Response / effect |
|---|---|---|
| `GET /api/users?q=&state=&roleId=&page=` | writer-read | `q` matches name, staff ID, department or number digits. `{"items":[{"id","name","staffId","department","number","role","roleEnabled","state","accessExpiresAt","expired":bool,"idle":bool,"lastSeenAt","registeredAt"}],"page","more"}`. `idle` = not seen for more than 90 days (FR-035) |
| `POST /api/users/:id/suspend` | writer | Active → suspended. `user_suspended`. `409` from any other state |
| `POST /api/users/:id/reactivate` | writer | Suspended → active. `user_reactivated` |
| `POST /api/users/:id/revoke` | writer | Active or suspended → revoked. `user_revoked` |
| `POST /api/users/:id/role` | writer | Body `{"roleId"}` (enabled role). `role_changed` (`change: user_role`) |
| `POST /api/users/:id/expiry` | writer | Body `{"expiresAt": ISO date\|null}`. `user_expiry_changed` |

## Roles

| Route | Auth | Response / effect |
|---|---|---|
| `GET /api/roles` | session | `{"items":[{"id","name","description","enabled","groupGrantable","isDefault","userCount"}]}` |
| `POST /api/roles` | writer | Body `{"name","description"}`. Created disabled for the group (`groupGrantable: false`). `409 Name already used.` |
| `POST /api/roles/:id` | writer | Body with any of `name`, `description`, `enabled`, `groupGrantable`. One `role_changed` per changed field. `409` with a reason for the FR-037 rules |
| `POST /api/roles/:id/default` | writer | Makes it the default (must be enabled). `role_changed` (`change: default`) |
| `DELETE /api/roles/:id` | writer | `409 {"error":"Role is in use.","users":n,"ref"}` when held; `409` for the default role |

## Registration settings

| Route | Auth | Response / effect |
|---|---|---|
| `GET /api/settings/registration` | session | `{"adminGroup":{"jid","subject"}\|null,"approvers":[{"id","name","number"}],"defaultRoleId","expiryHours"}`. For auditors every approver `number` is masked (FR-045a); for others it is full |
| `POST /api/settings/registration` | writer | Body with any of `adminGroupJid` (a group the bot is in, or `""` to turn group approvals off), `defaultRoleId`, `expiryHours` (24 to 720). Changing the group clears approvers, and choosing a group posts every still-pending registration's summary (FR-022). One `setting_changed` per changed field |
| `POST /api/settings/approvers` | writer | Body `{"key"}` from the members list. `201`; `setting_changed` (target `approvers`). `409` for a hidden member with no number and no LID |
| `DELETE /api/settings/approvers/:id` | writer | `setting_changed` (target `approvers`) |
