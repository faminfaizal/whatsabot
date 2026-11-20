'use strict';
// A logger that records every line it would have printed, for assertions and leak scans.

const { createLogger } = require('../../lib/log');

function captureLog() {
  const lines = [];
  const log = createLogger({ write: (_level, line) => lines.push(line) });
  return { log, lines, text: () => lines.join('\n') };
}

module.exports = { captureLog };
