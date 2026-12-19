const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
function runProduction(overrides = {}) {
  return spawn(process.execPath, [path.join(__dirname, '../dist/server.js')], { cwd: path.join(__dirname, '..'), env: {
    PATH: process.env.PATH, NODE_ENV: 'production', SECURE_GUARD_PRODUCTION_ISOLATED: 'true',
    SECURE_GUARD_PRODUCTION_TARGET_CONFIRMATION: 'msp-zabbix:asia-northeast1:secumie-sg-shared-prod-db/secure_guard',
    SECURE_GUARD_DB_MODE: 'dedicated', SECURE_GUARD_DB_REQUIRE_DEDICATED: 'true', SECURE_GUARD_DB_NAME: 'secure_guard',
    SECURE_GUARD_DB_HOST: '127.0.0.1', SECURE_GUARD_DB_PORT: '5432', SECURE_GUARD_DB_USER: 'secure_guard_runtime_prod',
    SECURE_GUARD_DB_PASSWORD: 'synthetic-not-production', SECURE_GUARD_DB_MAX_CONNECTIONS: '2',
    SECURE_GUARD_JWT_SECRET: 'synthetic-production-session-key-for-tests-only', SECURE_GUARD_BASE_URL: 'https://secure-guard.example.test/',
    SECURE_GUARD_MFA_ENCRYPTION_KEY_V1: Buffer.alloc(32, 1).toString('base64'), SECURE_GUARD_MFA_OTP_PEPPER: Buffer.alloc(32, 2).toString('base64'),
    SECURE_GUARD_SMTP_HOST: 'smtp.example.test', SECURE_GUARD_SMTP_PORT: '587', SECURE_GUARD_SMTP_USER: 'synthetic',
    SECURE_GUARD_SMTP_PASSWORD: 'synthetic', SECURE_GUARD_SMTP_FROM: 'secure-guard@example.test',
    DNSFILTER_API_KEY: 'synthetic', DNSFILTER_MSP_ID: '11473', GCP_PROJECT_ID: 'msp-zabbix', ...overrides,
  }, stdio: ['ignore', 'pipe', 'pipe'] });
}
async function waitReady(url, child) {
  for (let i = 0; i < 80; i++) { if (child.exitCode !== null) throw new Error('production server exited');
    try { if ((await fetch(url, { signal: AbortSignal.timeout(250) })).status === 200) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50)); }
  throw new Error('production server not ready');
}
async function stop(child) { if (child.exitCode === null) { child.kill('SIGTERM'); await new Promise((resolve) => child.once('exit', resolve)); } }

test('production profile excludes legacy startup and defaults DNSFilter writes off', async () => {
  const port = await unusedPort(); const child = runProduction({ PORT: String(port) }); child.stdout.resume(); child.stderr.resume();
  const base = `http://127.0.0.1:${port}`;
  try { await waitReady(base + '/healthz', child);
    assert.equal((await fetch(base + '/secure-guard-login.html')).status, 200);
    for (const url of ['/login.html', '/api/auth/me', '/api/hosts', '/api/admin/settings']) assert.equal((await fetch(base + url)).status, 404, url);
    for (const url of ['/api/secure-guard/admin/dnsfilter/organizations', '/api/secure-guard/admin/organizations/00000000-0000-4000-8000-000000000000/sites']) {
      const response = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(response.status, 401, url); assert.deepEqual(await response.json(), { error: 'AUTH_REQUIRED' });
    }
    assert.equal((await fetch(base + '/api/secure-guard/overview')).status, 401);
    for (const url of ['/secure-guard-admin-manual.html', '/secure-guard-customer-manual.html']) {
      const response = await fetch(base + url);
      assert.equal(response.status, 401, url);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await response.json(), { error: 'AUTH_REQUIRED' });
    }
  } finally { await stop(child); }
});

test('production profile fails closed on target and secret contract drift', async () => {
  for (const values of [{ SECURE_GUARD_PRODUCTION_TARGET_CONFIRMATION: 'wrong' }, { SECURE_GUARD_DB_NAME: 'secure_guard_staging' },
    { SECURE_GUARD_DB_USER: 'secure_guard_runtime_staging' }, { SECURE_GUARD_MFA_OTP_PEPPER: '' }, { SECURE_GUARD_SMTP_HOST: '' },
    { DNSFILTER_MSP_ID: '999' }, { SECURE_GUARD_AGENT_UNINSTALL_ENABLED: 'true' }]) {
    const child = runProduction({ PORT: '0', ...values }); let stderr = ''; child.stderr.on('data', (x) => { stderr += String(x); }); child.stdout.resume();
    const code = await new Promise((resolve) => child.once('exit', resolve)); assert.notEqual(code, 0); assert.match(stderr, /Fatal startup error:/);
  }
});

