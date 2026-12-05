const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');

const host = '127.0.0.1';
const port = 55432;
const password = 'local_ci_fixture_password_not_a_secret';
const targetDatabase = 'secure_guard';
const isolatedDatabases = ['secumie_insight', 'secumie_general'];
const manager = 'secure_guard_prod_bootstrap_ci';
const targetRoles = [
  ['secure_guard_runtime_prod', 2],
  ['secure_guard_overage_prod', 2],
  ['secure_guard_migration_prod', 1],
];
const existingRoles = [
  'secumie_otp_prod', 'secumie_pira_prod', 'secumie_admin_prod',
  'secumie_migration_prod', 'secumie_maintenance_prod',
  'secumie_general_migration_prod', 'secumie_general_staff_prod',
  'secumie_general_writer_prod',
];
const existingRoleLimits = [6, 6, 40, 1, 1, 20, 15, 10];

function client(database = 'postgres', user = 'postgres') {
  return new Client({ host, port, database, user, password, connectionTimeoutMillis: 3000 });
}

function runBootstrap(overrides = {}) {
  const env = {
    ...process.env,
    SG_BOOTSTRAP_TARGET_CONFIRMATION:
      'msp-zabbix:asia-northeast1:secumie-sg-shared-prod-db/secure_guard',
    SG_CLOUD_SQL_INSTANCE: 'msp-zabbix:asia-northeast1:secumie-sg-shared-prod-db',
    SG_BOOTSTRAP_RECOVERY_APPROVED: 'false',
    DB_BOOTSTRAP_HOST: host,
    DB_BOOTSTRAP_PORT: String(port),
    DB_BOOTSTRAP_USER: 'postgres',
    DB_BOOTSTRAP_PASSWORD: password,
    SG_RUNTIME_DB_PASSWORD: password,
    SG_OVERAGE_DB_PASSWORD: password,
    SG_MIGRATION_DB_PASSWORD: password,
    CLOUD_SQL_PROXY_ADMIN_URL: 'http://127.0.0.1:9091/quitquitquit',
    SG_BOOTSTRAP_TEST_SKIP_PROXY_SHUTDOWN: 'true',
    SG_BOOTSTRAP_TEST_MAX_CONNECTIONS: '400',
    NODE_ENV: 'test',
    CI: 'true',
    ...overrides,
  };
  for (const [key, value] of Object.entries(env)) if (value === null) delete env[key];
  return spawnSync(process.execPath, ['dist/db/secureGuardProductionBootstrap.js'], {
    cwd: path.join(__dirname, '../..'), encoding: 'utf8', timeout: 30000,
    env,
  });
}

