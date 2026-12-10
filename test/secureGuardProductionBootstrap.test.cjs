const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const source = read('src/db/secureGuardProductionBootstrap.ts');
const stagingSource = read('src/db/secureGuardStagingBootstrap.ts');
const dockerfile = read('Dockerfile.secure-guard-bootstrap');
const cloudBuild = read('cloudbuild.secure-guard-bootstrap-production.yaml');
const job = read('deploy/secure-guard-db-bootstrap-prod-once.yaml.template');
const runtimePackage = JSON.parse(read('bootstrap-runtime/package.json'));

test('Production bootstrap fixes the approved target and exact roles', () => {
  assert.match(source, /secumie-sg-shared-prod-db\/secure_guard/);
  assert.match(source, /const TARGET_DATABASE = 'secure_guard'/);
  assert.match(source, /secure_guard_runtime_prod', limit: 2/);
  assert.match(source, /secure_guard_overage_prod', limit: 2/);
  assert.match(source, /secure_guard_migration_prod', limit: 1/);
  assert.match(source, /const ISOLATED_DATABASES = \['secumie_insight', 'secumie_general'\]/);
  assert.doesNotMatch(source, /secure_guard_(?:runtime|overage|migration)_staging/);
});

test('Production bootstrap enforces owner, zero membership, ACL and bidirectional isolation', () => {
  assert.match(source, /TARGET_CONFIRMATION_MISMATCH/);
  assert.match(source, /BOOTSTRAP_EXECUTOR_MISMATCH/);
  assert.match(source, /const BOOTSTRAP_EXECUTOR = 'postgres'/);
  assert.match(source, /DATABASE_EXISTENCE_STOP/);
  assert.match(source, /ROLE_EXISTENCE_STOP/);
  assert.match(source, /ROLE_RECOVERY_APPROVAL_REQUIRED/);
  assert.match(source, /ALLOW_CONNECTIONS false/);
  assert.match(source, /PRE_ENABLE_DATABASE_ACL_VERIFY_FAILED/);
  assert.match(source, /FAIL_CLOSED_DISABLE_CONNECTIONS/);
  assert.match(source, /ROLE_ATTRIBUTE_VERIFY_FAILED/);
  assert.match(source, /ROLE_MEMBERSHIP_VERIFY_FAILED/);
  assert.match(source, /facts\.length !== 0/);
  assert.match(source, /DATABASE_OWNER_VERIFY_FAILED/);
  assert.match(source, /REVOKE CONNECT, TEMPORARY ON DATABASE/);
  assert.match(source, /REVOKE ALL ON SCHEMA public FROM PUBLIC/);
  assert.match(source, /GRANT USAGE ON SCHEMA public TO/);
  assert.match(source, /GRANT CREATE ON SCHEMA public TO \$\{roles\.migration\.name\}/);
  assert.match(source, /SECU_CROSS_DATABASE_ACCESS_FAILED/);
  assert.doesNotMatch(source, /DROP DATABASE|DROP ROLE|ALTER ROLE/);
});

test('Production preflight fixes execution target and uses the Production connection budget', () => {
  assert.match(source, /EXPECTED_JOB = 'secure-guard-db-bootstrap-prod-once'/);
  assert.match(source, /required\('CLOUD_RUN_JOB'\)/);
  assert.match(source, /required\('CLOUD_RUN_EXECUTION'\)/);
  assert.match(source, /required\('CLOUD_RUN_TASK_INDEX'\) !== '0'/);
  assert.match(source, /required\('CLOUD_RUN_TASK_COUNT'\) !== '1'/);
  assert.match(source, /required\('CLOUD_RUN_TASK_ATTEMPT'\) !== '0'/);
  assert.doesNotMatch(source, /K_SERVICE|K_EXECUTION/);
  assert.match(source, /EXPECTED_INSTANCE = 'msp-zabbix:asia-northeast1:secumie-sg-shared-prod-db'/);
  assert.match(source, /EXISTING_ROLE_CONNECTION_LIMIT = 99/);
  assert.match(source, /SECURE_GUARD_CONNECTION_LIMIT = 5/);
  assert.match(source, /PRODUCTION_MANAGEMENT_RESERVE = 80/);
  assert.match(source, /EXISTING_DATABASE_ISOLATION_STOP/);
  assert.match(source, /superuser_reserved_connections/);
  assert.match(source, /reserved_connections/);
  assert.match(source, /TEST_HOOK_ENVIRONMENT_INVALID/);
});

test('Production bootstrap emits fixed safe events and no exception or credential material', () => {
  assert.match(source, /secure_guard_production_bootstrap_completed/);
  assert.match(source, /secure_guard_production_bootstrap_failed', stage/);
  assert.doesNotMatch(source, /console\.error\(error|stderr\.write\([^\n]*error/);
  assert.doesNotMatch(source, /DB_BOOTSTRAP_PASSWORD.*process\.stdout|SG_RUNTIME_DB_PASSWORD.*process\.stdout/);
  assert.match(source, /SCRAM-SHA-256/);
  assert.match(source, /scramVerifier\(required\(spec\.passwordEnv\)\)/);
});

test('Staging entrypoint remains isolated from Production constants', () => {
  assert.match(stagingSource, /secumie-sg-shared-staging-db\/secure_guard_staging/);
  assert.doesNotMatch(stagingSource, /secure_guard_runtime_prod|secumie-sg-shared-prod-db/);
});

test('Dedicated bootstrap image is pinned Node 24 nonroot with only pg at runtime', () => {
  assert.deepEqual(runtimePackage.dependencies, { pg: '8.22.0' });
  assert.match(dockerfile, /FROM node:24-alpine@sha256:[a-f0-9]{64}/);
  assert.match(dockerfile, /apk upgrade --no-cache/);
  assert.match(dockerfile, /rm -rf \/usr\/local\/lib\/node_modules\/npm/);
  assert.match(dockerfile, /USER node/);
  assert.match(dockerfile, /COPY --from=production-deps[^\n]*\/runtime\/node_modules \.\/node_modules/);
  assert.match(dockerfile, /secureGuardProductionBootstrap\.js/);
  assert.doesNotMatch(dockerfile, /migrations\/secure_guard|dist\/server\.js|public\//);
  assert.match(cloudBuild, /logging: CLOUD_LOGGING_ONLY/);
  assert.doesNotMatch(cloudBuild, /gcloud\s+run|jobs\s+execute/);
});

test('One-time Production Job fixes digest placeholders, Secret versions and no retries', () => {
  assert.match(job, /secure-guard-db-bootstrap-prod-once/);
  assert.match(job, /@sha256:__BOOTSTRAP_IMAGE_DIGEST__/);
  assert.match(job, /taskCount: 1/);
  assert.match(job, /parallelism: 1/);
  assert.match(job, /maxRetries: 0/);
  assert.match(job, /timeoutSeconds: '900'/);
  assert.match(job, /run\.googleapis\.com\/network-interfaces: '\[\{"network":"default","subnetwork":"default"\}\]'/);
  assert.match(job, /--private-ip/);
  assert.match(job, /cloud-sql-proxy@sha256:e0cbea7b63455c1635d354ef456696d019dd02a5db47bf1994e849823e71ae89/);
  assert.match(job, /secumie-sg-shared-prod-db/);
  assert.match(job, /SG_BOOTSTRAP_RECOVERY_APPROVED, value: 'false'/);
  for (const secret of [
    'secumie-prod-db-bootstrap-password',
    'secure-guard-prod-db-runtime-password',
    'secure-guard-prod-db-overage-password',
    'secure-guard-prod-db-migration-password',
  ]) assert.match(job, new RegExp(secret));
  assert.equal((job.match(/key: '1'/g) || []).length, 4);
});
