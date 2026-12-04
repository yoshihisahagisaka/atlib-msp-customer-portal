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

Preflight requires the exact target instance, PostgreSQL 16, both existing SECU:MIE databases and their exact production roles, target database absence, either zero target roles or all three exact roles, zero related memberships and connection-budget headroom. Any mismatch stops before DDL.

The role transaction and database ACL transaction remain separate. If database creation or later configuration is failed or unknown, retain all evidence and resources, do not retry, delete, recreate or manually repair. Acceptance must verify owner, authentication, exact role attributes/limits, membership zero, PUBLIC revocation, schema/database ACL, empty public tables, absent migration ledger, and bidirectional isolation from both existing production databases.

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
