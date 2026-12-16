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

function runStaging(envOverrides = {}) {
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    SECURE_GUARD_STAGING_ISOLATED: 'true',
    SECURE_GUARD_DB_MODE: 'dedicated',
    SECURE_GUARD_DB_REQUIRE_DEDICATED: 'true',
    SECURE_GUARD_DB_NAME: 'secure_guard_staging',
    SECURE_GUARD_DB_HOST: '127.0.0.1',
    SECURE_GUARD_DB_USER: 'secure_guard_runtime_staging',
    SECURE_GUARD_DB_PASSWORD: 'local-synthetic-password',
    SECURE_GUARD_JWT_SECRET: 'local-synthetic-session-key-for-test-only-48chars',
    SECURE_GUARD_BASE_URL: 'https://secure-guard.example.test/',
    ...envOverrides,
  };
  // Nothing from Portal, Zabbix, Google OAuth, SMTP, DNSFilter, or cloud Secrets is inherited.
  return spawn(process.execPath, [path.join(__dirname, '../dist/server.js')], {
    cwd: path.join(__dirname, '..'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitReady(url, child) {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error('Staging server exited before readiness');
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(250) });
      if (response.status === 200) return;
    } catch { /* only loopback readiness polling */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Staging server never became ready');
}

async function stop(child) {
  if (child.exitCode !== null) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Staging server did not stop'));
    }, 3000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (code === 0 || signal === 'SIGTERM') resolve();
      else reject(new Error(`Staging stop failed: ${code} ${signal}`));
    });
    child.kill('SIGTERM');
  });
}

test('one shared Secure Guard process starts without Portal/Zabbix/SMTP/OAuth and denies unsafe routes', async () => {
  const port = await unusedPort();
  const child = runStaging({ PORT: String(port) });
  let errorOutput = '';
  child.stderr.on('data', (chunk) => { errorOutput += String(chunk); });
  child.stdout.resume();
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitReady(`${base}/healthz`, child);
    const root = await fetch(base, { redirect: 'manual' });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/secure-guard-login.html');
    assert.equal((await fetch(`${base}/secure-guard-login.html`)).status, 200);
    // Public assets are an explicit Secure Guard allowlist, not the entire legacy Portal directory.
    for (const url of ['/css/style.css', '/js/secureGuard.js', '/js/secureGuardHome.js', '/js/secureGuardAdmin.js', '/js/vendor/qrcode-generator-2.0.4.js']) {
      assert.equal((await fetch(base + url)).status, 200, url);
    }
    for (const url of ['/js/api.js', '/js/not-a-guard-script.js', '/secure-guard-accept.html']) {
      assert.equal((await fetch(base + url)).status, 404, url);
    }
    assert.equal((await fetch(`${base}/secure-guard-home.html`)).status, 401);
    assert.equal((await fetch(`${base}/secure-guard-admin.html`)).status, 401);
    for (const url of ['/secure-guard-admin-manual.html', '/secure-guard-customer-manual.html']) {
      const response = await fetch(base + url);
      assert.equal(response.status, 401, url);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await response.json(), { error: 'AUTH_REQUIRED' });
    }

    // Legacy Portal and legacy admin endpoints are never mounted in this mode.
    for (const url of ['/login.html', '/api/auth/me', '/api/hosts', '/api/admin/settings', '/admin/settings.html']) {
      assert.equal((await fetch(base + url)).status, 404, url);
    }
    assert.equal((await fetch(`${base}/api/secure-guard/overview`)).status, 401);
    // No upstream credential means a forged client cannot read any customer inventory.
    for (const url of [
      '/api/secure-guard/admin/dnsfilter/organizations',
      '/api/secure-guard/admin/organizations/00000000-0000-4000-8000-000000000000/sites',
      '/api/secure-guard/agents/00000000-0000-4000-8000-000000000000/queued-uninstall',
      '/api/secure-guard/memberships/invitations',
      '/api/secure-guard/auth/invitations/accept',
      '/api/secure-guard/auth/mfa/recovery',
      '/api/secure-guard/auth/mfa/reauth/start',
      '/api/secure-guard/auth/mfa/reauth/verify',
      '/api/secure-guard/memberships/00000000-0000-4000-8000-000000000002/mfa/reset',
    ]) {
      const response = await fetch(base + url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      assert.equal(response.status, 503, url);
      assert.deepEqual(await response.json(), { error: 'SECURE_GUARD_STAGING_WRITES_DISABLED' });
    }
    assert.equal(errorOutput, '');
  } finally {
    await stop(child);
  }
});