test('Secure Guard manual routes reuse identity, distinguish MSP and active customer membership, and serve only fixed guides', async () => {
  const express = require('express');
  const cookieParser = require('cookie-parser');
  const fs = require('node:fs');
  const { registerSecureGuardManualPages } = require('../dist/secureGuardManualPages.js');
  const app = express();
  app.use(cookieParser());
  const identity = {
    verifySession(token) {
      if (token === 'invalid') throw new Error('invalid');
      return { userId: token, sessionVersion: 1 };
    },
    async verifyActiveSession(payload) {
      return payload.userId === 'inactive' ? null : { id: payload.userId };
    },
  };
  const repo = {
    async hasActiveMspAdminGrant(userId) { return userId === 'msp'; },
    async listActiveMemberships(userId) {
      if (userId === 'db-error') throw new Error('unavailable');
      return ['org-admin', 'operator', 'viewer'].includes(userId) ? [{ membershipId: 'synthetic', role: userId }] : [];
    },
  };
  registerSecureGuardManualPages(app, identity, repo);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const admin = '/secure-guard-admin-manual.html';
    const customer = '/secure-guard-customer-manual.html';
    const get = (url, user) => fetch(base + url, { headers: user ? { Cookie: `secure_guard_session=${user}` } : {} });
    const cases = [
      [admin, null, 401], [customer, null, 401],
      [admin, 'invalid', 401], [customer, 'invalid', 401],
      [admin, 'inactive', 403], [customer, 'inactive', 403],
      [admin, 'org-admin', 403], [admin, 'operator', 403], [admin, 'viewer', 403],
      [admin, 'msp', 200], [customer, 'org-admin', 200],
      [customer, 'operator', 200], [customer, 'viewer', 200],
      [customer, 'msp', 403], [customer, 'no-membership', 403],
      [customer, 'db-error', 503],
    ];
    for (const [route, user, status] of cases) {
      const response = await get(route, user);
      assert.equal(response.status, status, `${route} / ${user}`);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      if (status === 200) {
        assert.match(response.headers.get('content-type'), /^text\/html/);
        const body = await response.text();
        assert.match(body, /<nav[^>]*aria-label="目次"/);
        assert.doesNotMatch(body, /<script\b/i);
        assert.match(body, /やりたいことから探す/);
        assert.match(body, /サンプルデータ/);
        const images = [...body.matchAll(/<img src="data:image\/png;base64,([A-Za-z0-9+/=]+)" alt="[^"]+"/g)];
        assert.equal(images.length, 8);
        for (const [, encoded] of images) {
          const png = Buffer.from(encoded, 'base64');
          assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
          assert.ok(png.length > 1000);
          assert.ok(png.readUInt32BE(16) >= 250);
          assert.ok(png.readUInt32BE(20) >= 100);
        }
        for (const [, target] of body.matchAll(/href="#([^"]+)"/g)) assert.ok(body.includes('id="' + target + '"'), target);
        if (route === admin) {
          assert.match(body, /全体管理者マニュアル/);
          assert.match(body, /href="\/secure-guard-admin.html"/);
          assert.match(body, /割当数を転記/);
        } else {
          assert.match(body, /ご利用ガイド/);
          assert.match(body, /href="\/secure-guard-home.html"/);
          assert.match(body, /ご契約・料金・台数変更・解約のご案内/);
          assert.match(body, /最後の管理者は停止できません/);
          const visibleBody = body.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, "");
          assert.doesNotMatch(visibleBody, /app\.dnsfilter\.com|help\.dnsfilter\.com|仕入|MSP|Organization ID|全体管理者マニュアル/);
        }
      } else await response.arrayBuffer();
    }
    const adminHome = fs.readFileSync(path.join(__dirname, '../public/secure-guard-admin.html'), 'utf8');
    const customerHome = fs.readFileSync(path.join(__dirname, '../public/secure-guard-home.html'), 'utf8');
    assert.match(adminHome, /href="\/secure-guard-admin-manual.html"/);
    assert.match(customerHome, /href="\/secure-guard-customer-manual.html"/);
    assert.doesNotMatch(customerHome, /secure-guard-admin-manual/);
    assert.equal(fs.existsSync(path.join(__dirname, '../public/secure-guard-admin-manual.html')), false);
    assert.equal(fs.existsSync(path.join(__dirname, '../public/secure-guard-customer-manual.html')), false);
    const mutation = await fetch(base + admin, { method: 'POST', headers: { Cookie: 'secure_guard_session=msp' } });
    assert.equal(mutation.status, 404);
    await mutation.arrayBuffer();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