async function cleanup(admin) {
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = ANY($1::text[]) AND pid <> pg_backend_pid()`,
  [[targetDatabase, ...isolatedDatabases]]);
  for (const database of [targetDatabase, ...isolatedDatabases]) {
    await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  }
  for (const [name] of targetRoles) await admin.query(`DROP ROLE IF EXISTS ${name}`);
  for (const name of existingRoles) await admin.query(`DROP ROLE IF EXISTS ${name}`);
  await admin.query(`DROP ROLE IF EXISTS ${manager}`);
}

async function setup(admin) {
  await admin.query(`CREATE ROLE ${manager} LOGIN CREATEROLE CREATEDB PASSWORD '${password}'`);
  for (const [index, name] of existingRoles.entries()) {
    await admin.query(`CREATE ROLE ${name} LOGIN NOINHERIT CONNECTION LIMIT ${existingRoleLimits[index]}`);
  }
  for (const database of isolatedDatabases) {
    await admin.query(`CREATE DATABASE ${database}`);
    await admin.query(`REVOKE CONNECT ON DATABASE ${database} FROM PUBLIC`);
  }
  await admin.query(`GRANT CONNECT ON DATABASE secumie_insight TO ${existingRoles.slice(0, 5).join(', ')}`);
  await admin.query(`GRANT CONNECT ON DATABASE secumie_general TO ${existingRoles.slice(5).join(', ')}`);
}

async function createExactRoles(admin) {
  const asManager = client('postgres', manager);
  await asManager.connect();
  try {
    for (const [name, limit] of targetRoles) {
      await asManager.query(`CREATE ROLE ${name} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB
        NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT ${limit} PASSWORD '${password}'`);
    }
  } finally { await asManager.end(); }
  for (const [name] of targetRoles) {
    await admin.query(`REVOKE ${name} FROM ${manager} GRANTED BY postgres`);
  }
}

async function assertAcceptance(admin, expectedOwner) {
  const db = await admin.query('SELECT pg_get_userbyid(datdba) owner FROM pg_database WHERE datname=$1', [targetDatabase]);
  assert.equal(db.rows[0]?.owner, expectedOwner);
  const connections = await admin.query('SELECT datallowconn FROM pg_database WHERE datname=$1', [targetDatabase]);
  assert.equal(connections.rows[0]?.datallowconn, true);
  const memberships = await admin.query(`SELECT 1 FROM pg_auth_members m
    JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member
    WHERE r.rolname=ANY($1::text[]) OR u.rolname=ANY($1::text[])`, [targetRoles.map(([name]) => name)]);
  assert.equal(memberships.rowCount, 0);
  for (const [name, limit] of targetRoles) {
    const role = await admin.query(`SELECT rolcanlogin, rolinherit, rolsuper, rolcreatedb,
      rolcreaterole, rolreplication, rolbypassrls, rolconnlimit FROM pg_roles WHERE rolname=$1`, [name]);
    assert.deepEqual(role.rows[0], {
      rolcanlogin: true, rolinherit: false, rolsuper: false, rolcreatedb: false,
      rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolconnlimit: limit,
    });
    const login = client(targetDatabase, name);
    await login.connect();
    try {
      const facts = await login.query(`SELECT current_user, current_database(),
        has_database_privilege(current_user,current_database(),'CONNECT') connect,
        has_database_privilege(current_user,current_database(),'CREATE') db_create,
        has_schema_privilege(current_user,'public','USAGE') schema_usage,
        has_schema_privilege(current_user,'public','CREATE') schema_create,
        (SELECT count(*)::int FROM pg_tables WHERE schemaname='public') tables,
        to_regclass('public.secure_guard_schema_migrations')::text ledger`);
      assert.equal(facts.rows[0].current_user, name);
      assert.equal(facts.rows[0].current_database, targetDatabase);
      assert.equal(facts.rows[0].connect, true);
      assert.equal(facts.rows[0].schema_usage, true);
      assert.equal(facts.rows[0].db_create, name === 'secure_guard_migration_prod');
      assert.equal(facts.rows[0].schema_create, name === 'secure_guard_migration_prod');
      assert.equal(facts.rows[0].tables, 0);
      assert.equal(facts.rows[0].ledger, null);
    } finally { await login.end(); }
    for (const database of isolatedDatabases) {
      const denied = client(database, name);
      await assert.rejects(denied.connect(), (error) => error.code === '42501');
      await denied.end().catch(() => undefined);
    }
  }
  const publicAcl = await admin.query(`SELECT privilege_type FROM pg_database d
    CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) acl
    WHERE d.datname=$1 AND acl.grantee=0
      AND privilege_type IN ('CONNECT','TEMPORARY')`, [targetDatabase]);
  assert.equal(publicAcl.rowCount, 0);
  const cross = await admin.query(`SELECT role_name,
    has_database_privilege(role_name,$1,'CONNECT') allowed
    FROM unnest($2::text[]) role_name ORDER BY role_name`, [targetDatabase, existingRoles]);
  assert.equal(cross.rows.every((row) => row.allowed === false), true);
}

test('PostgreSQL 16 Production bootstrap supports fresh, recovery and fail-closed paths',
  { timeout: 90000 }, async () => {
    assert.equal(process.env.CI, 'true');
    assert.equal(process.env.SECURE_GUARD_PROD_BOOTSTRAP_E2E_ENABLED, 'true');
    assert.equal(process.env.SECURE_GUARD_DB_E2E_HOST, host);
    assert.equal(process.env.SECURE_GUARD_DB_E2E_PORT, String(port));
    const admin = client();
    await admin.connect();
    try {
      await cleanup(admin);
      await setup(admin);
      const cloudRunJobWithTestHook = runBootstrap({
        CLOUD_RUN_JOB: 'secure-guard-db-bootstrap-prod-once',
        CLOUD_RUN_EXECUTION: 'secure-guard-db-bootstrap-prod-once-test',
        CLOUD_RUN_TASK_INDEX: '0', CLOUD_RUN_TASK_COUNT: '1', CLOUD_RUN_TASK_ATTEMPT: '0',
      });
      assert.notEqual(cloudRunJobWithTestHook.status, 0);
      assert.match(cloudRunJobWithTestHook.stderr, /"stage":"TEST_HOOK_ENVIRONMENT_INVALID"/);
      assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [targetDatabase])).rowCount, 0);

      const wrongTarget = runBootstrap({ SG_BOOTSTRAP_TARGET_CONFIRMATION: 'wrong-target' });
      assert.notEqual(wrongTarget.status, 0);
      assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [targetDatabase])).rowCount, 0);
      const wrongExecutor = runBootstrap({ DB_BOOTSTRAP_USER: manager });
      assert.notEqual(wrongExecutor.status, 0);
      assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [targetDatabase])).rowCount, 0);
      const fresh = runBootstrap();
      assert.equal(fresh.status, 0, fresh.stderr);
      assert.match(fresh.stdout, /secure_guard_production_bootstrap_completed/);
      await assertAcceptance(admin, 'postgres');

      await cleanup(admin);
      await setup(admin);
      await createExactRoles(admin);
      const recovery = runBootstrap({ SG_BOOTSTRAP_RECOVERY_APPROVED: 'true' });
      assert.equal(recovery.status, 0, recovery.stderr);
      await assertAcceptance(admin, 'postgres');

      await cleanup(admin);
      await setup(admin);
      const asManager = client('postgres', manager);
      await asManager.connect();
      await asManager.query(`CREATE ROLE secure_guard_runtime_prod LOGIN NOINHERIT CONNECTION LIMIT 2 PASSWORD '${password}'`);
      await asManager.end();
      const partial = runBootstrap();
      assert.notEqual(partial.status, 0);
      assert.match(partial.stderr, /"stage":"PREFLIGHT"/);
      assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [targetDatabase])).rowCount, 0);

      await cleanup(admin);
      await setup(admin);
      await createExactRoles(admin);
      const failed = runBootstrap({
        SG_BOOTSTRAP_RECOVERY_APPROVED: 'true',
        SG_BOOTSTRAP_TEST_FAIL_AFTER_DATABASE_CREATE: 'true', NODE_ENV: 'test', CI: 'true',
      });
      assert.notEqual(failed.status, 0);
      assert.match(failed.stderr, /"stage":"FAIL_CLOSED_DISABLE_CONNECTIONS"/);
      assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [targetDatabase])).rowCount, 1);
      assert.equal((await admin.query('SELECT datallowconn FROM pg_database WHERE datname=$1', [targetDatabase])).rows[0].datallowconn, false);
      const retry = runBootstrap();
      assert.notEqual(retry.status, 0);
      assert.match(retry.stderr, /"stage":"PREFLIGHT"/);
    } finally {
      await cleanup(admin);
      await admin.end();
    }
  });
