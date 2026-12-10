const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {Client}=require('pg');
const host=process.env.SECURE_GUARD_DB_E2E_HOST||'127.0.0.1';
const port=Number(process.env.SECURE_GUARD_DB_E2E_PORT||55432);
const password='local_ci_fixture_password_not_a_secret';
const deniedRole='sg_operator_denied_ci', deniedDb='sg_operator_denied_db_ci';
const client=(database='postgres',user='postgres',pass=password)=>new Client({host,port,database,user,password:pass,connectionTimeoutMillis:3000});

test('real PG16 proves psql startup denial lacks structured SQLSTATE while pg exposes 42501/FATAL',{timeout:30000},async()=>{
  assert.equal(process.env.CI,'true');
  assert.equal(process.env.SECURE_GUARD_PROD_OPERATOR_E2E_ENABLED,'true');
  const admin=client(); await admin.connect();
  try{
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1',[deniedDb]);
    await admin.query(`DROP DATABASE IF EXISTS ${deniedDb}`); await admin.query(`DROP ROLE IF EXISTS ${deniedRole}`);
    await admin.query(`CREATE ROLE ${deniedRole} LOGIN PASSWORD '${password}'`); await admin.query(`CREATE DATABASE ${deniedDb}`);
    await admin.query(`REVOKE CONNECT ON DATABASE ${deniedDb} FROM PUBLIC`);
    const denied=client(deniedDb,deniedRole);
    let denialError; try { await denied.connect(); } catch (error) { denialError=error; }
    assert.equal(denialError?.code,'42501'); assert.equal(denialError?.severity,'FATAL');
    await denied.end().catch(()=>undefined);
    const psql=spawnSync('psql',['-X','-w','-v','VERBOSITY=verbose','-h',host,'-p',String(port),'-U',deniedRole,'-d',deniedDb,'-c','SELECT 1'],{encoding:'utf8',env:{...process.env,PGPASSWORD:password}});
    assert.notEqual(psql.status,0); assert.doesNotMatch(psql.stderr,/\b42501\b/);
  }finally{
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1',[deniedDb]);
    await admin.query(`DROP DATABASE IF EXISTS ${deniedDb}`); await admin.query(`DROP ROLE IF EXISTS ${deniedRole}`); await admin.end();
  }
});
