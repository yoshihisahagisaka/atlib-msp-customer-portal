const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');

const host = '127.0.0.1';
const port = 55432;
const database = 'secure_guard_staging';
const role = 'secure_guard_migration_staging';
const runtimeRole = 'secure_guard_runtime_staging';
const overageRole = 'secure_guard_overage_staging';
const password = 'local_ci_fixture_password_not_a_secret';
const image = 'secure-guard-migration-ci:current';
const approvedManifest = require('../../migration-manifests/secure-guard-staging-001-005.json');

function client(databaseName = 'postgres') {
  return new Client({ host, port, database: databaseName, user: 'postgres', password });
}

function runImage(overrides = {}, targetImage = image) {
  const environment = {
    SECURE_GUARD_DB_MODE: 'dedicated',
    SECURE_GUARD_DB_HOST: host,
    SECURE_GUARD_DB_PORT: String(port),
    SECURE_GUARD_DB_NAME: database,
    SECURE_GUARD_MIGRATION_DB_USER: role,
    SECURE_GUARD_MIGRATION_DB_PASSWORD: password,
    SECURE_GUARD_MIGRATION_APPROVED: 'true',
    SECURE_GUARD_MIGRATION_TARGET_CONFIRMATION:
      'msp-zabbix:asia-northeast1:secumie-sg-shared-staging-db/secure_guard_staging',
    ...overrides,
  };
  const args = ['run', '--rm', '--network', 'host', '--entrypoint', 'node'];
  for (const [key, value] of Object.entries(environment)) args.push('-e', `${key}=${value}`);
  args.push(targetImage, 'dist-secure-guard-migration/migrations/secure_guard_runner.js');
  return spawnSync('docker', args, { encoding: 'utf8', timeout: 30000 });
}