test('isolated Staging fails closed when dedicated mode or its own JWT secret is missing', async () => {
  for (const override of [
    { SECURE_GUARD_DB_MODE: 'legacy' },
    { SECURE_GUARD_DB_REQUIRE_DEDICATED: 'false' },
    { SECURE_GUARD_JWT_SECRET: '' },
    { SECURE_GUARD_BASE_URL: 'http://example.test/' },
  ]) {
    const child = runStaging({ PORT: '0', ...override });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.stdout.resume();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Fail-closed startup hung')); }, 5000);
      child.once('exit', (code) => { clearTimeout(timer); assert.notEqual(code, 0); resolve(); });
    });
    assert.match(stderr, /Fatal startup error:/);
  }
});

const stagingMfaEnv = {
  SECURE_GUARD_STAGING_MFA_ENABLED: 'true',
  SECURE_GUARD_STAGING_MFA_TARGET_CONFIRMATION:
    'msp-zabbix:asia-northeast1:secumie-sg-shared-staging-db/secure_guard_staging',
  K_SERVICE: 'secure-guard-staging',
  SECURE_GUARD_MFA_ENCRYPTION_KEY_V1: Buffer.alloc(32, 1).toString('base64'),
  SECURE_GUARD_MFA_OTP_PEPPER: Buffer.alloc(32, 2).toString('base64'),
  SECURE_GUARD_STAGING_SMTP_USER: 'synthetic-unused',
  SECURE_GUARD_STAGING_SMTP_PASSWORD: 'synthetic-unused',
};

test('explicit Staging MFA profile admits only fixed auth routes without external credentials or calls', async () => {
  const port = await unusedPort();
  const child = runStaging({ ...stagingMfaEnv, PORT: String(port) });
  child.stdout.resume();
  child.stderr.resume();
  const base = `http://127.0.0.1:${port}`;
  const post = (url) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  try {
    await waitReady(base + '/healthz', child);
    assert.equal((await fetch(base + '/secure-guard-accept.html')).status, 200);
    for (const suffix of [
      'invitations/accept', 'mfa/verify', 'mfa/enroll/start',
      'mfa/enroll/verify', 'mfa/email/resend', 'mfa/recovery',
    ]) {
      const response = await post('/api/secure-guard/auth/' + suffix);
      assert.equal(response.status, 400, suffix);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    for (const url of [
      '/api/secure-guard/auth/mfa/reauth/start',
      '/api/secure-guard/auth/mfa/reauth/verify',
      '/api/secure-guard/memberships/00000000-0000-4000-8000-000000000002/mfa/reset',
    ]) assert.equal((await post(url)).status, 401, url);
    for (const url of [
      '/api/secure-guard/admin/dnsfilter/organizations',
      '/api/secure-guard/agents/00000000-0000-4000-8000-000000000000/queued-uninstall',
      '/api/secure-guard/memberships/invitations',
      '/api/secure-guard/memberships/00000000-0000-4000-8000-000000000002/revoke',
    ]) assert.equal((await post(url)).status, 503, url);
    assert.equal((await fetch(base + '/api/hosts')).status, 404);
  } finally {
    await stop(child);
  }
});

test('explicit Staging MFA fails closed on incorrect target, principal or absent secret', async () => {
  for (const override of [
    { K_SERVICE: 'production' },
    { SECURE_GUARD_STAGING_MFA_TARGET_CONFIRMATION: '' },
    { SECURE_GUARD_DB_NAME: 'other_database' },
    { SECURE_GUARD_DB_USER: 'secure_guard_migration_staging' },
    { SECURE_GUARD_DB_HOST: 'other.example.test' },
    { SECURE_GUARD_DB_PORT: '55432' },
    { SECURE_GUARD_MFA_OFFLINE_E2E: 'true' },
    { SECURE_GUARD_MFA_ENCRYPTION_KEY_V1: '' },
    { SECURE_GUARD_MFA_OTP_PEPPER: '' },
    { SECURE_GUARD_STAGING_SMTP_PASSWORD: '' },
  ]) {
    const child = runStaging({ ...stagingMfaEnv, PORT: '0', ...override });
    child.stderr.resume();
    child.stdout.resume();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Expected startup rejection')); }, 5000);
      child.once('exit', (code) => { clearTimeout(timer); assert.notEqual(code, 0); resolve(); });
    });
  }
});

test('sandbox mailer rejects all non-synthetic and multi-address recipients before SMTP', async () => {
  const { createStagingMfaMailer } = require('../dist/secureGuardStagingRuntime.js');
  const mailer = createStagingMfaMailer(stagingMfaEnv);
  for (const to of ['customer@real.example', 'a@example.test,b@example.test', 'a@example.test.evil', 'name <a@example.test>', 'a@exampleXtest']) {
    await assert.rejects(mailer.sendSecureGuardMfaOtpEmail(to, '123456'), /STAGING_MFA_RECIPIENT_DENIED/);
    await assert.rejects(mailer.sendSecureGuardMfaResetEmail(to), /STAGING_MFA_RECIPIENT_DENIED/);
  }
});
