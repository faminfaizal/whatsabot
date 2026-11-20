---
name: handoff
description: End-of-session save and next-session resume for AlphaBot (whatsabot/alphabot). WRITE mode, when Min is wrapping up ("/handoff", "wrap up", "handoff", "save where we are", "done for today", "continue tomorrow", "logging off"), rewrites the "## Handoff" section of alphabot/README.md with a resume kit (Spec Kit feature, phase and next task, verify commands, operator steps waiting on Min), records agreed decisions in docs/PLAN.md and lessons in CLAUDE.md or memory. RESUME mode, when Min comes back ("/handoff resume", "resume", "continue where we left off", "pick up alphabot", "carry on"), reads ONLY that section, runs its verify commands and starts the next action instead of re-reading code, specs, the plan and memory. Use whenever a session is ending or starting on unfinished AlphaBot work, even if the word "handoff" is not used.
---

# Handoff

Two modes, one goal: the next session starts in under a minute from one README section instead of
re-deriving context from code, specs, chat history and memory.

**Where the handoff lives:** the `## Handoff` section of `/home/amin/whatapps/whatsabot/alphabot/README.md`.
If the README doesn't exist, create it with the title `# AlphaBot` and one line pointing to `CLAUDE.md`,
`docs/PLAN.md` and `.specify/memory/constitution.md`. One section, always replaced, never appended.
History lives in git; decisions live in `docs/PLAN.md`.

**The usual rules still apply.** The workspace security policy (`/home/amin/whatapps/CLAUDE.md`) and the
constitution bind this skill too. A handoff never deploys, restarts services, runs migrations, writes to
the shared MySQL or calls upstream APIs, and never commits or pushes unless Min asks.

**Git in this repo:** the repo is root-owned, so plain `git` refuses with "dubious ownership". Use this
prefix in every git command and never change the global git config to get around it:

```bash
G="git -c safe.directory=/home/amin/whatapps/whatsabot -C /home/amin/whatapps/whatsabot"
```

**Mode:** ending → WRITE. Starting, "resume", "continue" → RESUME. Unclear → ask in one line.

---

## WRITE mode

The reader is *a cold session tomorrow*. Write what it can't cheaply rediscover; skip what it can
(CLAUDE.md is auto-loaded, git history exists).

### 1. Find what was touched

- Work done in this conversation.
- Uncommitted changes from `$G status --short`. Earlier sessions that ended without a handoff show up
  here (this server has no pending-file hook).
- Everything maps to AlphaBot. Files outside `alphabot/` that AlphaBot work may touch: the root
  `docker-compose.yml`, `.env.alphabot*.example`, the whatsabot `CLAUDE.md` and `DEPLOY.md`. Name them in
  the section.
- Changes under `parking-permit/` or the main whatsabot app are out of bounds for AlphaBot feature work
  (constitution). Flag them under **Gotchas**; don't report them as progress.

### 2. Gather live state (cheap, read-only checks only)

Use what this session already knows. Add only these quick checks:

```bash
$G branch --show-current; $G status --short | head -20; $G log --oneline -5
$G log --oneline @{u}..HEAD 2>/dev/null || echo "no upstream for this branch"
cd /home/amin/whatapps/whatsabot/alphabot
cat .specify/feature.json 2>/dev/null        # active feature: "feature_directory"
ls specs/*/ 2>/dev/null                      # which phase files exist (spec, plan, tasks)
T=specs/<NNN-name>/tasks.md                  # if tasks exist
echo "done $(grep -c '^- \[[xX]\]' $T) / open $(grep -c '^- \[ \]' $T)"; grep -m1 -n '^- \[ \]' $T
```

- Deployed or running state comes only from what this session saw or what Min said. Don't run
  `sudo docker ps`, `docker compose ps` or `docker logs` just for the handoff: every `sudo` outside the
  throwaway test containers needs Min's approval each time.
- Don't open source files to "summarise the project". The section is about this session's state.

### 3. Rewrite the `## Handoff` section

Place it right after the README title; create it if missing. Fill every line; write "none" rather than
dropping one. Aim for 15 to 25 lines.

```markdown
## Handoff

*Updated: YYYY-MM-DD* · repo: `/home/amin/whatapps/whatsabot` · branch: `<branch>` (<n> uncommitted, <n> unpushed)
*Spec Kit:* `specs/<NNN-name>/` · phase: <specify | clarify | plan | tasks | analyze | implement> · tasks: <done>/<total>, next `<T0xx>`

**Start with:** <the single next action, concrete enough to begin without asking>

**Verify first:**
- `<command>` → expect <what healthy looks like>

- **State:** what works now and how it was verified (tests passing in the node:22 container, or checked on the server by Min)
- **Not verified:** built but untested, and how to test it (an agent test, or an [OPERATOR] check on the server)
- **In progress:** what was mid-flight, with file paths
- **Waiting on:** Min: <decision, approval, [OPERATOR] step, server test> / MySQL admin: <mysql-setup.sql, inspection account> / "nothing"
- **Next:** ordered steps after "Start with"
- **Read only if needed:** `<path>:<line or symbol>` - why
- **Facts:** ports, container, volume, database and table names, request refs, where secrets live (`.env.alphabot*` names only, never values), decisions made with Min + reason
- **Gotchas:** only ones that would bite again
```

