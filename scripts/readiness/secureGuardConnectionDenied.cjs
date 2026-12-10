'use strict';

const { Client } = require('pg');

const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`MISSING_ENV:${name}`);
  return value;
};

async function main() {
  const expectedDatabase = required('SG_DENY_DATABASE');
  const expectedUser = required('SG_DENY_USER');
  const client = new Client({
    host: required('SG_DENY_HOST'),
    port: Number(required('SG_DENY_PORT')),
    database: expectedDatabase,
    user: expectedUser,
    password: required('SG_DENY_PASSWORD'),
    ssl: {
      ca: required('SG_DENY_CA_PEM'),
      rejectUnauthorized: true,
      // Match libpq verify-ca over the approved loopback tunnel: validate the
      // certificate chain, while the fixed instance/tunnel gate binds target.
      checkServerIdentity: () => undefined,
    },
    connectionTimeoutMillis: 8_000,
    application_name: 'secure-guard-production-denial-acceptance',
  });
  let closed = false;
  const close = async () => {
    let timer;
    try {
      await Promise.race([
        client.end(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('CONNECTION_CLOSE_TIMEOUT')), 5_000); }),
      ]);
      closed = true;
    } finally { if (timer) clearTimeout(timer); }
  };
  try {
    await client.connect();
    process.stderr.write('SG_DENY_STOP:CONNECTION_ALLOWED\n');
    process.exitCode = 1;
  } catch (error) {
    const code = error && error.code;
    const severity = error && error.severity;
    if (code !== '42501' || severity !== 'FATAL') {
      process.stderr.write(`SG_DENY_STOP:${code || 'UNKNOWN'}:${severity || 'UNKNOWN'}\n`);
      process.exitCode = 1;
      return;
    }
    let closeError;
    try { await close(); } catch (error) { closeError = error; }
    if (closeError) throw new Error('CONNECTION_CLOSE_FAILED');
    process.stdout.write(JSON.stringify({ result: 'DENIED', code, severity, database: expectedDatabase, user: expectedUser }) + '\n');
    return;
  } finally {
    if (!closed) await close();
  }
}

main().catch((error) => {
  process.stderr.write(`SG_DENY_STOP:${error.message || 'UNEXPECTED'}\n`);
  process.exitCode = 1;
});
