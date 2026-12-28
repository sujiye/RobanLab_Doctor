'use strict';

const crypto = require('node:crypto');

const approved = c => ['hardware_approved', 'enabled'].includes(c.lifecycle);
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

function fail(code, statusCode = 428, extra = null) {
  const err = Object.assign(new Error(code), { code, statusCode });
  if (extra && typeof extra === 'object') err.extra = extra;
  throw err;
}

module.exports = { fail, approved, hash };
