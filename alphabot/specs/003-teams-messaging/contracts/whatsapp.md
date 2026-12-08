# Contract: WhatsApp messages (feature 003)

Additions to feature 002's [contracts/whatsapp.md](../../002-whatsapp-registration/contracts/whatsapp.md). Exact texts live in `bot/lib/wa/messages.js`; tests assert them by key. `[…]` is the Bahasa Melayu version.

## A team message, as delivered (FR-014)

```text
[AlphaBot · NOC North, Field Ops]
<the admin's text, exactly as written>
```

- The header lists the chosen teams the recipient is in and has not stopped, in the order they were chosen. English for everyone. Under 120 characters (names cut with `…`).
- Never the sending admin's name, never anyone else's details.
- Pacing: shared with every other send (at least 2 s apart); replies to people who just wrote go first (research T3).

## Opt-out commands (FR-024), active users with access only

| Input (case-insensitive, `*bold*` allowed) | Effect and reply |
|---|---|
| `STOP <team>` / `BERHENTI <team>` | Stops that team's messages. `You will no longer get messages for {team}. Send START {team} to get them again.` [`Anda tidak akan menerima mesej untuk {team} lagi. Hantar MULA {team} untuk menerimanya semula.`] |
| `START <team>` / `MULA <team>` | Resumes it. `You will get messages for {team} again.` [`Anda akan menerima mesej untuk {team} semula.`] |
| the same command again (no change) | No reply; counted (`team_cmd_same`) |
| `STOP` / `BERHENTI` with no team | `Your teams: {list, stopped ones marked "(stopped)"}. To stop one, send STOP <team name>.` [BM]. Up to 3 of these and the two replies below per user per 24 h (their own limit, separate from feature 002's user reply); beyond that only counted (`team_cmd_help`) |
| a name that isn't one of the user's teams | `You're not in a team called {name}.` [`Anda bukan ahli pasukan {name}.`], within the same 3-a-day limit; counted (`team_cmd_unknown`). Never lists teams the user isn't in |
| a user in no team | `STOP …` gets `You're not in any team.` [`Anda tidak berada dalam mana-mana pasukan.`], within the same 3-a-day limit |

`{team}` is echoed in the user's team's stored spelling, not as typed. Suspended, revoked, expired and unknown senders get feature 002's handling; these commands do nothing for them.

## Replies to a team message (FR-023)

A user's reply is handled like any other message from them (feature 002 FR-034); nothing is forwarded to admins.
