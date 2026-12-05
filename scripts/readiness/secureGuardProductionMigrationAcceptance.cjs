'use strict';

const { Client } = require('pg');
const E = process.env;
const tables = [
  'portal_users', 'customer_organizations', 'customer_memberships', 'msp_role_grants',
  'dnsfilter_organization_mappings', 'secure_guard_receipts', 'secure_guard_audit_events',
  'secure_guard_overage_alerts', 'secure_guard_agent_uninstall_claims',
  'secure_guard_mfa_settings', 'secure_guard_mfa_challenges', 'secure_guard_mfa_recovery_codes',
];
const client = new Client({
  host: E.SECURE_GUARD_DB_HOST, port: Number(E.SECURE_GUARD_DB_PORT),
  database: E.SECURE_GUARD_DB_NAME, user: E.SECURE_GUARD_MIGRATION_DB_USER,
  password: E.SECURE_GUARD_MIGRATION_DB_PASSWORD, connectionTimeoutMillis: 10_000,
});
const query = (sql, values = []) => client.query(sql, values).then((result) => result.rows);

async function stopProxy() {
  if (E.CLOUD_SQL_PROXY_ADMIN_URL !== 'http://127.0.0.1:9091/quitquitquit') {
    throw new Error('proxy endpoint mismatch');
  }
  await fetch(E.CLOUD_SQL_PROXY_ADMIN_URL, { method: 'POST', signal: AbortSignal.timeout(5_000) });
}

(async () => {
  await client.connect();
  await client.query('BEGIN TRANSACTION READ ONLY');
  await client.query("SET LOCAL statement_timeout='5000ms'");
  await client.query("SET LOCAL lock_timeout='1000ms'");
  const identity = await query("SELECT current_database() database,current_user role,current_setting('server_version') version");
  const ledger = await query('SELECT filename,sha256 FROM secure_guard_schema_migrations ORDER BY filename');
  const objects = await query(`SELECT c.relname name,c.relkind kind,pg_get_userbyid(c.relowner) owner,
    CASE WHEN c.relkind='i' THEN pg_get_indexdef(c.oid) END definition
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN('r','S','i') ORDER BY kind,name`);
  const constraints = await query(`SELECT conname,contype,conrelid::regclass::text table_name,
    confrelid::regclass::text referenced_table,pg_get_constraintdef(oid) definition
    FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY table_name,conname`);
  const counts = await query(tables.map((name) =>
    `SELECT '${name}' name,count(*)::int count FROM ${name}`).join(' UNION ALL ') + ' ORDER BY name');
  const roles = await query(`SELECT rolname,rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolinherit,
    rolreplication,rolbypassrls,rolconnlimit FROM pg_roles
    WHERE rolname=ANY($1::text[]) ORDER BY rolname`, [[
      'secure_guard_runtime_prod', 'secure_guard_overage_prod', 'secure_guard_migration_prod',
    ]]);
  const boundary = await query(`SELECT
    (SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid
      JOIN pg_roles u ON u.oid=m.member
      WHERE r.rolname LIKE 'secure_guard_%' OR u.rolname LIKE 'secure_guard_%') memberships,
    (SELECT count(*)::int FROM pg_database d,LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
      WHERE d.datname=current_database() AND a.grantee=0) public_db_acl,
    (SELECT count(*)::int FROM pg_namespace n,LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a
      WHERE n.nspname='public' AND a.grantee=0) public_schema_acl`);
  const separation = await query(`SELECT role_name,database_name,
    has_database_privilege(role_name,database_name,'CONNECT') allowed FROM (
      SELECT sg role_name,db database_name FROM unnest($1::text[]) sg
        CROSS JOIN unnest(ARRAY['secumie_insight','secumie_general']) db
      UNION ALL SELECT insight,current_database() FROM unnest($2::text[]) insight
    ) checks ORDER BY role_name,database_name`, [[
      'secure_guard_runtime_prod', 'secure_guard_overage_prod', 'secure_guard_migration_prod',
    ], [
      'secumie_otp_prod', 'secumie_pira_prod', 'secumie_admin_prod', 'secumie_migration_prod',
      'secumie_maintenance_prod', 'secumie_general_migration_prod',
      'secumie_general_staff_prod', 'secumie_general_writer_prod',
    ]]);
  const runtime = await query(`WITH t AS(SELECT unnest($1::text[]) name),
    p AS(SELECT unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) privilege)
    SELECT name object,privilege,has_table_privilege('secure_guard_runtime_prod',name,privilege) allowed
      FROM t CROSS JOIN p
    UNION ALL SELECT 'secure_guard_schema_migrations','SELECT',
      has_table_privilege('secure_guard_runtime_prod','secure_guard_schema_migrations','SELECT')
    ORDER BY object,privilege`, [tables]);
  const overage = await query(`SELECT object,privilege,
    CASE WHEN object LIKE '%_seq' THEN has_sequence_privilege('secure_guard_overage_prod',object,privilege)
      ELSE has_table_privilege('secure_guard_overage_prod',object,privilege) END allowed FROM(VALUES
    ('customer_organizations','SELECT'),('customer_organizations','UPDATE'),
    ('dnsfilter_organization_mappings','SELECT'),('dnsfilter_organization_mappings','UPDATE'),
    ('secure_guard_overage_alerts','SELECT'),('secure_guard_overage_alerts','INSERT'),
    ('secure_guard_overage_alerts','UPDATE'),('secure_guard_overage_alerts','DELETE'),
    ('secure_guard_overage_alerts_id_seq','USAGE'),('secure_guard_overage_alerts_id_seq','SELECT'),
    ('portal_users','SELECT'),('secure_guard_audit_events','SELECT'),
    ('secure_guard_mfa_settings','SELECT'),('secure_guard_mfa_challenges','SELECT'),
    ('secure_guard_mfa_recovery_codes','SELECT'),('secure_guard_schema_migrations','SELECT'))
    facts(object,privilege) ORDER BY object,privilege`);
  const grantOptions = await query(`SELECT role_name,kind,object_name,privilege,allowed FROM (
    SELECT r role_name,'database' kind,current_database() object_name,p privilege,
      has_database_privilege(r,current_database(),p||' WITH GRANT OPTION') allowed
      FROM unnest($1::text[]) r CROSS JOIN unnest(ARRAY['CONNECT','CREATE','TEMPORARY']) p
    UNION ALL SELECT r,'schema','public',p,has_schema_privilege(r,'public',p||' WITH GRANT OPTION')
      FROM unnest($1::text[]) r CROSS JOIN unnest(ARRAY['USAGE','CREATE']) p
    UNION ALL SELECT r,'table',t,p,has_table_privilege(r,t,p||' WITH GRANT OPTION')
      FROM unnest($1::text[]) r CROSS JOIN unnest($2::text[]) t
      CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
  ) facts ORDER BY role_name,kind,object_name,privilege`, [[
    'secure_guard_runtime_prod', 'secure_guard_overage_prod', 'secure_guard_migration_prod',
  ], tables]);
  await client.query('COMMIT');
  console.log(JSON.stringify({ event: 'secure_guard_production_migration_acceptance', identity, ledger,
    objects, constraints, counts, roles, boundary, separation, runtime, overage, grantOptions }));
})().then(async () => { await client.end(); await stopProxy(); }).catch(async () => {
  try { await client.end(); } catch {}
  console.error(JSON.stringify({ event: 'secure_guard_production_migration_acceptance_failed' }));
  try { await stopProxy(); } catch {}
  process.exitCode = 1;
});
