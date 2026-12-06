# Secure Guard Production Bootstrap implementation contract — 2026-12-05

This is an offline implementation artifact. It does not authorize Cloud Build, IAM, Secret, Job, database, migration, deployment or traffic changes. Production remains NO-GO.

## Fixed target and execution path

- Project/region: `msp-zabbix` / `asia-northeast1`
- Cloud SQL: `secumie-sg-shared-prod-db`, Private IP through the fixed Cloud SQL Auth Proxy sidecar
- Database/owner: `secure_guard` / `postgres`
- One-time Job: `secure-guard-db-bootstrap-prod-once`, task/parallelism one, retry zero, timeout 900 seconds, no Scheduler
- Dedicated temporary SA: `secure-guard-db-bootstrap-prod@msp-zabbix.iam.gserviceaccount.com`
- Roles/limits: runtime 2, overage 2, migration 1; LOGIN, NOINHERIT, no administrative attributes, no memberships
- PUBLIC database/schema access is revoked. All three roles receive database CONNECT and schema USAGE. Only migration receives database CREATE and schema CREATE.
- `secumie_insight` and `secumie_general` remain mutually isolated from all Secure Guard roles.

## IAM and Secret plan for the separately approved execution

Create three Secret resources with one enabled version each. Values are generated through a non-logging stdin path and are never placed in CLI arguments, Git, Issue text or application logs. The Job references those three versions and the existing `secumie-prod-db-bootstrap-password` version 1.

Grant the temporary Job SA Secret Accessor separately on exactly those four Secrets. Grant Cloud SQL Client with this instance condition and an owner-approved expiration:

```text
resource.name == 'projects/msp-zabbix/instances/secumie-sg-shared-prod-db'
&& resource.service == 'sqladmin.googleapis.com'
```

The condition constrains the Google API connection permission; it does not constrain PostgreSQL's internal `postgres` authority. The Bootstrap code therefore independently fixes the target confirmation, database and role names and fails closed on any existing or drifted target.

After a successful Execution and complete acceptance only, delete the one-time Job and remove the temporary SA's four Secret Accessor bindings and Cloud SQL Client binding, plus any temporary Service Account User binding. Keep the three Secret resources and their version 1 values for separately approved runtime/migration deployment. Do not reuse or modify a SECU:MIE SA or Job.

## Image and Proxy security gate

The dedicated image is pinned Node.js 24 Alpine, runs as the nonroot `node` user and contains only the compiled Production entrypoint plus the locked `pg` runtime dependency. It upgrades the runtime OS packages during the reviewed build and removes npm/corepack CLIs. It excludes TypeScript, Web application code and migration SQL. Build once from an exact reviewed commit, label the source revision, fix the Artifact Registry digest, and require Trivy plus GCP Artifact Analysis to report Critical/High/Unknown zero. The initially evaluated Distroless digest was rejected because CI measured two fixed HIGH OpenSSL findings; the gate was not relaxed.

The Job template fixes the Proxy digest. Before Production execution, scan that exact Proxy digest under the same Critical/High/Unknown zero rule. A tag, mutable application image, incomplete scan, UNKNOWN finding or exception is STOP; the gate is not weakened.

## Execution and recovery contract

Preflight fixes the official Cloud Run Job identity (`CLOUD_RUN_JOB`, `CLOUD_RUN_EXECUTION`, `CLOUD_RUN_TASK_INDEX`, `CLOUD_RUN_TASK_COUNT`, `CLOUD_RUN_TASK_ATTEMPT`), instance connection name, loopback host/port, Proxy admin endpoint, database and `postgres` executor before DDL. It requires the exact Job name, one task, index zero and first attempt. `K_SERVICE` and `K_EXECUTION` are not used. CI-only fault hooks are rejected whenever any Cloud Run Job variable is present and unless all of CI, test mode and loopback are present. It requires PostgreSQL 16, both existing SECU:MIE databases and their exact production roles, attributes and mutual CONNECT isolation, target database absence, zero related memberships and Production connection capacity. The Production calculation verifies the eight existing role limits total exactly 99, adds the Secure Guard limit 5, and applies the established Production reserve `max(80, server reserved + 5, observed + 5)` against the measured maximum (400 in the latest evidence). The former Staging `available >= 78 / used <= 18` thresholds are not reused.

Fresh construction with zero target roles is the default. An exact three-role recovery state stops unless a separately approved execution explicitly sets `SG_BOOTSTRAP_RECOVERY_APPROVED=true`; the committed Production Job fixes it to `false`. Partial roles or drift always stop. The isolated PostgreSQL 16 recovery regression remains as evidence only and does not authorize automatic Production recovery.

