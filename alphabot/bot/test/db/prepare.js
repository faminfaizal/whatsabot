'use strict';
// Run by run.sh before the tests: applies the migrations, so run.sh can then apply deploy/mysql-grant-purge.sql
// (the grant needs the procedure from migration 003 to exist). The tests' own migrateOnce() then skips them all.
const h = require('./harness');

h.migrateOnce(line => console.log(`migrate: ${line}`)).then(code => { process.exitCode = code; }, () => { process.exitCode = 1; });
