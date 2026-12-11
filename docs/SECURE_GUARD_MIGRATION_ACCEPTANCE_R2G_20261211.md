# Secure Guard Production Migration independent acceptance R2-G

Date: 2026-12-11 JST

## Scope

This review branch joins the already accepted R2 process/evidence boundary to one isolated PostgreSQL 16 TLS normal path. It does not authorize or connect to Production or Staging.

Base: PR #28 commit `18cd772d597321c6184814b50d5b979469c430c1`.

The earlier reported SQL SHA `3b015377159cb13113c6710e660f26929afd82da083d2de7fac4da104bccd3c8` and validator SHA `a4fac187c4cc1f5dfbe27468fbc52c914d62c6645aed68b54b5ac45e686cc669` could not be recovered as files. They are not claimed as restored. The R2-G SQL and validator are new, reviewable translations of the fixed PR #26/#28 contracts and have new SHA-256 values in `secure-guard-migration-acceptance-r2g-assets.json`.

## Reused fixed contracts

- PR #26 `839bc5a048af31ddd2778a1ad57e89d3c6f9ef5a`
  - fixed 001–006 manifest and migrations
  - isolated post-migration role/ACL/owner contract
- PR #27 `b9bc0e6c3c6e4e4c37b4aa0fe1433365beeea52c`
  - PostgreSQL 16 service, PGDG psql 16, TLS and capacity fixture pattern
  - native process timeout/stdout/stderr/exit-code boundary
- PR #28 `18cd772d597321c6184814b50d5b979469c430c1`
  - `secureGuardProductionMigrationAcceptance.cjs` query set
  - Production manifest and role names

## R2-G translation map

| Fixed contract | R2-G implementation |
|---|---|
| read-only transaction and timeouts | `BEGIN TRANSACTION READ ONLY`, statement 5s, lock 1s |
| identity | database, migration role, PostgreSQL 16, `pg_stat_ssl.ssl=true` |
| ledger | exact six filenames and SHA-256 values from the fixed manifest |
| empty business data | exact 12 business tables, each count zero |
| objects | 13 tables including ledger; every table/sequence/index owner is migration role |
| structure | primary/foreign/unique/check constraint and index facts |
| roles | exact three roles, attributes and connection limits 2/2/1 |
| boundary | zero SG memberships and zero PUBLIC database/schema ACL entries |
| effective DB/schema ACL | all three CONNECT/USAGE; migration-only CREATE |
| database separation | six SG-to-SECU:MIE and eight SECU:MIE-to-SG checks are false |
| runtime | CRUD on 12 business tables and sequence rights; no ledger SELECT |
| overage | exact seven positive privileges and nine negative privileges |
| delegation | no database/schema/table grant option for any SG role |
| evidence | raw stdout/stderr SHA, validator output, stages, cleanup, final marker and manifest |

## OS boundary

The database integration job runs on GitHub-hosted Ubuntu with PowerShell 7 because the existing PostgreSQL 16 service fixture is Linux-based. It does not claim a new Windows PowerShell 5.1 database E2E. Windows PowerShell 5.1 process-control behavior remains covered by accepted R2 and PR #27; the shared boundary in R2-G is the reviewed native argument/exit/stdout/stderr/timeout, validator, raw evidence and cleanup contract.

## Safety

- Exact review-branch push trigger; one job; run attempt 1.
- `contents: read`; checkout credentials are not persisted.
- Synthetic credentials only; no Actions secrets, OIDC, environment, GCP auth, or external database.
- Fixture uses loopback `postgres:16` only and is removed during entrypoint cleanup.
- Production NO-GO, Draft and all Security Gates remain unchanged.