Role passwords are converted in-process to PostgreSQL SCRAM-SHA-256 verifiers before SQL construction. Plaintext Secret values are never included in `CREATE ROLE` or application output. The verifier itself remains credential material. Before execution, read-only metadata and logging configuration checks must prove that Cloud SQL SQL statement logging, parameter logging, error statement logging and database audit logging cannot record the verifier-bearing DDL or its parameters. The verifier must not be copied to evidence. If non-exposure cannot be proven without changing the shared database settings, STOP; do not change those settings in this work.

The execution preflight must record only the non-secret results of `SHOW log_statement`, `SHOW log_min_error_statement`, `SHOW log_parameter_max_length`, `SHOW log_parameter_max_length_on_error`, installed audit extensions and their effective settings, plus the applicable Cloud SQL database-audit configuration and log sinks. `log_statement` must not capture DDL, error-statement logging must not capture a failed verifier-bearing statement, parameter logging must be disabled, and no database audit policy may capture the statement or parameters. A value that is unknown, inherited but unresolved, or broader than this contract is STOP. Do not run a verifier-bearing probe and do not change a flag, extension, audit policy, sink or retention setting as part of the Bootstrap.

The database is created with `ALLOW_CONNECTIONS false`. While connected to `postgres`, Bootstrap first revokes PUBLIC CONNECT/TEMPORARY, grants only the three fixed database principals, and verifies PUBLIC revocation and cross-database isolation. Only then does it enable connections and configure the `public` schema. A schema-configuration failure restores `ALLOW_CONNECTIONS false`; a failure to prove that fail-closed state remains a STOP. PUBLIC database access is never re-enabled, including on later acceptance failure.

The role transaction, database-level ACL preparation and schema ACL transaction remain separate. If database creation or later configuration is failed or unknown, retain all evidence and resources, do not retry, delete, recreate or manually repair. Acceptance must verify owner, `datallowconn`, authentication, exact role attributes/limits, membership zero, PUBLIC revocation, schema/database ACL, empty public tables, absent migration ledger, and bidirectional isolation from both existing production databases.

## Review-close evidence and independent image gates

The 2026-12-05 review-close change updates only the application runtime pins `openssl`, `libcrypto3` and `libssl3` from `3.5.9-r1` to the published `3.5.10-r0`. The first complete scan then exposed the current base's BusyBox CVE-2026-140044 at `1.37.0-r31`; `busybox`, `busybox-binsh` and `ssl_client` are therefore fixed to the scanner- and repository-confirmed `1.37.0-r32`. Application behavior and all unrelated dependencies are unchanged. Security thresholds remain unrelaxed.

CI reports four gates independently: the dedicated Bootstrap image, the fixed Proxy digest, the application image, and the existing Migration image. A PASS for one is never substituted for another. Any residual Migration image finding remains a STOP for that artifact and is reported without an exception or threshold relaxation.

On 2026-12-05, the official `gcr.io/distroless/nodejs24-debian13:nonroot` tag resolved read-only to index `sha256:8beef58914f2d015cc01f24e8b004761363b7613163049cb7b751eb475cfe5a7` and amd64 manifest `sha256:f9f75f48618a01ccf6871e0781f0381700b974943d703f17b26dec3dd6cec51f`. Direct inspection of its package-status layer found `libssl3t64 3.5.9-1~deb13u1`, not Debian's fixed `3.5.10-1~deb13u1`. The existing Migration digest is therefore unchanged and its Security Gate remains STOP. No alternate base, package injection, exception or scan suppression is permitted without a later reviewed artifact.

## GCP build and execution outline (not authorized here)

1. Require exact reviewed Git SHA, Green Bootstrap CI and clean source archive.
2. Submit `cloudbuild.secure-guard-bootstrap-production.yaml` once with `_SOURCE_REVISION` and a new non-overwriting tag.
3. Read back Build SUCCESS, immutable digest, source label, nonroot UID, only `pg`, and absence of npm/Web/migration artifacts.
4. Run Trivy and on-demand Artifact Analysis for both Bootstrap and fixed Proxy digests; require C/H/U = 0.
5. Create and read back the temporary SA, three Secrets/version 1, exact IAM and one-time Job spec.
6. Execute once only after a separate Owner approval. On FAILED/UNKNOWN, preserve state and STOP.
7. Run SELECT-only acceptance, record non-secret evidence, then remove the Job and temporary IAM only on complete PASS.

The reviewed Build invocation is fixed to the committed config and source revision:

