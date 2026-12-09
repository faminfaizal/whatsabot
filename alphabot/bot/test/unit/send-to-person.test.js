'use strict';
// Functional test: a team message goes to a person's number first; when WhatsApp refuses the number and their LID is on file, it
// goes once to their LID address instead (2026-12-09: sends to the number failed with a 500 while replies to the same people
// worked). Without a LID the delivery fails as before, and a number that works never uses the LID.
const test = require('node:test');
const assert = require('node:assert/strict');
const { teamsSetup } = require('../helpers/teamsApp');

const P = { lidOnly: '60111000001', fine: '60111000002', noLid: '60111000003' };
const LID = { lidOnly: '201000000000001', fine: '201000000000002' };
const jid = phone => `${phone}@s.whatsapp.net`;

test('a refused number falls back to the LID once; a working number never does; no LID means a failed delivery', async t => {
  const { h, call, addUser, addTeam, putTeams } = await teamsSetup(t);
  const team = await addTeam('NOC North');
  const ids = {
    lidOnly: await addUser({ phone: P.lidOnly, name: 'Ali Bakar', lid: LID.lidOnly }),
    fine: await addUser({ phone: P.fine, name: 'Siti Aminah', lid: LID.fine }),
    noLid: await addUser({ phone: P.noLid, name: 'Cheng Wei' }),
  };
  for (const id of Object.values(ids)) await putTeams(id, [team]);
  h.fb.settings.failJids = new Set([jid(P.lidOnly), jid(P.noLid)]);   // WhatsApp refuses these two number addresses

  const sent = await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: 'Maintenance at 22:00' });
  assert.equal(sent.status, 201);
  await h.drain(60_000);

  assert.deepEqual(h.fb.sent.map(s => s.jid).sort(), [jid(P.fine), `${LID.lidOnly}@lid`].sort(), 'one message each to the two reachable people');
  assert.ok(h.fb.sent.every(s => s.content.text.includes('Maintenance at 22:00')));
  assert.ok(!h.fb.sent.some(s => s.jid === `${LID.fine}@lid`), 'the working number never used the LID');

  assert.deepEqual(h.deliveriesOf(1).map(d => [d.userId, d.status, d.reason]).sort((a, b) => a[0] - b[0]), [
    [ids.lidOnly, 'sent', null], [ids.fine, 'sent', null], [ids.noLid, 'failed', 'send_failed']]);
  assert.match(h.cap.text(), /team send TS-1 ended finished sent=2 failed=1 skipped=0/);
  assert.equal(h.cap.text().match(/went to the LID address after the number address was refused/g).length, 1);
  for (const secret of [P.lidOnly, LID.lidOnly, 'Ali Bakar', 'Maintenance']) assert.ok(!h.cap.text().includes(secret), `log contains ${secret}`);
  assert.deepEqual(h.env.dropped, []);
});
