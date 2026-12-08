const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {Client}=require('pg');

const root=path.join(__dirname,'../..');
const host='127.0.0.1',port=Number(process.env.SECURE_GUARD_DB_E2E_PORT||55432);
const password='local_ci_fixture_password_not_a_secret';
const sg=[['secure_guard_runtime_prod',2],['secure_guard_overage_prod',2],['secure_guard_migration_prod',1]];
const secu=[['secumie_otp_prod',6],['secumie_pira_prod',6],['secumie_admin_prod',40],['secumie_migration_prod',1],['secumie_maintenance_prod',1],['secumie_general_migration_prod',20],['secumie_general_staff_prod',15],['secumie_general_writer_prod',10]];
const connect=(db='postgres',user='postgres')=>new Client({host,port,database:db,user,password,ssl:{ca:fs.readFileSync(process.env.SG_OPERATOR_TEST_CA,'utf8'),rejectUnauthorized:true,checkServerIdentity:()=>undefined}});
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

async function setup(){
 let a,d;
 try { a=connect();await a.connect();
 for(const db of ['secure_guard','secumie_insight','secumie_general']){await a.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1',[db]);await a.query(`DROP DATABASE IF EXISTS ${db}`)}
 for(const [r] of [...sg,...secu])await a.query(`DROP ROLE IF EXISTS ${r}`);
 await a.query('DROP ROLE IF EXISTS cloudsqlsuperuser');await a.query('CREATE ROLE cloudsqlsuperuser NOLOGIN');
 for(const [r,l] of [...sg,...secu])await a.query(`CREATE ROLE ${r} LOGIN NOINHERIT CONNECTION LIMIT ${l} PASSWORD '${password}'`);
 await a.query(`CREATE DATABASE secumie_insight`);await a.query(`CREATE DATABASE secumie_general`);
 await a.query('REVOKE CONNECT ON DATABASE secumie_insight,secumie_general FROM PUBLIC');
 await a.query(`GRANT CONNECT ON DATABASE secumie_insight TO ${secu.slice(0,5).map(x=>x[0]).join(',')}`);
 await a.query(`GRANT CONNECT ON DATABASE secumie_general TO ${secu.slice(5).map(x=>x[0]).join(',')}`);
 await a.query(`CREATE DATABASE secure_guard OWNER postgres TEMPLATE template0 ENCODING 'UTF8' LOCALE 'en_US.UTF8'`);
 await a.query('REVOKE ALL ON DATABASE secure_guard FROM PUBLIC');
 await a.query('GRANT CONNECT ON DATABASE secure_guard TO secure_guard_runtime_prod,secure_guard_overage_prod,secure_guard_migration_prod');
 await a.query('GRANT CREATE ON DATABASE secure_guard TO secure_guard_migration_prod');
 d=connect('secure_guard');await d.connect();
 await d.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
 await d.query('BEGIN');await d.query('SET LOCAL ROLE pg_database_owner');await d.query('GRANT USAGE,CREATE ON SCHEMA public TO cloudsqlsuperuser');
 await d.query('GRANT USAGE ON SCHEMA public TO secure_guard_runtime_prod,secure_guard_overage_prod,secure_guard_migration_prod');
 await d.query('GRANT CREATE ON SCHEMA public TO secure_guard_migration_prod');await d.query('COMMIT');await d.end();d=null;await a.query('ALTER DATABASE secure_guard ALLOW_CONNECTIONS false');await a.end();a=null;
 } finally { if(d) await d.end().catch(()=>undefined); if(a) await a.end().catch(()=>undefined); }
}

async function assertFixture(){const c=connect();try{await c.connect();const q=await c.query(`SELECT
(SELECT count(*)::int FROM pg_roles WHERE left(rolname,13)='secure_guard_') sg_roles,
(SELECT count(*)::int FROM pg_roles WHERE left(rolname,8)='secumie_') secu_roles,
(SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member OR r.oid=m.roleid WHERE left(r.rolname,13)='secure_guard_') sg_memberships,
(SELECT sum(rolconnlimit)::int FROM pg_roles WHERE left(rolname,8)='secumie_') secu_limit,
(SELECT count(*)::int FROM pg_stat_activity WHERE datname='secure_guard') sg_sessions`);assert.deepEqual(q.rows[0],{sg_roles:3,secu_roles:8,sg_memberships:0,secu_limit:99,sg_sessions:0});}finally{await c.end().catch(()=>undefined)}}

async function cleanup(){const c=connect();try{await c.connect();for(const db of ['secure_guard','secumie_insight','secumie_general']){await c.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1',[db]);await c.query(`DROP DATABASE IF EXISTS ${db}`)}for(const [r] of [...sg,...secu])await c.query(`DROP ROLE IF EXISTS ${r}`);await c.query('DROP ROLE IF EXISTS cloudsqlsuperuser');}finally{await c.end().catch(()=>undefined)}}

test('real TLS PG16 operator completes and fail-closes an actual negative path',{timeout:90000},async()=>{
 assert.equal(process.env.SECURE_GUARD_PROD_OPERATOR_FULL_E2E_ENABLED,'true');await setup();await assertFixture();
 const psqlPath=process.env.SG_OPERATOR_TEST_PSQL||spawnSync('which',['psql'],{encoding:'utf8'}).stdout.trim();
 assert.ok(path.isAbsolute(psqlPath),`psql absolute path was not resolved: ${psqlPath}`);
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'sg-operator-e2e-'));
 try{
  const step1=path.join(root,'scripts/readiness/secureGuardProductionStep1.sql');
  const manifest=path.join(temp,'manifest.json');
  const helper=path.join(root,'scripts/readiness/secureGuardConnectionDenied.cjs'),sql=path.join(root,'scripts/readiness/secureGuardProductionAcceptance.sql');
  fs.writeFileSync(manifest,JSON.stringify({step1Sha256:sha(step1),assets:[{path:'secureGuardProductionAcceptance.sql',sha256:sha(sql)},{path:'secureGuardConnectionDenied.cjs',sha256:sha(helper)}]}));
  const env={...process.env,SG_OPERATOR_TEST_PORT:String(port),SG_TEST_SECRET_SECUMIE_PROD_DB_BOOTSTRAP_PASSWORD:password,SG_TEST_SECRET_SECURE_GUARD_PROD_DB_RUNTIME_PASSWORD:password,SG_TEST_SECRET_SECURE_GUARD_PROD_DB_OVERAGE_PASSWORD:password,SG_TEST_SECRET_SECURE_GUARD_PROD_DB_MIGRATION_PASSWORD:password};
  const args=['-NoProfile','-File',path.join(root,'scripts/readiness/secureGuardProductionAcceptanceOperator.ps1'),'-Mode','Isolated','-Step1Path',step1,'-PsqlPath',psqlPath,'-NodePath',process.execPath,'-AssetManifestPath',manifest,'-AssetManifestSha256',sha(manifest)];
  const ok=spawnSync('timeout',['75s','pwsh',...args],{cwd:root,env,encoding:'utf8'});assert.equal(ok.status,0,`stdout=${ok.stdout}\nstderr=${ok.stderr}`);assert.match(ok.stdout,/"Result":"PASS"/);
  const a=connect();await a.connect();assert.equal((await a.query("SELECT datallowconn FROM pg_database WHERE datname='secure_guard'")).rows[0].datallowconn,true);await a.query('ALTER DATABASE secure_guard ALLOW_CONNECTIONS false');await a.end();
  env.SG_OPERATOR_TEST_INJECT='STEP1_MARKER_MISSING';
  const bad=spawnSync('timeout',['75s','pwsh',...args],{cwd:root,env,encoding:'utf8'});assert.notEqual(bad.status,0);
  const verify=connect();await verify.connect();const state=await verify.query("SELECT datallowconn,(SELECT count(*)::int FROM pg_stat_activity WHERE datname='secure_guard') sessions FROM pg_database WHERE datname='secure_guard'");assert.deepEqual(state.rows[0],{datallowconn:false,sessions:0});await verify.end();
 }finally{fs.rmSync(temp,{recursive:true,force:true});await cleanup()}
});
