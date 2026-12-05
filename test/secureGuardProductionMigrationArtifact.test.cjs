'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
const verifier = require('../scripts/readiness/verifySecureGuardMigrationManifest.cjs');
const stagingDir = path.join(root, 'migrations/secure_guard');
const productionDir = path.join(root, 'migrations/secure_guard_production');
const stagingPath = path.join(root, 'migration-manifests/secure-guard-staging-001-006.json');
const productionPath = path.join(root, 'migration-manifests/secure-guard-production-001-006.json');
const staging = JSON.parse(fs.readFileSync(stagingPath, 'utf8'));
const production = JSON.parse(fs.readFileSync(productionPath, 'utf8'));
const runner = fs.readFileSync(path.join(root, 'migrations/secure_guard_runner.ts'), 'utf8');
const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile.secure-guard-migration'), 'utf8');
const job = fs.readFileSync(path.join(root, 'deploy/secure-guard-db-migrate-prod-once.yaml.template'), 'utf8');

function withArtifact(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-prod-migration-'));
  try {
    for (const [i, { filename }] of production.migrations.entries()) {
      fs.copyFileSync(path.join(i < 4 ? stagingDir : productionDir, filename), path.join(dir, filename));
    }
    run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Production manifest reuses immutable 001-004 and validates six fixed files', () => {
  assert.deepEqual(production.migrations.slice(0, 4), staging.migrations.slice(0, 4));
  assert.notEqual(production.migrations[4].sha256, staging.migrations[4].sha256);
  assert.notEqual(production.migrations[5].sha256, staging.migrations[5].sha256);
  withArtifact(dir => {
    const result = verifier.verify(productionPath, dir, true, 'production');
    assert.deepEqual(result, {
      database: 'secure_guard',
      role: 'secure_guard_migration_prod',
      count: 6,
      filenames: staging.migrations.map(m => m.filename),
    });
  });
  assert.equal(verifier.verify(stagingPath, stagingDir, true).count, 6);
});

test('Production ACL variants preserve explicit table and sequence privileges, without schema-owner writes', () => {
  const five = fs.readFileSync(path.join(productionDir, production.migrations[4].filename), 'utf8');
  const six = fs.readFileSync(path.join(productionDir, production.migrations[5].filename), 'utf8');
  assert.match(five, /TO secure_guard_runtime_prod/);
  assert.match(five, /TO secure_guard_overage_prod/);
  assert.doesNotMatch(five, /GRANT\s+USAGE\s+ON\s+SCHEMA|ON ALL TABLES|ALTER DEFAULT PRIVILEGES|secure_guard_schema_migrations|_staging/i);
  assert.match(six, /TO secure_guard_runtime_prod/);
  assert.doesNotMatch(six, /_staging|secure_guard_overage_prod/);
  const stagedSix = fs.readFileSync(path.join(stagingDir, staging.migrations[5].filename), 'utf8');
  const normalized = sql => sql.replace(/\r?\n/g, '\n').replace(/^--[^\n]*\n/gm, '').trim();
  assert.equal(normalized(six), normalized(stagedSix.replaceAll('secure_guard_runtime_staging', 'secure_guard_runtime_prod')));
});

test('Production and Staging verification profiles cannot be interchanged or bypass strict mode', () => {
  withArtifact(dir => {
    assert.throws(() => verifier.verify(productionPath, dir, true), /explicit profile/);
    assert.throws(() => verifier.verify(productionPath, dir, false, 'production'), /requires strict/);
    assert.throws(() => verifier.verify(productionPath, dir, true, 'unknown'), /unknown verification profile/);
    assert.throws(() => verifier.verify(stagingPath, stagingDir, true, 'production'), /explicit profile/);
  });
});

test('Production manifest rejects changed and extra SQL', () => {
  withArtifact(dir => {
    const name = production.migrations[0].filename;
    fs.appendFileSync(path.join(dir, name), '\n-- drift\n');
    assert.throws(() => verifier.verify(productionPath, dir, true, 'production'), /SHA-256 mismatch/);
    fs.copyFileSync(path.join(stagingDir, name), path.join(dir, name));
    fs.writeFileSync(path.join(dir, '007_unapproved.sql'), 'SELECT 1;\n');
    assert.throws(() => verifier.verify(productionPath, dir, true, 'production'), /missing or additional migrations/);
  });
});

test('Production runner is fixed to the approved database, roles, Cloud Run Job and empty-database preflight', () => {
  for (const value of [
    'secumie-sg-shared-prod-db/secure_guard', 'secure_guard_migration_prod',
    'secure_guard_runtime_prod', 'secure_guard_overage_prod',
    'secure-guard-db-migrate-prod-once', 'SECURE_GUARD_MIGRATION_PRODUCTION_APPROVED',
    'SECURE_GUARD_MIGRATION_OFFLINE_CI', 'CLOUD_RUN_JOB', 'CLOUD_RUN_EXECUTION',
    'CLOUD_RUN_TASK_INDEX', 'CLOUD_RUN_TASK_COUNT', 'CLOUD_RUN_TASK_ATTEMPT',
    'Secure Guard production migration requires an empty database',
    'Secure Guard production migration database isolation mismatch',
  ]) assert.match(runner, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(runner, /execFileSync\(process\.execPath,[\s\S]*profile/);
  assert.ok(runner.indexOf('execFileSync(process.execPath') < runner.indexOf('createSecureGuardDatabasePool(settings)'));
});

test('Production image and one-shot Job contain only the fixed production artifact and safe disabled approvals', () => {
  assert.match(dockerfile, /AS production/);
  assert.match(dockerfile, /migrations\/secure_guard_production/);
  assert.match(dockerfile, /secure-guard-production-001-006\.json/);
  assert.match(dockerfile, /USER nonroot/);
  assert.match(job, /name: secure-guard-db-migrate-prod-once/);
  assert.match(job, /secure_guard_migration_prod/);
  assert.match(job, /secure-guard-prod-db-migration-password/);
  assert.match(job, /SECURE_GUARD_MIGRATION_APPROVED, value: 'false'/);
  assert.match(job, /SECURE_GUARD_MIGRATION_PRODUCTION_APPROVED, value: 'false'/);
  assert.match(job, /taskCount: 1/);
  assert.match(job, /parallelism: 1/);
  assert.match(job, /maxRetries: 0/);
  assert.doesNotMatch(job, /runtime-password|overage-password|bootstrap-password|Scheduler/i);
});
