'use strict';
// The same store contract as test/unit/fakeStore.test.js, against real MySQL as alphabot_app.
const test = require('node:test');
const h = require('./harness');
const { storeContract } = require('../helpers/storeContract');
const { adminStore } = require('../../lib/adminStore');

let pool;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

storeContract(test, { getStore: () => adminStore, getX: () => pool });
