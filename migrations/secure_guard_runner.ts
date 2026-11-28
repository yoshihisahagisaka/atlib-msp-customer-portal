import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import type { PoolClient } from 'pg';
import { createSecureGuardDatabasePool, readSecureGuardDatabaseSettings } from '../src/db/secureGuardDatabase';

function approvedMigrationSha256(sql: string): string {
  // Keep this rule identical to verifySecureGuardMigrationManifest.cjs: only line endings are
  // canonicalized. SQL tokens, whitespace, encoding and the trailing newline remain significant.
  const canonicalSql = sql.replace(/\r?\n/g, '\r\n');
  return createHash('sha256').update(canonicalSql, 'utf8').digest('hex');
}

async function shutdownCloudSqlProxy(): Promise<void> {
  const url = process.env.CLOUD_SQL_PROXY_ADMIN_URL;
  if (!url) return;
  if (url !== 'http://127.0.0.1:9091/quitquitquit') {
    throw new Error('Secure Guard migration proxy endpoint mismatch');
  }
  const response = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error('Secure Guard migration proxy shutdown failed');
}

/**
 * Explicitly approved, empty-database SG-only migrations. Never call the Portal migration runner
 * with a Secure Guard connection: it applies all legacy 001+ scripts to the selected database.
 */
async function main(): Promise<void> {
  if (process.env.SECURE_GUARD_MIGRATION_APPROVED !== 'true') {
    throw new Error('Secure Guard migration needs explicit staging/production approval');
  }
  const targetConfirmation =
    'msp-zabbix:asia-northeast1:secumie-sg-shared-staging-db/secure_guard_staging';
  if (process.env.SECURE_GUARD_MIGRATION_TARGET_CONFIRMATION !== targetConfirmation) {
    throw new Error('Secure Guard migration target confirmation mismatch');
  }
  // The existing CI path stays isolated. Real Staging 006 has its own explicit approval,
  // never inferred from the general migration approval or from the 005 execution.
  const offlineMfa = process.env.SECURE_GUARD_MFA_OFFLINE_006 === 'true';
  const stagingMfa = process.env.SECURE_GUARD_MFA_STAGING_006_APPROVED === 'true';
  const manifest006 = path.basename(process.env.SECURE_GUARD_MIGRATION_MANIFEST ?? '') ===
    'secure-guard-staging-001-006.json';
  if (offlineMfa && stagingMfa) throw new Error('Conflicting Secure Guard MFA migration approvals');
  if (offlineMfa) {
    if (process.env.CI !== 'true' || process.env.NODE_ENV !== 'test'
      || process.env.SECURE_GUARD_DB_HOST !== '127.0.0.1'
      || process.env.SECURE_GUARD_DB_PORT !== '55432'
      || !!process.env.SECURE_GUARD_DB_SOCKET_PATH
      || path.basename(process.env.SECURE_GUARD_MIGRATION_MANIFEST ?? '') !== 'secure-guard-staging-001-006.json') {
      throw new Error('Secure Guard MFA migration 006 is permitted only on isolated CI PostgreSQL 16');
    }
  } else if (stagingMfa) {
    if (!manifest006 || process.env.NODE_ENV !== 'production'
      || process.env.CI === 'true'
      || process.env.SECURE_GUARD_DB_HOST !== '127.0.0.1'
      || process.env.SECURE_GUARD_DB_PORT !== '5432'
      || !!process.env.SECURE_GUARD_DB_SOCKET_PATH
      || process.env.CLOUD_SQL_PROXY_ADMIN_URL !== 'http://127.0.0.1:9091/quitquitquit') {
      throw new Error('Secure Guard MFA 006 requires the approved Staging proxy configuration');
    }
  } else if (manifest006) {
    throw new Error('Secure Guard MFA 006 requires explicit offline CI-only guard or separate Staging approval');
  }
  const settings = readSecureGuardDatabaseSettings(process.env, 'migration');
  if (!settings) throw new Error('Secure Guard migration requires a dedicated database');
  if (settings.name !== 'secure_guard_staging'
    || settings.user !== 'secure_guard_migration_staging') {
    throw new Error('Secure Guard migration identity mismatch');
  }
  const migrationDir = path.resolve(
    process.env.SECURE_GUARD_MIGRATIONS_DIR ?? '/app/migrations/secure_guard',
  );
  const manifestPath = path.resolve(
    process.env.SECURE_GUARD_MIGRATION_MANIFEST
      ?? '/app/migration-manifests/secure-guard-staging-001-005.json',
  );
  const verifierPath = path.resolve(
    process.env.SECURE_GUARD_MIGRATION_VERIFIER
      ?? '/app/scripts/readiness/verifySecureGuardMigrationManifest.cjs',
  );
  // Manifest verification is intentionally before pool creation and therefore before the
  // independent ledger's first DDL statement.
  execFileSync(process.execPath, [verifierPath, manifestPath, migrationDir, 'true'], {
    stdio: 'inherit',
  });
  const pool = createSecureGuardDatabasePool(settings);
  let client: PoolClient | undefined;
  let locked = false;
  try {
    client = await pool.connect();
    const identity = await client.query<{ database: string; role: string; version: string }>(
      `SELECT current_database() AS database,
              current_user AS role,
              current_setting('server_version') AS version`,
    );
    if (identity.rows[0]?.database !== 'secure_guard_staging'
      || identity.rows[0]?.role !== 'secure_guard_migration_staging'
      || !identity.rows[0]?.version.startsWith('16.')) {
      throw new Error('Secure Guard migration server identity mismatch');
    }
    await client.query('SELECT pg_advisory_lock($1::bigint)', ['6004588700000105']);
    locked = true;
    if (stagingMfa) {
      // No DDL on the real 006 path until all five existing checksums and the
      // effective schema access repaired after 005 have been verified.
      const expected = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).migrations.slice(0, 5);
      const ledger = await client.query('SELECT filename, sha256 FROM secure_guard_schema_migrations ORDER BY filename');
      if (JSON.stringify(ledger.rows) !== JSON.stringify(expected.map((entry: {filename: string; sha256: string}) =>
        ({ filename: entry.filename, sha256: entry.sha256 })))) {
        throw new Error('Secure Guard Staging 006 requires the exact applied 001-005 ledger');
      }
      const boundary = await client.query<{ ok: boolean }>(`SELECT bool_and(
        has_schema_privilege(r, 'public', 'USAGE')
        AND NOT has_schema_privilege(r, 'public', 'CREATE')
        AND NOT has_schema_privilege(r, 'public', 'USAGE WITH GRANT OPTION')
      ) AS ok FROM unnest(ARRAY['secure_guard_runtime_staging','secure_guard_overage_staging']) AS roles(r)`);
      if (boundary.rows[0]?.ok !== true) throw new Error('Secure Guard Staging 006 schema boundary mismatch');
    }
    await client.query(`
      CREATE TABLE IF NOT EXISTS secure_guard_schema_migrations (
        filename TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const names = fs.readdirSync(migrationDir).filter((name) => /^\d+_[a-z0-9_]+\.sql$/.test(name)).sort();
    if (names.length === 0) throw new Error('No Secure Guard migrations found');
    const applied = await client.query<{ filename: string }>(
      'SELECT filename FROM secure_guard_schema_migrations',
    );
    for (const row of applied.rows) {
      if (!names.includes(row.filename)) throw new Error('Unknown Secure Guard migration in ledger');
    }

    for (const filename of names) {
      const sql = fs.readFileSync(path.join(migrationDir, filename), 'utf8');
      const sha256 = approvedMigrationSha256(sql);
      const existing = await client.query<{ sha256: string }>(
        'SELECT sha256 FROM secure_guard_schema_migrations WHERE filename = $1', [filename],
      );
      if (existing.rows.length > 0) {
        if (existing.rows[0]?.sha256 !== sha256) {
          throw new Error(`Secure Guard migration drift: ${filename}`);
        }
        console.log(`skip verified: ${filename}`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        if (filename === '006_mfa_identity.sql') {
          const rights = await client.query<{ ok: boolean }>(`SELECT bool_and(
            has_table_privilege('secure_guard_runtime_staging', t, p) = (p IN ('SELECT','INSERT','UPDATE','DELETE'))
            AND NOT has_table_privilege('secure_guard_overage_staging', t, p)
            AND NOT has_table_privilege('secure_guard_runtime_staging', t, p || ' WITH GRANT OPTION')
          ) AS ok FROM unnest(ARRAY['public.secure_guard_mfa_settings','public.secure_guard_mfa_challenges','public.secure_guard_mfa_recovery_codes']) AS tables(t)
          CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS privileges(p)`);
          if (rights.rows[0]?.ok !== true) throw new Error('Secure Guard MFA 006 effective privilege mismatch');
        }
        await client.query('INSERT INTO secure_guard_schema_migrations (filename, sha256) VALUES ($1, $2)', [filename, sha256]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      console.log(`applied: ${filename}`);
    }
  } finally {
    if (client) {
      if (locked) {
        try { await client.query('SELECT pg_advisory_unlock($1::bigint)', ['6004588700000105']); }
        catch { process.exitCode = 1; }
      }
      client.release();
    }
    await pool.end();
  }
}

main()
  .then(async () => shutdownCloudSqlProxy())
  .catch(async () => {
    // Do not log SQL, secret values, customer identities, or driver connection details.
    console.error('Secure Guard migration stopped; inspect restricted diagnostics.');
    try { await shutdownCloudSqlProxy(); }
    catch { console.error('Secure Guard migration proxy shutdown failed.'); }
    process.exitCode = 1;
  });
