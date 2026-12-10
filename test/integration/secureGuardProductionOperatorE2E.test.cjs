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

async function assertFixture(){const c=connect(),d=connect('secure_guard');try{await c.connect();const roles=await c.query(`SELECT rolname,rolcanlogin,rolconnlimit,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE left(rolname,13)='secure_guard_' OR left(rolname,8)='secumie_' ORDER BY rolname`);const memberships=await c.query(`SELECT r.rolname role_name,u.rolname member_name FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member WHERE left(r.rolname,13)='secure_guard_' OR left(u.rolname,13)='secure_guard_' ORDER BY 1,2`);const databases=await c.query(`SELECT datname,datallowconn FROM pg_database WHERE datname IN ('secure_guard','secumie_insight','secumie_general') ORDER BY datname`);const q=await c.query(`SELECT
(SELECT count(*)::int FROM pg_roles WHERE left(rolname,13)='secure_guard_') sg_roles,
(SELECT count(*)::int FROM pg_roles WHERE left(rolname,8)='secumie_') secu_roles,
(SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member OR r.oid=m.roleid WHERE left(r.rolname,13)='secure_guard_') sg_memberships,
(SELECT sum(rolconnlimit)::int FROM pg_roles WHERE left(rolname,8)='secumie_') secu_limit,
(SELECT count(*)::int FROM pg_stat_activity WHERE datname='secure_guard') sg_sessions,
current_setting('max_connections')::int max_connections,
(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) tls`);await c.query('ALTER DATABASE secure_guard ALLOW_CONNECTIONS true');await d.connect();const acl=await d.query(`SELECT (SELECT count(*)::int FROM pg_database x CROSS JOIN LATERAL aclexplode(COALESCE(x.datacl,acldefault('d',x.datdba))) WHERE x.datname='secure_guard') db_acl,(SELECT count(*)::int FROM pg_namespace x CROSS JOIN LATERAL aclexplode(COALESCE(x.nspacl,acldefault('n',x.nspowner))) WHERE x.nspname='public') schema_acl`);await d.end();await c.query('ALTER DATABASE secure_guard ALLOW_CONNECTIONS false');console.log(JSON.stringify({fixture:{roles:roles.rows,memberships:memberships.rows,databases:databases.rows,summary:q.rows[0],acl:acl.rows[0]}}));assert.equal(roles.rows.length,11);assert.deepEqual(memberships.rows,[]);assert.deepEqual(databases.rows,[{datname:'secumie_general',datallowconn:true},{datname:'secumie_insight',datallowconn:true},{datname:'secure_guard',datallowconn:false}]);assert.deepEqual(q.rows[0],{sg_roles:3,secu_roles:8,sg_memberships:0,secu_limit:99,sg_sessions:0,max_connections:400,tls:true});assert.deepEqual(acl.rows[0],{db_acl:7,schema_acl:8});}finally{await d.end().catch(()=>undefined);await c.end().catch(()=>undefined)}}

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
  const changed=(source,key,value)=>{const copy=[...source],i=copy.indexOf(key);copy[i+1]=value;return copy};
  const badAsset=path.join(temp,'bad-asset.json');fs.writeFileSync(badAsset,JSON.stringify({step1Sha256:sha(step1),assets:[{path:'missing.sql',sha256:'0'.repeat(64)}]}));
  const badHash=path.join(temp,'bad-hash.json');fs.writeFileSync(badHash,JSON.stringify({step1Sha256:sha(step1),assets:[{path:'secureGuardProductionAcceptance.sql',sha256:'0'.repeat(64)}]}));
  const badStep=path.join(temp,'bad-step.json');fs.writeFileSync(badStep,JSON.stringify({step1Sha256:'0'.repeat(64),assets:[]}));
  const preflightNegatives=[
   ['missing-psql','PSQL16_NOT_FOUND',changed(args,'-PsqlPath',path.join(temp,'missing-psql')),env],
   ['wrong-psql-version','PSQL16_REQUIRED',changed(args,'-PsqlPath',process.execPath),env],
   ['missing-manifest','ASSET_MISSING',changed(args,'-AssetManifestPath',path.join(temp,'missing.json')),env],
   ['manifest-sha','ASSET_SHA_MISMATCH',changed(args,'-AssetManifestSha256','0'.repeat(64)),env],
   ['missing-asset','ASSET_MISSING',changed(changed(args,'-AssetManifestPath',badAsset),'-AssetManifestSha256',sha(badAsset)),env],
   ['asset-sha','ASSET_SHA_MISMATCH',changed(changed(args,'-AssetManifestPath',badHash),'-AssetManifestSha256',sha(badHash)),env],
   ['step1-sha','ASSET_SHA_MISMATCH',changed(changed(args,'-AssetManifestPath',badStep),'-AssetManifestSha256',sha(badStep)),env],
   ['missing-ca','CA_NOT_FOUND',args,{...env,SG_OPERATOR_TEST_CA:path.join(temp,'missing-ca')}],
   ['missing-admin-secret','SECRET_ACCESS_STOP',args,{...env,SG_TEST_SECRET_SECUMIE_PROD_DB_BOOTSTRAP_PASSWORD:''}],
  ];
  for(const [name,reason,badArgs,badEnv] of preflightNegatives){const result=spawnSync('timeout',['20s','pwsh',...badArgs],{cwd:root,env:badEnv,encoding:'utf8'});assert.notEqual(result.status,0,name);assert.notEqual(result.status,124,`${name}: timeout`);assert.match(`${result.stdout}\n${result.stderr}`,new RegExp(reason),name)}
  const preflightMismatch=spawnSync('timeout',['20s','pwsh',...args],{cwd:root,env:{...env,SG_OPERATOR_TEST_INJECT:'PREFLIGHT_MISMATCH'},encoding:'utf8'});assert.notEqual(preflightMismatch.status,0);assert.match(`${preflightMismatch.stdout}\n${preflightMismatch.stderr}`,/PREFLIGHT_STOP/);const preflightState=connect();await preflightState.connect();assert.equal((await preflightState.query("SELECT datallowconn FROM pg_database WHERE datname='secure_guard'")).rows[0].datallowconn,false);await preflightState.end();
  const lockHolder=connect();await lockHolder.connect();await lockHolder.query('SELECT pg_advisory_lock(7161113::bigint)');await lockHolder.query('ALTER DATABASE secure_guard ALLOW_CONNECTIONS true');const failClosedArgs=[...args,'-Action','FailClosedOnly'];const lockBusy=spawnSync('timeout',['20s','pwsh',...failClosedArgs],{cwd:root,env,encoding:'utf8'});assert.notEqual(lockBusy.status,0);assert.match(`${lockBusy.stdout}\n${lockBusy.stderr}`,/SG_FAIL_CLOSED_STEP1_BUSY|FAIL_CLOSED_VERIFY_STOP/);assert.equal((await lockHolder.query("SELECT datallowconn FROM pg_database WHERE datname='secure_guard'")).rows[0].datallowconn,true);await lockHolder.query('SELECT pg_advisory_unlock(7161113::bigint)');await lockHolder.query('ALTER DATABASE secure_guard ALLOW_CONNECTIONS false');await lockHolder.end();
  const innerMarker=path.join(temp,'inner-unproven.arm');const innerUnproven=spawnSync('timeout',['20s','pwsh',...args,'-ArmMarkerPath',innerMarker],{cwd:root,env:{...env,SG_OPERATOR_TEST_NATIVE_UNPROVEN:'true'},encoding:'utf8'});assert.notEqual(innerUnproven.status,0);assert.match(`${innerUnproven.stdout}\n${innerUnproven.stderr}`,/ARMED_PROCESS_STOP_UNPROVEN_STOP/);assert.equal(fs.readFileSync(innerMarker,'utf8'),'ARMED');const innerState=connect();await innerState.connect();assert.equal((await innerState.query("SELECT datallowconn FROM pg_database WHERE datname='secure_guard'")).rows[0].datallowconn,false);await innerState.end();fs.rmSync(innerMarker);
  const ok=spawnSync('timeout',['75s','pwsh',...args],{cwd:root,env,encoding:'utf8'});assert.equal(ok.status,0,`stdout=${ok.stdout}\nstderr=${ok.stderr}`);assert.match(ok.stdout,/"Result":"PASS"/);
  const a=connect();await a.connect();assert.equal((await a.query("SELECT datallowconn FROM pg_database WHERE datname='secure_guard'")).rows[0].datallowconn,true);await a.query('ALTER DATABASE secure_guard ALLOW_CONNECTIONS false');await a.end();
  for(const [injection,reason] of [['STEP1_MARKER_MISSING','SQL_MARKER_STOP'],['ACCEPTANCE_MARKER_MISSING','SQL_MARKER_STOP'],['ROLE_AUTH_MISMATCH','ROLE_AUTH_STOP'],['FINAL_STATE_MISMATCH','FINAL_STATE_STOP']]){
   await setup();env.SG_OPERATOR_TEST_INJECT=injection;
   const bad=spawnSync('timeout',['75s','pwsh',...args],{cwd:root,env,encoding:'utf8'});assert.notEqual(bad.status,0,injection);assert.notEqual(bad.status,124,`${injection}: timeout`);assert.match(`${bad.stdout}\n${bad.stderr}`,new RegExp(reason),injection);
   const verify=connect();await verify.connect();const state=await verify.query("SELECT datallowconn,(SELECT count(*)::int FROM pg_stat_activity WHERE datname='secure_guard') sessions FROM pg_database WHERE datname='secure_guard'");assert.deepEqual(state.rows[0],{datallowconn:false,sessions:0},injection);await verify.end();
  }
 }finally{fs.rmSync(temp,{recursive:true,force:true});await cleanup()}
});
