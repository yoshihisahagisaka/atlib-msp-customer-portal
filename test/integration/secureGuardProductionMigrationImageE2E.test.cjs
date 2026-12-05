'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');

const host = '127.0.0.1';
const port = 55432;
const password = 'local_ci_fixture_password_not_a_secret';
const database = 'secure_guard';
const roles = {
  runtime: 'secure_guard_runtime_prod',
  overage: 'secure_guard_overage_prod',
  migration: 'secure_guard_migration_prod',
};
const insightRoles = [
  'secumie_otp_prod', 'secumie_pira_prod', 'secumie_admin_prod',
  'secumie_migration_prod', 'secumie_maintenance_prod',
  'secumie_general_migration_prod', 'secumie_general_staff_prod',
  'secumie_general_writer_prod',
];
const image = 'secure-guard-migration-ci:production';
const manifest = require('../../migration-manifests/secure-guard-production-001-006.json');

function client(name = 'postgres') {
  return new Client({ host, port, database: name, user: 'postgres', password });
}

function runImage(overrides = {}) {
  const environment = {
    CI: 'true', NODE_ENV: 'test',
    SECURE_GUARD_DB_MODE: 'dedicated', SECURE_GUARD_DB_REQUIRE_DEDICATED: 'true',
    SECURE_GUARD_DB_HOST: host, SECURE_GUARD_DB_PORT: String(port),
    SECURE_GUARD_DB_NAME: database,
    SECURE_GUARD_MIGRATION_DB_USER: roles.migration,
    SECURE_GUARD_MIGRATION_DB_PASSWORD: password,
    SECURE_GUARD_MIGRATION_PROFILE: 'production',
    SECURE_GUARD_MIGRATION_APPROVED: 'true',
    SECURE_GUARD_MIGRATION_PRODUCTION_APPROVED: 'true',
    SECURE_GUARD_MIGRATION_OFFLINE_CI: 'true',
    SECURE_GUARD_MIGRATION_TARGET_CONFIRMATION:
      'msp-zabbix:asia-northeast1:secumie-sg-shared-prod-db/secure_guard',
    ...overrides,
  };
  const args = ['run', '--rm', '--network', 'host', '--entrypoint', 'node'];
  for (const [key, value] of Object.entries(environment)) args.push('-e', `${key}=${value}`);
  args.push(image, 'dist-secure-guard-migration/migrations/secure_guard_runner.js');
  return spawnSync('docker', args, { encoding: 'utf8', timeout: 45_000 });
}

test('Production image applies fixed 001-006 only to an empty isolated PostgreSQL 16 database',
  { timeout: 180_000 }, async () => {
    assert.equal(process.platform, 'linux');
    assert.equal(process.env.CI, 'true');
    assert.equal(process.env.SECURE_GUARD_PROD_MIGRATION_IMAGE_E2E_ENABLED, 'true');
    const admin = client();
    await admin.connect();
    try {
      await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ANY($1)',
        [[database, 'secumie_insight', 'secumie_general']]);
      for (const name of [database, 'secumie_insight', 'secumie_general']) {
        await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      }
      for (const name of [...Object.values(roles), ...insightRoles]) {
        await admin.query(`DROP ROLE IF EXISTS ${name}`);
      }
      for (const [name, limit] of [[roles.runtime, 2], [roles.overage, 2], [roles.migration, 1]]) {
        await admin.query(`CREATE ROLE ${name} LOGIN NOINHERIT CONNECTION LIMIT ${limit} PASSWORD '${password}'`);
      }
      for (const name of insightRoles) {
        await admin.query(`CREATE ROLE ${name} LOGIN NOINHERIT CONNECTION LIMIT 1 PASSWORD '${password}'`);
      }
      await admin.query('CREATE DATABASE secumie_insight OWNER postgres');
      await admin.query('CREATE DATABASE secumie_general OWNER postgres');
      await admin.query(`CREATE DATABASE ${database} OWNER postgres`);
      await admin.query('REVOKE ALL ON DATABASE secumie_insight FROM PUBLIC');
      await admin.query('REVOKE ALL ON DATABASE secumie_general FROM PUBLIC');
      await admin.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
      await admin.query(`GRANT CONNECT ON DATABASE secumie_insight TO ${insightRoles.slice(0, 5).join(',')}`);
      await admin.query(`GRANT CONNECT ON DATABASE secumie_general TO ${insightRoles.slice(5).join(',')}`);
      await admin.query(`GRANT CONNECT ON DATABASE ${database} TO ${Object.values(roles).join(',')}`);
      await admin.query(`GRANT CREATE ON DATABASE ${database} TO ${roles.migration}`);
      const target = client(database);
      await target.connect();
      try {
        await target.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
        await target.query(`GRANT USAGE ON SCHEMA public TO ${Object.values(roles).join(',')}`);
        await target.query(`GRANT CREATE ON SCHEMA public TO ${roles.migration}`);
      } finally { await target.end(); }

      const mixed = runImage({ CLOUD_RUN_JOB: 'secure-guard-db-migrate-prod-once' });
      assert.notEqual(mixed.status, 0, 'offline and Cloud Run flags must not be mixed');
      const before = client(database);
      await before.connect();
      assert.equal((await before.query("SELECT count(*)::int c FROM pg_tables WHERE schemaname='public'"))
        .rows[0].c, 0);
      await before.end();

      const first = runImage();
      assert.equal(first.status, 0, `Production migration must pass: ${first.stderr}`);
      assert.match(first.stdout, /secure_guard_migration_manifest_verified/);
      assert.match(first.stdout, /applied: 006_mfa_identity\.sql/);

      const migrated = client(database);
      await migrated.connect();
      try {
        const ledger = await migrated.query(
          'SELECT filename, sha256 FROM secure_guard_schema_migrations ORDER BY filename');
        assert.deepEqual(ledger.rows, manifest.migrations.map(({ filename, sha256 }) => ({ filename, sha256 })));
        const tables = await migrated.query(
          "SELECT count(*)::int c FROM pg_tables WHERE schemaname='public'");
        assert.equal(tables.rows[0].c, 13, '12 business tables plus the dedicated ledger');
        const owners = await migrated.query(`SELECT bool_and(pg_get_userbyid(c.relowner)=$1) ok
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relkind IN ('r','S','i')`, [roles.migration]);
        assert.equal(owners.rows[0].ok, true);
        const rights = await migrated.query(`SELECT
          has_table_privilege($1,'public.portal_users','SELECT,INSERT,UPDATE,DELETE') runtime_crud,
          NOT has_table_privilege($1,'public.secure_guard_schema_migrations','SELECT') runtime_no_ledger,
          has_table_privilege($2,'public.secure_guard_overage_alerts','SELECT,INSERT,UPDATE') overage_positive,
          NOT has_table_privilege($2,'public.secure_guard_overage_alerts','DELETE') overage_no_delete,
          NOT has_table_privilege($2,'public.secure_guard_mfa_settings','SELECT') overage_no_mfa,
          NOT has_schema_privilege($1,'public','CREATE') runtime_no_ddl,
          NOT has_schema_privilege($2,'public','CREATE') overage_no_ddl`,
        [roles.runtime, roles.overage]);
        assert.ok(Object.values(rights.rows[0]).every(Boolean));
      } finally { await migrated.end(); }

      const replay = runImage();
      assert.notEqual(replay.status, 0, 'Production partial/applied state must stop instead of replaying');
      const after = client(database);
      await after.connect();
      assert.equal((await after.query('SELECT count(*)::int c FROM secure_guard_schema_migrations')).rows[0].c, 6);
      await after.end();
    } finally {
      await admin.end();
    }
  });
