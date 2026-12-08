# Contract: WhatsApp messages (feature 002)

What the bot accepts and sends on WhatsApp. The exact reply texts live in `bot/lib/wa/messages.js`; tests assert them by key, and the strings below are the agreed wording (`{…}` are filled in). Text in square brackets is the Bahasa Melayu version.

## Who is who (in this order, per message)

1. Ignored silently: messages from the bot itself, status updates, broadcast lists, newsletters, any group other than the admin group, anything older than 10 minutes, and a message id already handled (FR-011 to FR-013).
2. **Admin group** messages go to the approval handler. Everything else in the admin group is ignored (counted).
3. **Direct messages**: the sender's number comes from WhatsApp metadata (research W3). No number → unknown, `auth_denied` once per 24 h.
4. Number found → look up the user:
   - **active with access** → user handling
   - **suspended** → the stranger reply, even for `JOIN`
   - **revoked, or access expired** → stranger handling, so `JOIN` works
   - **none** → stranger handling

## Stranger handling (unknown, revoked or expired senders)

| Input | Reply | Limits |
|---|---|---|
| `JOIN` | EN template | 3 per day with submissions (FR-017) |
| `DAFTAR` | BM template | same |
| a template submission (any known label line, with or without `JOIN`/`DAFTAR` on the first line, FR-016a) | valid → registration created, "pending" reply with the ref; invalid → the fields to fix | same |
| a `JOIN` or submission while a request is pending | "already pending, your ref is {ref}" | same |
| anything else | the stranger reply | once per 24 h (FR-016) |

**Templates**

```text
To request access, copy this message, fill it in and send it back:
JOIN
Name:
Staff ID:
Department:
Reason:
```
```text
[Untuk memohon akses, salin mesej ini, isi dan hantar semula:
DAFTAR
Nama:
No. Staf:
Jabatan:
Sebab:]
```

**Replies**
- Stranger reply (English only, FR-016): `For registered staff. Send JOIN to request access.`
- Pending: `Thank you. Your request {ref} is waiting for approval. We'll message you here when it is decided.` [`Terima kasih. Permohonan {ref} anda sedang menunggu kelulusan. Kami akan memaklumkan anda di sini.`]
- Already pending: `Your request {ref} is still waiting for approval.` [`Permohonan {ref} anda masih menunggu kelulusan.`]
- Fix fields: `Please check: {fields}. Send the whole form again.` [`Sila semak: {fields}. Hantar semula borang penuh.`]
- Error (database or audit unavailable): `Sorry, something went wrong. Please try again later. Ref {W-ref}.` [same in BM]

## Outcome messages (FR-024; sent once, within 24 h of the decision)

- Approved: `Your access request {ref} is approved. Role: {role}. Commands are coming soon.` [BM]. Feature 003 changes the last sentence to point at `MENU`.
- Rejected: `Your access request {ref} was not approved. Please contact your admin.` [BM]. The reason is never included.
- Expired: `Your access request {ref} expired before it was decided. Send JOIN to try again.` [BM]

## Active users (FR-034)

| Input | Effect |
|---|---|
| `LANG EN` / `LANG BM` | sets the language; reply `Language set to English.` [`Bahasa ditukar kepada Bahasa Melayu.`]; `user_lang_changed` |
| `JOIN`, `DAFTAR` or anything else | `Hi {name}, you're registered ({role}). Commands are not available yet.` [BM], at most once per 24 h |

## Admin group

**New request summary** (FR-022), posted when the registration is created, or after reconnecting if it wasn't posted yet:

```text
New access request {ref}
Name: {name}
Staff ID: {staffId}
Department: {department}
Number: {+60••••6789}
Reason: {reason}
Expires: {expires, Malaysia time}

Approvers: reply to this message with APPROVE [ROLE] or REJECT [reason],
or type APPROVE {ref} [ROLE] / REJECT {ref} [reason]
```

**Commands** (approvers only; case-insensitive; WhatsApp bold allowed; `{n}` is the ref or just its number):
- `APPROVE {n}` → default role, if it is marked "can be granted from the group"
- `APPROVE {n} {ROLE}` → that role, if it exists, is enabled and is marked
- `REJECT {n} [reason]` → reason optional, up to 300 characters, stored internally
- **By reply** (Min, 2026-12-08): a WhatsApp reply to the bot's summary with `APPROVE [ROLE]` or `REJECT [reason]`; the ref comes from the replied-to summary (research W15)

**Replies in the group** (FR-030; nothing else is ever posted):
- `✅ {ref} approved ({role}).` / `❌ {ref} rejected.`
- `{ref} was not found.`
- `Role {ROLE} can't be given here. Give it on the dashboard.`
- `{ref} was already {approved|rejected|expired}.`
- `{ref} expired without a decision.` (expiry notice, once)
- `You replied to {ref} but typed {ref}. Use one of them.` / `Reply to a request summary, or type the ref: APPROVE RG-0042.` (decisions by reply)

A non-approver's `APPROVE`/`REJECT` gets no reply (FR-029) and writes one `auth_denied`. The "not found", "can't be given here" and "already" replies each also write one `user_approved`/`user_rejected` record with result `denied` (FR-042a).

## Pacing (FR-014)

At most one reply per incoming message; at least 2 s between any two sends; nothing is sent to a number that hasn't written first, except the outcome messages above and admin-group posts.