test('dedicated migration images apply 001-005 and upgrade to 006 in owner-aligned fixture', { timeout: 150000 }, async () => {
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.CI, 'true');
  assert.equal(process.env.SECURE_GUARD_MIGRATION_IMAGE_E2E_ENABLED, 'true');
  const admin = client();
  await admin.connect();
  try {
    const runtimeIdentity = spawnSync('docker', [
      'run', '--rm', '--entrypoint', 'node', image, '-e',
      "console.log(JSON.stringify({version:process.versions.node,uid:process.getuid(),dependencies:require('/app/package.json').dependencies}))",
    ], { encoding: 'utf8', timeout: 10000 });
    assert.equal(runtimeIdentity.status, 0, `node command must run in hardened image: ${runtimeIdentity.stderr}`);
    const identity = JSON.parse(runtimeIdentity.stdout.trim());
    assert.match(identity.version, /^24\./);
    assert.notEqual(identity.uid, 0);
    assert.deepEqual(identity.dependencies, { pg: '8.22.0' });

    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1', [database]);
    await admin.query(`DROP DATABASE IF EXISTS ${database}`);
    await admin.query(`DROP ROLE IF EXISTS ${runtimeRole}`);
    await admin.query(`DROP ROLE IF EXISTS ${overageRole}`);
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${password}'`);
    await admin.query(`CREATE ROLE ${runtimeRole} LOGIN NOINHERIT PASSWORD '${password}'`);
    await admin.query(`CREATE ROLE ${overageRole} LOGIN NOINHERIT PASSWORD '${password}'`);
    await admin.query(`CREATE DATABASE ${database} OWNER postgres`);
    const bootstrap = client(database);
    await bootstrap.connect();
    try {
      await bootstrap.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
      await bootstrap.query(`REVOKE ALL ON SCHEMA public FROM PUBLIC`);
      await bootstrap.query(`GRANT CONNECT ON DATABASE ${database} TO ${role}, ${runtimeRole}, ${overageRole}`);
      await bootstrap.query(`GRANT CREATE ON DATABASE ${database} TO ${role}`);
      await bootstrap.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${role}`);
    } finally { await bootstrap.end(); }

    const wrongTarget = runImage({ SECURE_GUARD_DB_NAME: 'postgres' });
    assert.notEqual(wrongTarget.status, 0, 'wrong target must stop before database access');
    const noLedgerInPostgres = await admin.query(
      "SELECT to_regclass('public.secure_guard_schema_migrations')::text AS ledger",
    );
    assert.equal(noLedgerInPostgres.rows[0].ledger, null);

    const first = runImage();
    assert.equal(first.status, 0, `container migration must pass: ${first.stderr}`);
    assert.match(first.stdout, /secure_guard_migration_manifest_verified/);
    assert.match(first.stdout, /applied: 005_runtime_overage_privileges\.sql/);

    const replay = runImage();
    assert.equal(replay.status, 0, `container replay must pass: ${replay.stderr}`);
    assert.match(replay.stdout, /skip verified: 001_identity_scope_baseline\.sql/);

    const migrated = client(database);
    await migrated.connect();
    try {
      const ledger = await migrated.query(
        'SELECT filename, sha256 FROM secure_guard_schema_migrations ORDER BY filename',
      );
      assert.equal(ledger.rowCount, 5);
      assert.deepEqual(ledger.rows.map((row) => row.filename), [
        '001_identity_scope_baseline.sql',
        '002_overage_alerts.sql',
        '003_license_alert_snapshot.sql',
        '004_agent_uninstall_claims.sql',
        '005_runtime_overage_privileges.sql',
      ]);
      assert.deepEqual(
        ledger.rows.map((row) => row.sha256),
        approvedManifest.migrations.map((entry) => entry.sha256),
      );
      // The real 005 warning does not mean schema USAGE was granted.
      const missing = await migrated.query("SELECT has_schema_privilege($1,'public','USAGE') AS r, has_schema_privilege($2,'public','USAGE') AS o", [runtimeRole, overageRole]);
      assert.deepEqual(missing.rows[0], { r: false, o: false });
      // Replay the separately approved owner-side correction in this isolated fixture only.
      await migrated.query(`GRANT USAGE ON SCHEMA public TO ${runtimeRole}, ${overageRole}`);
      const privilegeContract = await migrated.query(`SELECT
        has_schema_privilege($1, 'public', 'USAGE') AS runtime_usage,
        has_table_privilege($1, 'public.portal_users', 'SELECT') AS runtime_users_select,
        has_table_privilege($1, 'public.secure_guard_schema_migrations', 'SELECT') AS runtime_ledger_select,
        has_schema_privilege($2, 'public', 'USAGE') AS overage_usage,
        has_table_privilege($2, 'public.customer_organizations', 'SELECT') AS overage_org_select,
        has_table_privilege($2, 'public.portal_users', 'SELECT') AS overage_users_select,
        has_table_privilege($2, 'public.secure_guard_overage_alerts', 'DELETE') AS overage_alert_delete
      `, [runtimeRole, overageRole]);
      assert.deepEqual(privilegeContract.rows[0], {
        runtime_usage: true,
        runtime_users_select: true,
        runtime_ledger_select: false,
        overage_usage: true,
        overage_org_select: true,
        overage_users_select: false,
        overage_alert_delete: false,
      });

      const image006 = 'secure-guard-migration-ci:006';
      const manifest006 = '/app/migration-manifests/secure-guard-staging-001-006.json';
      const denied = runImage({ SECURE_GUARD_MIGRATION_MANIFEST: manifest006 }, image006);
      assert.notEqual(denied.status, 0, 'general migration approval cannot authorize 006');
      const wrongRoute = runImage({ SECURE_GUARD_MIGRATION_MANIFEST: manifest006,
        SECURE_GUARD_MFA_STAGING_006_APPROVED: 'true' }, image006);
      assert.notEqual(wrongRoute.status, 0, 'real route cannot use isolated fixture port');
      const before006 = await migrated.query('SELECT filename, sha256 FROM secure_guard_schema_migrations ORDER BY filename');
      assert.deepEqual(before006.rows, ledger.rows);
      const apply006 = runImage({
        SECURE_GUARD_MIGRATION_MANIFEST: manifest006, SECURE_GUARD_MFA_OFFLINE_006: 'true',
        CI: 'true', NODE_ENV: 'test',
      }, image006);
      assert.equal(apply006.status, 0, `006 image must pass on isolated fixture: ${apply006.stderr}`);
      assert.match(apply006.stdout, /applied: 006_mfa_identity\.sql/);
      assert.match(apply006.stdout, /skip verified: 005_runtime_overage_privileges\.sql/);
      const after006 = await migrated.query('SELECT filename, sha256 FROM secure_guard_schema_migrations ORDER BY filename');
      assert.deepEqual(after006.rows, require('../../migration-manifests/secure-guard-staging-001-006.json').migrations.map(({filename,sha256}) => ({filename,sha256})));
      const acl006 = await migrated.query(`SELECT bool_and(
        has_table_privilege($1,t,p) = (p IN ('SELECT','INSERT','UPDATE','DELETE'))
        AND NOT has_table_privilege($2,t,p)
        AND NOT has_table_privilege($1,t,p || ' WITH GRANT OPTION')
      ) AS ok FROM unnest(ARRAY['public.secure_guard_mfa_settings','public.secure_guard_mfa_challenges','public.secure_guard_mfa_recovery_codes']) AS tables(t)
      CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS privileges(p)`, [runtimeRole, overageRole]);
      assert.equal(acl006.rows[0].ok, true);
    } finally {
      await migrated.end();
    }
  } finally {
    await admin.end();
  }
});
