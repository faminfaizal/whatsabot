'use strict';
// Operator commands, run inside the running container with its app-account environment (contracts/operator.md §4):
//
//   sudo docker compose exec alphabot node cli.js verify-audit      [OPERATOR]
//
// verify-audit walks the whole audit chain (FR-036). Output is only the lines in the contract, or a generic error
// with a ref; never a credential, host, path or secret (FR-040). recover-owner arrives with T072.

const { loadConfig, ConfigError } = require('./lib/config');
const { createPool, DbConfigError } = require('./lib/db');
const { verifyAll } = require('./lib/audit');
const { newRef } = require('./lib/requestRef');
const { createLogger } = require('./lib/log');

const USAGE = 'usage: node cli.js verify-audit';

async function verifyAudit({ env, out, log, makePool }) {
  let pool;
  try {
    pool = makePool(loadConfig(env).db);
  } catch (err) {
    if (err instanceof ConfigError || err instanceof DbConfigError) { out(`error: ${err.message}`); return 1; }
    throw err;
  }
  try {
    const result = await verifyAll(pool);
    if (result.status === 'intact') {
      out(`intact (${result.rows} records)`);
      return 0;
    }
    out(`broken at record ${result.firstBadId} (${result.reason})`);
    return 1;
  } catch (err) {
    const ref = newRef();
    log.error(`verify-audit failed (${err.code || err.name})`, ref);
    out(`error: could not read the audit log (ref ${ref})`);
    return 1;
  } finally {
    await Promise.resolve(pool.end()).catch(() => {});
  }
}

async function run(argv, { env = process.env, out = line => console.log(line), log = createLogger(), makePool = createPool } = {}) {
  const [command, ...rest] = argv;
  if (command === 'verify-audit' && rest.length === 0) return verifyAudit({ env, out, log, makePool });
  out(USAGE);
  return 1;
}

if (require.main === module) {
  run(process.argv.slice(2)).then(code => { process.exitCode = code; },
    () => { console.log('error: failed'); process.exitCode = 1; });
}

module.exports = { run };
