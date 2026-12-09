'use strict';
// The read side of the catalog (feature 004, research G4 and G9): an immutable view built from one read and kept in
// memory, dropped by every catalog write in this process (one instance, so a change applies on the next message) and
// after 60 s as a safety net. A run keeps the objects it read, so an edit during a run doesn't change that run.
//
//   const view = createCatalogView({ store, reader, now });
//   const snapshot = await view.snapshot();      view.invalidate();
//   parseMessage(text)                          → { words, upper } | null (not something a command could be)
//   matchCommand(snapshot, parsed)              → { command, values } | null  (longest keyword at the start wins)
//   startsLikeCommand(snapshot, parsed)         → true when the first word starts some keyword

const TTL_MS = 60_000;
const MAX_TEXT = 200;
const MENU_WORDS = Object.freeze(['MENU', 'BANTUAN']);

// WhatsApp's bold / italic wrappers and surrounding space are not part of the command.
function parseMessage(text) {
  if (typeof text !== 'string') return null;
  const clean = text.normalize('NFKC').replace(/^[\s*_~]+|[\s*_~]+$/g, '');
  if (!clean || clean.length > MAX_TEXT || /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/.test(clean)) return null;
  const words = clean.split(/\s+/).filter(Boolean);
  return { words, upper: words.map(w => w.toUpperCase()) };
}

const isMenu = parsed => Boolean(parsed) && parsed.upper.length === 1 && MENU_WORDS.includes(parsed.upper[0]);

function matchCommand(snapshot, parsed) {
  if (!parsed) return null;
  for (const entry of snapshot.keywords) {   // longest first
    if (entry.words.length <= parsed.upper.length && entry.words.every((w, i) => w === parsed.upper[i])) {
      return { command: snapshot.commands.get(entry.commandId), values: parsed.words.slice(entry.words.length) };
    }
  }
  return null;
}

const startsLikeCommand = (snapshot, parsed) => Boolean(parsed) && snapshot.firstWords.has(parsed.upper[0]);

function createCatalogView({ store, reader, now = Date.now, ttlMs = TTL_MS }) {
  const listeners = [];
  let cached = null;
  let builtAt = 0;
  let building = null;
  let generation = 0;

  async function build() {
    const [upstreams, commands, grants, items, settings, roleLimits] = await Promise.all([
      store.listUpstreams(reader), store.listCommands(reader), store.listGrants(reader),
      store.allItems(reader), store.getSettings(reader), store.listRoleLimits(reader),
    ]);
    const commandMap = new Map();
    const keywords = [];
    for (const c of commands) {
      const primary = (c.keywords.find(k => k.isPrimary) || c.keywords[0] || {}).keyword;
      if (!primary) continue;
      commandMap.set(c.id, Object.freeze({ ...c, primary }));
      for (const k of c.keywords) keywords.push({ commandId: c.id, words: k.keyword.split(' ') });
    }
    keywords.sort((a, b) => b.words.length - a.words.length || b.words.join(' ').length - a.words.join(' ').length);
    const grantsByRole = new Map();
    for (const g of grants) {
      if (!grantsByRole.has(g.roleId)) grantsByRole.set(g.roleId, new Set());
      grantsByRole.get(g.roleId).add(g.commandId);
    }
    const lists = new Map();
    for (const { listId, value } of items) {
      if (!lists.has(listId)) lists.set(listId, []);
      lists.get(listId).push(value);
    }
    return Object.freeze({
      upstreams: new Map(upstreams.map(u => [u.id, u])),
      commands: commandMap,
      keywords,
      firstWords: new Set(keywords.map(k => k.words[0])),
      grantsByRole,
      lists,
      settings,
      roleLimits: new Map(roleLimits.map(r => [r.roleId, r])),
      limitedKeywords: [...commandMap.values()].filter(c => c.ratePerMin !== null || c.ratePerDay !== null).map(c => c.primary),
    });
  }

  async function snapshot() {
    if (cached && now() - builtAt < ttlMs) return cached;
    if (!building) {
      const mine = generation;
      building = build().then(result => {
        // A write that happened while this was being read makes it stale: don't keep it.
        if (mine === generation) { cached = result; builtAt = now(); }
        return result;
      }).finally(() => { building = null; });
    }
    return building;
  }

  return {
    snapshot,
    invalidate() {
      generation += 1;
      cached = null;
      for (const fn of listeners) fn();
    },
    // Called on every invalidate (the command service drops its answer and list caches).
    onInvalidate(fn) { listeners.push(fn); },
    size: () => (cached ? 1 : 0),
  };
}

module.exports = { createCatalogView, parseMessage, matchCommand, startsLikeCommand, isMenu, MENU_WORDS, TTL_MS };
