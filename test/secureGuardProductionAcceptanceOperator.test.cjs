const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const operator = fs.readFileSync(path.join(root, 'scripts/readiness/secureGuardProductionAcceptanceOperator.ps1'), 'utf8');
const sql = fs.readFileSync(path.join(root, 'scripts/readiness/secureGuardProductionAcceptance.sql'), 'utf8');
const helper = fs.readFileSync(path.join(root, 'scripts/readiness/secureGuardConnectionDenied.cjs'), 'utf8');

test('Production operator contains no fixture or acceptance placeholder', () => {
  assert.doesNotMatch(operator, /Fixture|approved read-only acceptance|synthetic/i);
  assert.match(operator, /secureGuardProductionAcceptance\.sql/);
  assert.match(operator, /secureGuardConnectionDenied\.cjs/);
  assert.match(operator, /94f6f0c101285b5565a4d29eb833c8f59bf32f1b41d9c8e4f2569321ea65e167/);
  assert.match(operator, /Set-FailClosed/);
});
test('read-only acceptance is substantive and fail-closed', () => {
  assert.match(sql, /^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/);
  for (const term of ['SG_REMAINING_READBACK_PASS','pg_stat_ssl','cloudsqlsuperuser','secure_guard_schema_migrations','pg_auth_members','COMMIT;']) assert.match(sql,new RegExp(term));
  assert.doesNotMatch(sql, /^\s*(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/im);
});
test('denial helper accepts only structured PostgreSQL 42501 FATAL', () => {
  assert.match(helper, /code !== '42501'/); assert.match(helper, /severity !== 'FATAL'/);
  assert.match(helper, /rejectUnauthorized: true/); assert.match(helper, /checkServerIdentity: \(\) => undefined/); assert.match(helper, /await client\.end\(\)/);
  assert.doesNotMatch(helper, /\.query\(/);
});
test('operator has 13 negative and fail-closed classifications', () => {
  const required=['ASSET_SHA_MISMATCH','PSQL16_REQUIRED','CA_NOT_FOUND','PREFLIGHT_STOP','SQL_EXIT_STOP','SQL_OUTPUT_STOP','SQL_COMMIT_STOP','SQL_MARKER_STOP','ROLE_AUTH_STOP','DENIAL_STOP','DENIAL_RESULT_STOP','FAIL_CLOSED_VERIFY_STOP','SECURE_GUARD_PRODUCTION_ACCEPTANCE_STOP'];
  for(const marker of required) assert.match(operator,new RegExp(marker));
});
