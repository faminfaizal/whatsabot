'use strict';
// Every WhatsApp text the bot sends (specs/002-whatsapp-registration/contracts/whatsapp.md). No other module holds
// reply text. Staff replies are keyed by name, each with `en` and `ms` (Bahasa Melayu; staff-facing text says "BM").
// The stranger reply is English only (FR-016). Admin-group texts are English. `{…}` values are filled by the caller;
// none of them is ever an upstream error or a full number.

const { maskPhone } = require('../log');

const LANGS = Object.freeze(['en', 'ms']);

const FIELD_LABELS = Object.freeze({
  name: { en: 'Name', ms: 'Nama' },
  staffId: { en: 'Staff ID', ms: 'No. Staf' },
  department: { en: 'Department', ms: 'Jabatan' },
  reason: { en: 'Reason', ms: 'Sebab' },
});

const same = fn => ({ en: fn, ms: fn });

const STAFF = Object.freeze({
  template: {
    en: () => 'To request access, copy this message, fill it in and send it back:\nJOIN\nName:\nStaff ID:\nDepartment:\nReason:',
    ms: () => 'Untuk memohon akses, salin mesej ini, isi dan hantar semula:\nDAFTAR\nNama:\nNo. Staf:\nJabatan:\nSebab:',
  },
  stranger: same(() => 'For registered staff. Send JOIN to request access.'),
  pending: {
    en: ({ ref }) => `Thank you. Your request ${ref} is waiting for approval. We'll message you here when it is decided.`,
    ms: ({ ref }) => `Terima kasih. Permohonan ${ref} anda sedang menunggu kelulusan. Kami akan memaklumkan anda di sini.`,
  },
  alreadyPending: {
    en: ({ ref }) => `Your request ${ref} is still waiting for approval.`,
    ms: ({ ref }) => `Permohonan ${ref} anda masih menunggu kelulusan.`,
  },
  fixFields: {
    en: ({ fields }) => `Please check: ${fields.map(f => FIELD_LABELS[f].en).join(', ')}. Send the whole form again.`,
    ms: ({ fields }) => `Sila semak: ${fields.map(f => FIELD_LABELS[f].ms).join(', ')}. Hantar semula borang penuh.`,
  },
  error: {
    en: ({ ref }) => `Sorry, something went wrong. Please try again later. Ref ${ref}.`,
    ms: ({ ref }) => `Maaf, berlaku ralat. Sila cuba sebentar lagi. Ruj. ${ref}.`,
  },
  approved: {
    en: ({ ref, role }) => `Your access request ${ref} is approved. Role: ${role}. Send MENU to see your commands.`,
    ms: ({ ref, role }) => `Permohonan akses ${ref} anda telah diluluskan. Peranan: ${role}. Hantar BANTUAN untuk melihat arahan anda.`,
  },
  rejected: {
    en: ({ ref }) => `Your access request ${ref} was not approved. Please contact your admin.`,
    ms: ({ ref }) => `Permohonan akses ${ref} anda tidak diluluskan. Sila hubungi pentadbir anda.`,
  },
  expired: {
    en: ({ ref }) => `Your access request ${ref} expired before it was decided. Send JOIN to try again.`,
    ms: ({ ref }) => `Permohonan akses ${ref} anda telah tamat tempoh sebelum diputuskan. Hantar DAFTAR untuk cuba lagi.`,
  },
  langSet: {
    en: () => 'Language set to English.',
    ms: () => 'Bahasa ditukar kepada Bahasa Melayu.',
  },
  userNotice: {
    en: ({ name, role }) => `Hi ${name}, you're registered (${role}). Send MENU for the commands you can use.`,
    ms: ({ name, role }) => `Hai ${name}, anda telah berdaftar (${role}). Hantar BANTUAN untuk arahan yang boleh anda gunakan.`,
  },
  // Feature 003 (specs/003-teams-messaging/contracts/whatsapp.md). `team` is the team's stored spelling.
  teamStopped: {
    en: ({ team }) => `You will no longer get messages for ${team}. Send START ${team} to get them again.`,
    ms: ({ team }) => `Anda tidak akan menerima mesej untuk ${team} lagi. Hantar MULA ${team} untuk menerimanya semula.`,
  },
  teamStarted: {
    en: ({ team }) => `You will get messages for ${team} again.`,
    ms: ({ team }) => `Anda akan menerima mesej untuk ${team} semula.`,
  },
  // teams: [{ name, stopped }], only the user's own teams.
  teamList: {
    en: ({ teams }) => `Your teams: ${teams.map(t => (t.stopped ? `${t.name} (stopped)` : t.name)).join(', ')}. To stop one, send STOP <team name>.`,
    ms: ({ teams }) => `Pasukan anda: ${teams.map(t => (t.stopped ? `${t.name} (dihentikan)` : t.name)).join(', ')}. Untuk berhenti, hantar BERHENTI <nama pasukan>.`,
  },
  teamNotMember: {
    en: ({ name }) => `You're not in a team called ${name}.`,
    ms: ({ name }) => `Anda bukan ahli pasukan ${name}.`,
  },
  teamNone: {
    en: () => 'You\'re not in any team.',
    ms: () => 'Anda tidak berada dalam mana-mana pasukan.',
  },
  // Feature 004 (specs/004-command-gateway/contracts/whatsapp.md "Replies"). Nothing from an upstream's errors is ever
  // placed in these; `value` is the first 20 characters of what the user typed.
  cmdUsage: {
    en: ({ usage, example }) => `Usage: ${usage}${example ? `\ne.g. ${example}` : ''}`,
    ms: ({ usage, example }) => `Cara guna: ${usage}${example ? `\ncth. ${example}` : ''}`,
  },
  cmdBadValue: {
    en: ({ value, label }) => `"${value}" is not valid for ${label}.`,
    ms: ({ value, label }) => `"${value}" tidak sah untuk ${label}.`,
  },
  cmdUnknownValue: {
    en: ({ value, suggestions }) => `"${value}" is not known.${suggestions.length ? ` Did you mean: ${suggestions.join(', ')}?` : ''}`,
    ms: ({ value, suggestions }) => `"${value}" tidak diketahui.${suggestions.length ? ` Maksud anda: ${suggestions.join(', ')}?` : ''}`,
  },
  cmdNotAllowed: same(() => 'You are not allowed to use this command.'),
  cmdDeviceBusy: {
    en: ({ waitS }) => `This device is busy. Try again in ${waitS} seconds.`,
    ms: ({ waitS }) => `Peranti ini sedang sibuk. Cuba lagi dalam ${waitS} saat.`,
  },
  cmdBusy: {
    en: ({ ref }) => `The bot is busy. Please try again in a moment. Ref ${ref}.`,
    ms: ({ ref }) => `Bot sedang sibuk. Sila cuba sebentar lagi. Ruj. ${ref}.`,
  },
  cmdRateMinute: {
    en: ({ waitS }) => `Too many requests. Try again in ${waitS} seconds.`,
    ms: ({ waitS }) => `Terlalu banyak permintaan. Cuba lagi dalam ${waitS} saat.`,
  },
  cmdRateDay: {
    en: () => 'You have reached today\'s limit. Try again tomorrow.',
    ms: () => 'Anda telah mencapai had hari ini. Cuba lagi esok.',
  },
  cmdError: {
    en: ({ ref }) => `Sorry, could not get this now. Ref ${ref}.`,
    ms: ({ ref }) => `Maaf, tidak dapat diperoleh sekarang. Ruj. ${ref}.`,
  },
  cmdNoData: {
    en: () => 'No data found.',
    ms: () => 'Tiada data ditemui.',
  },
  cmdFile: {
    en: () => 'Result is long, sent as a file.',
    ms: () => 'Keputusan panjang, dihantar sebagai fail.',
  },
  menuHeader: {
    en: () => 'AlphaBot commands for your role:',
    ms: () => 'Arahan AlphaBot untuk peranan anda:',
  },
  menuLine: {
    en: ({ usage, description, example }) => `• ${usage}: ${description}${example ? ` e.g. ${example}` : ''}`,
    ms: ({ usage, description, example }) => `• ${usage}: ${description}${example ? ` cth. ${example}` : ''}`,
  },
  menuEmpty: {
    en: () => 'No commands are available to your role yet. Please ask an admin.',
    ms: () => 'Belum ada arahan untuk peranan anda. Sila minta pentadbir.',
  },
  menuFile: {
    en: () => 'Your command list is long, sent as a file.',
    ms: () => 'Senarai arahan anda panjang, dihantar sebagai fail.',
  },
});

