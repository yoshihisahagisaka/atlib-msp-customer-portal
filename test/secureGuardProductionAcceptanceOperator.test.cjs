const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const operator = fs.readFileSync(path.join(root, 'scripts/readiness/secureGuardProductionAcceptanceOperator.ps1'), 'utf8');
const sql = fs.readFileSync(path.join(root, 'scripts/readiness/secureGuardProductionAcceptance.sql'), 'utf8');
const helper = fs.readFileSync(path.join(root, 'scripts/readiness/secureGuardConnectionDenied.cjs'), 'utf8');
const launcher = fs.readFileSync(path.join(root, 'scripts/readiness/secureGuardProductionAcceptanceLauncher.ps1'), 'utf8');

test('Production operator contains no fixture or acceptance placeholder', () => {
  assert.doesNotMatch(operator, /Fixture|approved read-only acceptance|synthetic/i);
  assert.match(operator, /secureGuardProductionAcceptance\.sql/);
  assert.match(operator, /secureGuardConnectionDenied\.cjs/);
  assert.match(operator, /AssetManifestSha256/);
  assert.match(operator, /Set-FailClosed/);
});
test('Production launcher fixes the reviewed GCP, IAP, TLS and cleanup path', () => {
  for(const term of ['msp-zabbix','asia-northeast1','secumie-sg-shared-prod-db','msp-frontend-server','--tunnel-through-iap','--strict-host-key-checking=yes','putty','PGPASSWORD','CLEANUP_UNPROVEN_STOP']) assert.match(launcher,new RegExp(term));
  assert.match(launcher,/pointInTimeRecoveryEnabled/);assert.match(launcher,/status-ne'SUCCESSFUL'/);assert.match(launcher,/netstat\.exe/);
  assert.doesNotMatch(launcher,/--sslmode=disable|StrictHostKeyChecking=no/);
  for(const term of ['EncodedCommand','LISTENER_OWNERSHIP_STOP','PROTECTED_SERVICE_SET_STOP','FailClosedOnly','FINAL_PASS_BOUNDARY_STOP','NATIVE_TIMEOUT_STOP']) assert.match(launcher,new RegExp(term));
  assert.doesNotMatch(launcher,/Start-Process\s+-FilePath\s+'gcloud\.cmd'/);
});
test('read-only acceptance is substantive and fail-closed', () => {
  assert.match(sql, /^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/);
  for (const term of ['SG_REMAINING_READBACK_PASS','pg_stat_ssl','cloudsqlsuperuser','secure_guard_schema_migrations','pg_auth_members','COMMIT;']) assert.match(sql,new RegExp(term));
  assert.doesNotMatch(sql, /^\s*(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/im);
});
test('denial helper accepts only structured PostgreSQL 42501 FATAL', () => {
  assert.match(helper, /code !== '42501'/); assert.match(helper, /severity !== 'FATAL'/);
  assert.match(helper, /rejectUnauthorized: true/); assert.match(helper, /checkServerIdentity: \(\) => undefined/); assert.match(helper, /client\.end\(\)/);
  assert.doesNotMatch(helper, /\.query\(/);
});
test('operator has 13 negative and fail-closed classifications', () => {
  const required=['ASSET_SHA_MISMATCH','PRODUCTION_STEP1_SHA_STOP','PSQL16_REQUIRED','CA_NOT_FOUND','PREFLIGHT_STOP','SQL_EXIT_STOP','SQL_OUTPUT_STOP','SQL_COMMIT_STOP','SQL_MARKER_STOP','ROLE_AUTH_STOP','DENIAL_STOP','DENIAL_RESULT_STOP','FAIL_CLOSED_VERIFY_STOP'];
  for(const marker of required) assert.match(operator,new RegExp(marker));
});