```powershell
gcloud.cmd builds submit . `
  --project=msp-zabbix `
  --region=asia-northeast1 `
  --config=cloudbuild.secure-guard-bootstrap-production.yaml `
  --substitutions="_SOURCE_REVISION=<REVIEWED_40_SHA>,_IMAGE=asia-northeast1-docker.pkg.dev/msp-zabbix/cloud-run-source-deploy/secure-guard-db-bootstrap-production:<NEW_NONOVERWRITING_TAG>" `
  --timeout=900s
```

Read back the completed Build and resolve the immutable digest before scanning. Scan both immutable references, never a tag:

```powershell
gcloud.cmd artifacts docker images scan `<BOOTSTRAP_IMAGE_AT_DIGEST>` --project=msp-zabbix --remote --location=asia
gcloud.cmd artifacts docker images scan `"gcr.io/cloud-sql-connectors/cloud-sql-proxy@sha256:e2f76afa419dafa07229fdfe7dfaf5814f68c6e4b82658669ef187d90c9c55d0`" --project=msp-zabbix --remote --location=asia
```

`list-vulnerabilities` must return zero CRITICAL, HIGH and UNKNOWN findings for both scan IDs. A scan error, incomplete result or finding is STOP. The exact reviewed Job YAML is rendered with the Bootstrap digest and applied only after the separate execution approval; `--execute-now` is prohibited.

Before applying IAM, save the existing Project and four Secret policies. Add bindings without replacing policies. The Cloud SQL Client condition is exactly:

```text
resource.name == 'projects/msp-zabbix/instances/secumie-sg-shared-prod-db'
&& resource.service == 'sqladmin.googleapis.com'
```

and is combined with the separately approved expiry expression. Read back the condition, member, role and expiry before creating the Job. If the condition is rejected or cannot be proven effective, do not fall back to an unconditional Project binding.

Cleanup is conditional on full database acceptance: delete only `secure-guard-db-bootstrap-prod-once`, remove only bindings whose member is the dedicated temporary SA (and the separately recorded temporary Service Account User binding), and verify the three Secret resources/version 1 remain enabled. Never delete or mutate `secumie-db-bootstrap-prod`, its SA, its Secrets, existing SECU:MIE databases or their ACLs.

Migration, application deployment, DNSFilter writes, traffic changes and Production publication remain out of scope.

## Production Migration preparation (2026-12-05)

The stacked review branch adds an explicit `production` target to the existing dedicated Migration artifact. It reuses the immutable 001-004 SQL, packages only the reviewed Production 005/006 variants, and verifies `secure-guard-production-001-006.json` before creating a database pool. The Production image contains Node.js 24 Distroless nonroot, locked `pg` 8.22.0, the compiled dedicated runner, six Production SQL files, one Production manifest and the verifier. Staging SQL and manifests are deliberately absent from the final Production target.

The Production runner requires both general and Production approval flags, the exact target confirmation, dedicated DB mode, the fixed database and migration role, the five official Cloud Run Job variables, loopback port 5432 and the fixed one-time Job name. The isolated CI route is separate: it requires an explicit offline flag, CI/test, loopback port 55432 and the absence of all Cloud Run Job variables. Mixed Production/CI or Staging/Production flags stop before database connection.

After manifest verification and connection, but before ledger DDL, Production preflight verifies PostgreSQL 16, database/role identity, all three role attributes and connection limits, zero related memberships, PUBLIC database/schema revocation, the exact CONNECT/CREATE/USAGE boundary with no grant options, bidirectional separation from `secumie_insight` and `secumie_general`, and an empty public schema with no migration ledger. An existing ledger, business table, partial migration or unexpected membership is STOP; this path has no recovery, replay or automatic retry.

The committed one-time Job is intentionally non-executable: both approval flags are `false`. A separately approved Execution must override both to `true` without changing the persistent Job. It uses only the Production migration SA candidate and migration password Secret version 1, with task/parallelism 1, retry 0, timeout 900, fixed Proxy digest, private IP and default VPC. Runtime, overage and bootstrap Secrets are not referenced. Migration execution, IAM/Secret creation and Production DB changes remain unapproved.

Post-migration acceptance is SELECT-only and records the fixed six-row ledger, twelve empty business tables, owners, constraints/indexes, role attributes, zero membership, PUBLIC revocation, runtime CRUD, restricted overage privileges including denial of MFA/audit/ledger data, sequence rights, no DDL/grant options and bidirectional DB separation. The application, DNSFilter, Slack and Production publication are not started by this lane.

The existing official Distroless digest still carries the previously recorded fixed HIGH OpenSSL findings. Code, manifest, PG16 and artifact validation continue, but Production Migration Image Security remains STOP until the official fixed Distroless artifact is available and passes both Trivy and GCP Artifact Analysis with Critical/High/Unknown zero. No custom base, injected package, exclusion or threshold relaxation is authorized.