// staff(key, lang, vars): the text in `lang`, English when the language is unknown.
function staff(key, lang, vars = {}) {
  const entry = STAFF[key];
  if (!entry) throw new TypeError(`messages: unknown text ${key}`);
  return entry[LANGS.includes(lang) ? lang : 'en'](vars);
}

const MYT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});
const malaysiaTime = date => `${MYT.format(date)} (MYT)`;

const GROUP = Object.freeze({
  // FR-022: the number is always masked here.
  summary: ({ ref, name, staffId, department, phone, reason, expiresAt }) => [
    `New access request ${ref}`,
    `Name: ${name}`,
    `Staff ID: ${staffId}`,
    `Department: ${department}`,
    `Number: ${maskPhone(`+${phone}`)}`,
    `Reason: ${reason}`,
    `Expires: ${malaysiaTime(expiresAt)}`,
    '',
    'Approvers: reply to this message with APPROVE [ROLE] or REJECT [reason],',
    `or type APPROVE ${ref} [ROLE] / REJECT ${ref} [reason]`,
  ].join('\n'),
  approved: ({ ref, role }) => `✅ ${ref} approved (${role}).`,
  rejected: ({ ref }) => `❌ ${ref} rejected.`,
  notFound: ({ ref }) => `${ref} was not found.`,
  roleRefused: ({ role }) => `Role ${role} can't be given here. Give it on the dashboard.`,
  already: ({ ref, status }) => `${ref} was already ${status}.`,
  expiredNotice: ({ ref }) => `${ref} expired without a decision.`,
  // Decisions by reply (Min, 2026-12-08).
  notASummary: () => 'Reply to a request summary, or type the ref: APPROVE RG-0042.',
  refMismatch: ({ quoted, typed }) => `You replied to ${quoted} but typed ${typed}. Use one of them.`,
});

function group(key, vars = {}) {
  const fn = GROUP[key];
  if (!fn) throw new TypeError(`messages: unknown group text ${key}`);
  return fn(vars);
}

// A team message as delivered (feature 003, FR-014): "[AlphaBot · NOC North, Field Ops]", a newline, the admin's text.
// English for everyone. The header stays under 120 characters; names that don't fit are cut with an ellipsis.
const HEADER_MAX = 119;
function teamHeader(names) {
  const head = '[AlphaBot · ';
  const room = HEADER_MAX - head.length - 1;
  const joined = Array.from(names.join(', '));
  const body = joined.length > room ? `${joined.slice(0, room - 1).join('')}…` : joined.join('');
  return `${head}${body}]`;
}
const teamMessage = (names, text) => `${teamHeader(names)}\n${text}`;

module.exports = { staff, group, teamHeader, teamMessage, HEADER_MAX, FIELD_LABELS, LANGS, malaysiaTime, STAFF_KEYS: Object.keys(STAFF), GROUP_KEYS: Object.keys(GROUP) };