Why the parts exist:
- **Start with** is what resume mode acts on. It is the most valuable line in the section.
- **Spec Kit** lets resume go straight to the next task without reading spec.md or plan.md.
  Write "none" while no feature is active.
- **Verify first** (at most 4 commands) catches drift before work starts. Use only commands that need
  no approval: git reads, file reads, `grep` on tasks.md, the node:22 test container, a throwaway
  `mysql:9.3` test, and GETs of an upstream's `/openapi.json`. Never `docker compose`, `docker exec`,
  `docker logs`, the shared MySQL, or any other upstream endpoint.
- **Not verified** stops the next session claiming something works that was never tested.
- **Waiting on** Min becomes the first question next time instead of being forgotten.

The usual test command, for **Verify first**:

```bash
sudo docker run --rm -v /home/amin/whatapps/whatsabot/alphabot/bot:/app -v alphabot_test_modules:/app/node_modules \
  -w /app node:22-bookworm-slim sh -c 'npm ci --no-audit --no-fund --ignore-scripts && npm test'
```

Use absolute dates, never "yesterday".

### 4. Update project records (only what actually moved)

- `docs/PLAN.md`: each decision Min agreed this session, in the section it changes. A change to
  something the constitution fixes is an amendment: list it under **Waiting on** (it needs Min's explicit
  approval and a version bump). Never edit the constitution from a handoff.
- `specs/<NNN-name>/tasks.md`: make sure tasks finished and verified this session are ticked. Leave
  unverified ones open and list them under **Not verified**.
- Durable build and run facts → `alphabot/CLAUDE.md` (the Commands section).
- Min's preferences and lessons that apply beyond AlphaBot → auto-memory. Project state stays in the
  README, not memory.

### 5. Leave the workspace clean

- Make sure throwaway test resources this session created are gone. Containers run with `--rm` remove
  themselves; remove the private network created for a `mysql:9.3` test. If cleanup needs any other
  `sudo` command, ask Min first.
- Stop log tails and probes this session started.
- Never stop, restart or remove live services (`alphabot`, `whatsabot`, the permit container, the shared
  MySQL) or their volumes. List anything the next step depends on under **Facts**.
- Don't commit or push as part of the handoff.

### 6. Report to Min

- Files updated (full absolute paths).
- The "Start with" line.
- Uncommitted and unpushed counts, with a suggested commit message if there are uncommitted changes.
- How to resume: `Next session: "/handoff resume"`.

---

## RESUME mode

The Handoff section *is* the context. Speed and trust.

### 1. Find the section

```bash
awk '/^## Handoff/{f=1;print;next} f&&/^## /{exit} f' /home/amin/whatapps/whatsabot/alphabot/README.md
```

- No section → say so. Check `.specify/feature.json` and the first open task in that feature's
  `tasks.md`, ask Min what to work on, then fall back to normal exploration.
- `$G status --short` shows changes the section doesn't mention → the last session probably ended
  without a handoff. Say so: the section may be stale.

### 2. Read that section only, then stop reading

Don't (unless the next step genuinely needs it): read the rest of the README, `docs/PLAN.md`, the
constitution, `spec.md` or `plan.md`, memory files, or explore the code to "re-familiarise". CLAUDE.md is
already loaded. For a Spec Kit task, read that task's line in `tasks.md`, and the files and plan section it
names, at the moment you start it. Open files under "Read only if needed" when a step needs them. If the
section is more than 3 days old, mention its age.

### 3. Verify

Run the "Verify first" commands, `$G status --short`, and (if a feature is active) the done/open task
count. The command limits from WRITE step 3 still apply. Report drift in one line each, for example:
- "branch has 2 new commits since the handoff"
- "T014 is ticked but the section lists it as open"
- "tests fail: 2 in test/executor.test.js"

### 4. Brief Min and go

Reply in at most 6 lines: state, anything "Waiting on" Min, and the "Start with" action.
- If "Start with" is Claude's to do and nothing waits on Min → start it right away.
- If it is Min's ([OPERATOR] step, server test, decision, MySQL admin) → ask for the result instead.
- Outward-facing or hard-to-reverse steps (deploy, migrations, `sudo` beyond the test containers,
  commit or push, a constitution amendment) still need Min's go-ahead.

---

## Example "Start with" lines

- Good: `Start with: T014 in specs/001-admin-foundation/tasks.md (TOTP check with ±1 step and replay rejection), test-first against the RFC 6238 vectors.`
- Good: `Start with: Min is running deploy/mysql-setup.sql as MySQL admin ([OPERATOR]); ask for the result, then run the DB tests against a throwaway mysql:9.3.`
- Good: `Start with: /speckit-clarify on specs/001-admin-foundation/spec.md; 2 open questions (owner recovery path, where the TOTP step is stored).`
- Weak: `Start with: continue the work.` (forces the next session to re-derive everything)

## Rules

- Facts only: no plans Min did not agree to, no restating code the next session can read.
- Don't re-read the codebase to write a handoff. This session plus git status is enough.
- The README is committed with the repo: never write secret values, full phone numbers or other PII into
  the section. Mask phones (`+60••••6789`) and name env files instead of quoting them.
- No em dashes. Brief bullets.
