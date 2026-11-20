'use strict';
const test = require('node:test');
const { storeContract } = require('../helpers/storeContract');
const { createFakeStore } = require('../helpers/fakeStore');

const store = createFakeStore();
storeContract(test, { getStore: () => store, getX: () => null });
