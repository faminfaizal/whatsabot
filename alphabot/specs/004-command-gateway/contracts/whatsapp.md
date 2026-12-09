# Contract: WhatsApp behaviour (feature 004)

Applies to direct messages from a user with access (feature 002). Everything else (strangers, suspended users, groups) is unchanged. Every reply is English or Bahasa Melayu by the user's `LANG`; texts live in `messages.js`; every outbound text passes `redactText`.

## Grammar

```
message   = [WhatsApp wrappers * _ ~] keyword { word } 
keyword   = the longest keyword or alias (1 to 4 words) at the start, case-insensitive
words     = the values, in the order of the command's parameters
reserved  = MENU BANTUAN JOIN DAFTAR LANG STOP START BERHENTI MULA APPROVE REJECT
```

- Whitespace is collapsed; messages over 200 characters or with control characters are not commands.
- The number of values must equal the command's parameter count. List values are matched case-insensitively and replaced by the listed spelling.
- Frame, slot, port and ONT id are four whole numbers: `ONT INFO OLT-KL-01 0 1 2 5`.
- Interface names are typed as the network names them (`GigabitEthernet0/0/1`, `1/1/1`) and are accepted only when the setting `allow_iface` is on.

## Precedence in the active-user path

1. `STOP`/`START`/`BERHENTI`/`MULA` (feature 003), then `LANG EN|BM` (feature 002), as today.
2. `MENU`, `BANTUAN`.
3. A catalog command.
4. Otherwise the feature 002 notice (once per 24 h; counted as `active_user_other`, or `unknown_command` if the first word is a known first word), now ending with `Send MENU for the commands you can use.`

## `MENU` / `BANTUAN`

```
AlphaBot commands for your role:

OLT (AMCC)
• OLT VERSION <olt>: Version of an OLT. e.g. OLT VERSION OLT-KL-01
• ONT INFO <olt> <frame> <slot> <port> <ont>: Details of one ONT. e.g. ONT INFO OLT-KL-01 0 1 2 5
…
```

Only enabled commands of enabled upstreams that the role is granted, grouped by upstream name, in the user's language, in the order of the upstream then keyword. An empty set replies: `No commands are available to your role yet. Please ask an admin.` Over 3,500 characters it goes as `menu.txt` with a one-line summary. Each `MENU` writes a `command_ok` record (command `MENU`).

## Replies

| Situation | Reply (EN; BM equivalent in `messages.js`) | Audit |
|---|---|---|
| Success, short | the formatted answer, a monospace block for tables | `command_ok` |
| Success, over 3,500 characters | `Result is long, sent as a file.` plus `<keyword>.txt` or `.csv` | `command_ok` |
| Wrong number of values | `Usage: <keyword> <params>` and `e.g. <example>` | `command_denied`, `usage` |
| A value is not valid | `"<first 20 characters>" is not valid for <param label>.` | `command_denied`, `bad_value` |
| A listed value is unknown | `"<value>" is not known. Did you mean: a, b, c?` (up to 5 closest) | `command_denied`, `unknown_value` |
| Not allowed for the role, or disabled, or upstream off | `You are not allowed to use this command.` (same text for all three) | `command_denied` |
| Device busy or cooling | `This device is busy. Try again in N seconds.` | `command_denied`, `device_busy` |
| Over a limit | `Too many requests. Try again in N seconds.` (or `…today. Try again tomorrow.`) | `rate_limited`, once per window |
| Upstream failed, slow, too large, unusable, attachment failed | `Sorry, could not get this now. Ref Q-XXXXXX.` | `command_error` |
| The audit insert failed | the same `Sorry…` reply | none possible; logged by ref |
| No data in the answer | `No data found.` | `command_ok` |

Replies never contain: the upstream's status, text or address; a redacted value; another user's data. The `Q-` ref is in the failure reply and in the audit `request_id`.

## Attachments

`sendDocument` through the same paced outbox lane: file name `<keyword with dashes>.txt` (or `.csv`), `text/plain` or `text/csv`, the redacted text, with a caption of one line. At most about 1 MB. If the send fails the user gets the `Sorry…` reply.

## What does not change

Groups are still ignored (except the admin group, for approvals); unknown, suspended, revoked and expired senders still get feature 002's replies and never reach the gateway; at most one reply per incoming message (an attachment and its caption count as one).
