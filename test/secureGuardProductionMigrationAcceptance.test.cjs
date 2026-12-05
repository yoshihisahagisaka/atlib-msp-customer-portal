'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'readiness',
  'secureGuardProductionMigrationAcceptance.cjs'), 'utf8');

test('Production migration acceptance is SELECT-only and fixes all Production boundaries', () => {
  assert.match(source, /BEGIN TRANSACTION READ ONLY/);
  assert.match(source, /statement_timeout='5000ms'/);
  assert.match(source, /lock_timeout='1000ms'/);
  for (const value of [
    'secure_guard_migration_prod', 'secure_guard_runtime_prod', 'secure_guard_overage_prod',
    'secure_guard_mfa_settings', 'secure_guard_mfa_challenges',
    'secure_guard_mfa_recovery_codes', 'secumie_insight', 'secumie_general',
    'WITH GRANT OPTION', 'secure_guard_production_migration_acceptance',
  ]) assert.match(source, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(source, /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b\s+(?:INTO|TABLE|ROLE|DATABASE|ON|FROM)/i);
  assert.doesNotMatch(source, /dist\/db\/secureGuard|secure_guard_runner/);
});
