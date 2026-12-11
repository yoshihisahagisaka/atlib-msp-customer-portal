'use strict';
const fs=require('fs');
const os=require('os');
const path=require('path');
const {spawnSync}=require('child_process');
const {Client}=require('pg');
const mode=process.argv[2];
const host='127.0.0.1',port=55432,password='local_ci_fixture_password_not_a_secret',database='secure_guard';
const roles=['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod'];
const insight=['secumie_otp_prod','secumie_pira_prod','secumie_admin_prod','secumie_migration_prod','secumie_maintenance_prod','secumie_general_migration_prod','secumie_general_staff_prod','secumie_general_writer_prod'];
const tls=()=>{
  const caPath=process.env.PGSSLROOTCERT;
  if(!caPath) return undefined;
  if(!fs.existsSync(caPath)) throw new Error('R2G_FIXTURE_CA_MISSING_STOP');
  return {ca:fs.readFileSync(caPath,'utf8'),rejectUnauthorized:true,checkServerIdentity:()=>undefined};
};
const client=(db='postgres',user='postgres')=>new Client({host,port,database:db,user,password,ssl:tls()});
async function clean(){const c=client();await c.connect();try{await c.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=ANY($1) AND pid<>pg_backend_pid()',[[database,'secumie_insight','secumie_general']]);for(const d of [database,'secumie_insight','secumie_general'])await c.query(`DROP DATABASE IF EXISTS ${d}`);for(const r of [...roles,...insight])await c.query(`DROP ROLE IF EXISTS ${r}`);}finally{await c.end();}}
async function setup(){await clean();const c=client();await c.connect();try{for(const [r,n] of [[roles[0],2],[roles[1],2],[roles[2],1]])await c.query(`CREATE ROLE ${r} LOGIN NOINHERIT CONNECTION LIMIT ${n} PASSWORD '${password}'`);for(const r of insight)await c.query(`CREATE ROLE ${r} LOGIN NOINHERIT CONNECTION LIMIT 1 PASSWORD '${password}'`);for(const d of [database,'secumie_insight','secumie_general']){await c.query(`CREATE DATABASE ${d} OWNER postgres`);await c.query(`REVOKE ALL ON DATABASE ${d} FROM PUBLIC`);}await c.query(`GRANT CONNECT ON DATABASE ${database} TO ${roles.join(',')}`);await c.query(`GRANT CREATE ON DATABASE ${database} TO ${roles[2]}`);await c.query(`GRANT CONNECT ON DATABASE secumie_insight TO ${insight.slice(0,5).join(',')}`);await c.query(`GRANT CONNECT ON DATABASE secumie_general TO ${insight.slice(5).join(',')}`);}finally{await c.end();}
 const t=client(database);await t.connect();try{await t.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');await t.query(`GRANT USAGE ON SCHEMA public TO ${roles.join(',')}`);await t.query(`GRANT CREATE ON SCHEMA public TO ${roles[2]}`);}finally{await t.end();}
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sg-r2g-migrations-'));for(const n of ['001_identity_scope_baseline.sql','002_overage_alerts.sql','003_license_alert_snapshot.sql','004_agent_uninstall_claims.sql'])fs.copyFileSync(path.join('migrations','secure_guard',n),path.join(dir,n));for(const n of ['005_runtime_overage_privileges.sql','006_mfa_identity.sql'])fs.copyFileSync(path.join('migrations','secure_guard_production',n),path.join(dir,n));
 const env={...process.env,CI:'true',NODE_ENV:'test',SECURE_GUARD_DB_MODE:'dedicated',SECURE_GUARD_DB_REQUIRE_DEDICATED:'true',SECURE_GUARD_DB_HOST:host,SECURE_GUARD_DB_PORT:String(port),SECURE_GUARD_DB_NAME:database,SECURE_GUARD_MIGRATION_DB_USER:roles[2],SECURE_GUARD_MIGRATION_DB_PASSWORD:password,SECURE_GUARD_MIGRATION_PROFILE:'production',SECURE_GUARD_MIGRATION_APPROVED:'true',SECURE_GUARD_MIGRATION_PRODUCTION_APPROVED:'true',SECURE_GUARD_MIGRATION_OFFLINE_CI:'true',SECURE_GUARD_MIGRATION_TARGET_CONFIRMATION:'msp-zabbix:asia-northeast1:secumie-sg-shared-prod-db/secure_guard',SECURE_GUARD_MIGRATIONS_DIR:dir,SECURE_GUARD_MIGRATION_MANIFEST:path.resolve('migration-manifests/secure-guard-production-001-006.json'),SECURE_GUARD_MIGRATION_VERIFIER:path.resolve('scripts/readiness/verifySecureGuardMigrationManifest.cjs')};
 const run=spawnSync(process.execPath,['-r','ts-node/register','migrations/secure_guard_runner.ts'],{env,encoding:'utf8',timeout:120000});fs.rmSync(dir,{recursive:true,force:true});if(run.status!==0)throw new Error(`R2G_FIXTURE_MIGRATION_STOP:${run.stderr}`);process.stdout.write('R2G_FIXTURE_READY\n');}
(async()=>{if(mode==='setup')await setup();else if(mode==='cleanup')await clean();else throw new Error('R2G_FIXTURE_MODE_STOP');})().catch(e=>{console.error(e.message);process.exitCode=1;});
