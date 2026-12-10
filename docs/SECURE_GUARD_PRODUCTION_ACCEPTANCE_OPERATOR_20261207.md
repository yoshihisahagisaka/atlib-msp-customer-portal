# Secure Guard Production acceptance operator correction (2026-12-07)

Status: offline implementation complete; Production execution remains **NO-GO**.

## Canonical and preserved assets

- Base: PR #25 commit `12cbe325e156f94d1aa1e4f628bacd1dcb177e62`.
- The fixed Step 1 remains external and is accepted only when its SHA-256 is
  `94f6f0c101285b5565a4d29eb833c8f59bf32f1b41d9c8e4f2569321ea65e167`.
- The committed Step 2 is not included or executed by this operator.
- PR #25 and PR #26 branches are not modified.

## Corrected contract

The former local operator contained a comment-only readback placeholder and
treated a matching error string as SQLSTATE evidence. It is superseded by:

- `secureGuardProductionAcceptance.sql`: a repeatable-read, read-only
  transaction that verifies the exact database, role, membership, capacity,
  database ACL, Cloud SQL management schema ACL, SG schema ACL, empty database,
  absent ledger, TLS session, one success marker, and one COMMIT.
- `secureGuardConnectionDenied.cjs`: a connection-only `pg.Client` helper. It
  sends no query and accepts only the server ErrorResponse pair
  `code=42501`, `severity=FATAL`. TLS CA verification is mandatory.
- `secureGuardProductionAcceptanceOperator.ps1`: fixed target/role/secret map,
  Step 1 hash gate, psql 16 gate, strict SQL output contract, real role
  authentication, six cross-database denial checks, and fail-closed cleanup.

## PostgreSQL 16 evidence

An isolated PostgreSQL 16 server was used on 2026-12-07 JST. A login role was
denied CONNECT to a real database. Results:

- `psql 16` with `VERBOSITY=verbose`: non-zero startup failure, but no literal
  structured `42501` in stderr.
- Existing locked `pg`/`pg-protocol`: the same server ErrorResponse exposed
  `code=42501` and `severity=FATAL`.
- No production, GCP, Secret Manager, IAM, or network operation was performed.

This proves why psql remains the administrator/readback client while the
existing `pg.Client` implementation is reused only for connection-denial
classification.

## Verification

- PowerShell 5.1 parser: 0 errors.
- Operator static/negative contract: 4 PASS.
- Real PostgreSQL 16 SQLSTATE integration: 1 PASS.
- Existing `npm test`: PASS.
- Secure Guard migration typecheck: PASS.
- `git diff --check`: PASS.

The integration workflow runs the operator contract and real PG16 SQLSTATE
test. Production connection, Step 1 execution, Migration, Deploy, Traffic, and
Merge remain prohibited pending the owner review of this independent Draft PR.

## 2026-12-08 final isolated acceptance

The full-path test now runs in its own disposable PostgreSQL 16 service, so
Staging roles and databases from unrelated tests cannot satisfy or contaminate
the Production fixture. Before the operator starts, the test records and
asserts the complete 3 SG / 8 SECU role set, attributes, limits, zero SG
memberships, database states, TLS, `max_connections=400`, database ACL count,
schema ACL count, and zero SG sessions.

The actual operator completed its normal path over TLS. Thirteen negative
process executions were also performed: nine preflight/asset/secret failures
and four failures after fail-closed was armed. Every armed failure returned the
database to `datallowconn=false` with zero sessions. The fixture cleanup then
removed only the databases and roles it created.

The reviewed Windows Production entry point is committed as
`secureGuardProductionAcceptanceLauncher.ps1`. It fixes the project, region,
instance, VM, IAP/PuTTY forwarding path and local port; verifies RUNNABLE,
PostgreSQL 16, backup, PITR, no competing operation and Cloud Run readiness;
uses the instance CA with `verify-ca`; invokes the fixed operator; checks
services again; and verifies tunnel/listener, CA and environment cleanup.
It was not executed against GCP in this offline task.

Raw-byte SHA-256 values:

- launcher: `faf088ce34b4dc371ce9589cc9ebce6a8ea3adafb11202670845bd77c526bb66`
- operator: `73bf54d34d3dd913d427fba4b11c0b8329b0d081b263edf6cb26d0d58c81c23b`
- asset manifest: `4ab59c7fba920af05bf8ccf373e9d4b1559084571e93947d5fd1bfe3c5152e60`
- fixed Step 1: `94f6f0c101285b5565a4d29eb833c8f59bf32f1b41d9c8e4f2569321ea65e167`
- read-only acceptance SQL: `0df7568d539927db8655b5d8c908cae77a94ca01e1953b442b263c4c9fd6c6eb`
- denial helper: `6942c3b824f29eb5faf09325cc80acd249269a1d2c255c770c80f3f0f8c7122a`
- dynamic E2E: `ff4b253eed623edad0918747bd56035865da572625ff3ed3ba8dd4a00023e36a`

CI evidence: run `47995630888`, job `147238160076`, PASS in 49 seconds.
Production remains **NO-GO** and the Migration Security Gate remains in force.

## 2026-12-10 Production Launcher limited correction

The launcher boundary was corrected without changing the accepted database
SQL or database design. It now starts the established gcloud/PuTTY/IAP path
through a UTF-16LE `EncodedCommand`, checks the exact loopback forward and
requires the listener PID to belong to the launched process tree. It records
only owned PIDs and never terminates an unrelated listener.

The pre/post GCP gate fixes the project, region, instance, private IP, CA
validity and the five protected Cloud Run services. A post-gate failure after
the operator succeeds invokes the operator's bounded `FailClosedOnly` path and
requires `false|0`. Final PASS is emitted only after the owned process,
listener, temporary CA and process environment are gone. Native stdout/stderr,
process exit, kill and pipe waits are finite.

Windows PowerShell 5.1 dynamic evidence used non-secret isolated external-I/O
fixtures. The normal path, post-gate STOP, fail-closed state and cleanup all
passed. The Linux PostgreSQL 16 operator test now requires the exact STOP
classification and rejects timeout exit 124 for all 13 negative cases. A
separate `windows-latest` CI job runs the Launcher boundary acceptance.

Raw-byte SHA-256 values for this review state:

- launcher: `7a14681283cdfbe8e06494c061827f241f375b64c4ede8f3d168e9b9243200ff`
- operator: `68350cc49f5c61a48648bf37b8e5ef7ccc4e0e6c51ac013bb9de3b7ec42d5a7e`
- fixed Step 1: `94f6f0c101285b5565a4d29eb833c8f59bf32f1b41d9c8e4f2569321ea65e167`
- read-only acceptance SQL: `0df7568d539927db8655b5d8c908cae77a94ca01e1953b442b263c4c9fd6c6eb`
- denial helper: `6942c3b824f29eb5faf09325cc80acd249269a1d2c255c770c80f3f0f8c7122a`
- asset manifest: `4ab59c7fba920af05bf8ccf373e9d4b1559084571e93947d5fd1bfe3c5152e60`
- listener fixture: `a5f9ba5a7ff0145bbb3adf4b59ed604bc154f7907f22d2b8f950599a9049d775`
- operator fixture: `979d7f4492018954081bf4d66e9acd6639edc60ac65e0d9fa7c4d9334d5a7a00`
- Windows Launcher E2E: `56acf5e5b247f7c1734f12c2099ed1e30f733ab3c7aa5c05b7dd8f3783feb0ce`

No Production or GCP operation was performed. Production remains **NO-GO**;
the Migration Security Gate and Draft state remain unchanged.

## 2026-12-10 execution boundary and Proxy Security correction

The remaining Windows execution boundary is fail-closed without changing the
accepted SQL or database design. Every `gcloud.cmd` invocation now uses the
established PowerShell UTF-16LE `EncodedCommand` boundary and bounded native
stdout, stderr, process and pipe waits. A non-secret `.cmd` fixture proves that
a spaced argument and an equals-form option cross the real Windows batch-file
boundary unchanged.

Once the acceptance operator starts, any abnormal exit or unavailable result
invokes the bounded `FailClosedOnly` path and independently requires the exact
`false|0` result. A normal acceptance ends its target-database connection and
uses a new `postgres` database connection for the final exact `true|0`
catalog/session readback. The Launcher emits its single final PASS only after
the post-GCP gate and owned-process, listener, CA and environment cleanup pass.

Windows PowerShell 5.1 dynamic evidence covers the normal path, post-gate
failure, unknown operator result, fail-closed readback, `.cmd` argument
boundary and cleanup. Raw-byte SHA-256 values are:

- launcher: `b2eb819fc9fcbd7b5fb662bbf6d02fed694430a7c3b8e6b1687ff141c18e67e4`
- operator: `aa8d1b5215ad43ae7a10c1008e96ed713063375d8feb63980c2b41f22464674c`
- operator fixture: `407738da1504f5faa3ee425badfa37c5ad33904578cc39948975db9b46d05880`
- gcloud `.cmd` fixture: `73d4d7d98745f820df75cb25261852a55323bc0febd3ee11d7f81c34405c18a0`
- Windows Launcher E2E: `98973097e2b4e2d95869f3cdf6324baab5f4bef088827a5a12682a8f3c96dadd`

The saved Proxy scan artifact `16358092906` reported eight findings against
the former immutable digest: two `golang.org/x/net` findings at `v0.63.0`
(fixed in `v0.64.0`) and six Go `stdlib` findings at `v1.27.4` (fixed in
`v1.27.5`, with five also fixed on the `1.26.12` line). The CVEs are
`CVE-2026-97044`, `CVE-2026-97047`, `CVE-2026-97048`, `CVE-2026-97049`,
`CVE-2026-97050`, and `CVE-2026-97053`; `97044` and `97047` affect both
reported packages. All artifact severities are `UNKNOWN`, so the existing
Critical/High/Unknown gate correctly counted eight.

The official-registry replacement candidate
`sha256:e0cbea7b63455c1635d354ef456696d019dd02a5db47bf1994e849823e71ae89`
was evaluated by the unchanged CI Security Gate in run `48470040947`. It
failed with Critical/High/Unknown `9`, so it was rejected and was not retained
in the Production template. In addition to the six CVE IDs above, the
candidate reports `GO-2026-5932` in `golang.org/x/crypto` `v0.58.0` (fixed in
`0.58.1-0.20261009181718-2f1f834330b2`); its `golang.org/x/net` is `v0.62.0`
and its Go `stdlib` remains `v1.27.4`. The existing Proxy digest and Security
STOP therefore remain unchanged pending an official immutable image that
passes Critical/High/Unknown zero. This gate remains separate from the
Migration Image Security Gate.

No Production or GCP operation was performed. Production remains **NO-GO**;
the Migration Security Gate and Draft state remain unchanged.

## 2026-12-10 final pre-execution safety boundary

The launcher now runs an explicit read-only operator preflight before arming
the mutating acceptance path. A preflight mismatch stops without invoking the
fail-closed mutation path, preserving the zero-change contract. The accepting
operator repeats the same exact `postgres|postgres|16|false|0` check before
fixed Step 1.

After Step 1 is armed, a timeout or unavailable result stops the owned native
process tree before fail-close is attempted. Fail-close first refuses to run
while any `secure_guard` session remains, then requires the exact final
`false|0` catalog readback. An unproved process stop or cleanup produces an
explicit unproved STOP and can never emit final PASS. Secret Manager access is
bounded by a 15-second default native timeout and uses the established UTF-16LE
`EncodedCommand` boundary; its timeout path is dynamically tested with a
non-secret slow fixture.

Windows PowerShell 5.1 dynamic evidence covers normal completion, preflight
zero-change STOP, post-gate fail-close, unknown-result owned-child termination,
exact `false|0`, cleanup-unproved STOP and bounded Secret retrieval. Raw-byte
SHA-256 values are:

- launcher: `6e82624d3aa0d3f710b6afe4c2c14197f0440c2f16ebc802be8a59f82453a2fb`
- operator: `2b41d8667a39ecca4b31811516a9d3b96f8780aa4414a997ba6bc7ee62318845`
- operator fixture: `b4a8a912955e5d912846e51aedfd51cf7999938226f734c62e9acfb56fbd5ce3`
- psql version fixture: `2b65921712d0a9d46226acb0343b38e8bb45a633697888afbb07c172b1a73221`
- bounded Secret fixture: `631291a5ad059a9582d896ff6d860c56a35da94ae79c0451fe1d55b5ed64431f`
- Windows Launcher E2E: `aea4ad9aa3e5a392e4f1ef553e67e792d19e88777fd83201f41c8b41e4477204`

The rejected Proxy candidate was not revisited. Its Security STOP remains
pending an official immutable image that passes the unchanged gate. No
Production or GCP operation was performed. Production remains **NO-GO**; all
Security Gates and the Draft state remain unchanged.

## 2026-12-10 default safe-return final delta

The accepting operator now writes a run-unique, non-secret atomic arm marker
only after its own exact read-only preflight passes and immediately before
fixed Step 1. The launcher therefore distinguishes a known pre-arm STOP from
an armed or unknown result. A pre-arm mismatch performs no recovery DDL. If
owned-process-tree termination or pipe completion is unproved while armed,
the launcher emits an unproved STOP and does not invoke recovery DDL.

Safe return reuses fixed Step 1's PostgreSQL advisory transaction lock
`7161113`. It verifies the `postgres` database, `postgres` role, PostgreSQL 16,
lock ownership and zero target sessions before conditionally disabling target
connections in the same transaction. Lock contention fails before DDL. After
COMMIT, a separate administrator connection must independently return exact
`false|0`; otherwise recovery remains unproved.

Changed-boundary evidence covers Accept-internal preflight mismatch with zero
database change, an unproved owned tree with no recovery DDL, live PostgreSQL
16 advisory-lock contention with no DDL, and lock-released safe return with
independent `false|0`. Raw-byte SHA-256 values are:

- launcher: `5f026f35027e3daffa74e81c0a27120f9ca5025a9545ea3ecb0e882811a36531`
- operator: `7651f548df435c7b079aef122f517ba02e1e6a68984cf465b8fd54f76407e1ed`
- operator fixture: `e14a25313b04c10c15497d409d011fa6b156aa20e4be6d9d73ab29aec3efc2f9`
- Windows Launcher E2E: `ae453a9caab36a2b1c2e52a3e49b64620ac2007dc4afa9921cd786463b729ee9`

Fixed Step 1, database design, Application and Migration are unchanged. No
Production or GCP operation was performed. Production remains **NO-GO**; the
Proxy and Migration Security Gates and Draft state remain unchanged.

## 2026-12-10 GCP pre-gate JSON-array boundary correction

The one approved Production launcher execution stopped before IAP and database
access with `CLOUD_SQL_OPERATION_STOP:PRE`, while the immediate read-back
returned zero running operations. Windows PowerShell 5.1 reproduction confirmed
the cause: `ConvertFrom-Json` returns a JSON array as one non-enumerated array
object, so wrapping `[]` with the prior `@(Json ...)` expression produced an
outer count of one.

The launcher now distinguishes JSON objects from JSON lists. All list responses
(operations, backups and services) must be a valid JSON array and are explicitly
enumerated before collection. Empty output, JSON `null`, malformed JSON,
unexpected object/list shape, nonzero native exit and stderr all stop rather
than becoming an empty list. The encoded gcloud boundary explicitly propagates
`LASTEXITCODE`. Operation filters and all existing gate thresholds are
unchanged.

Windows PowerShell 5.1 dynamically verified empty/one/multiple list counts of
0/1/2 and the malformed/null/object/nonzero fail-closed paths. The existing
launcher boundary E2E remains green. A read-only live gcloud comparison returned
array-shaped output with normalized counts: operations 0, latest backups 1 and
regional services 12. No IAP, database or Secret connection, SQL, Production or
GCP change was performed. A new Owner approval is required before any launcher
Production execution. Production remains **NO-GO** and Draft, Proxy and
Migration Security Gates remain in force.

## 2026-12-10 protected-service project-scope correction

The live `msp-zabbix` inventory contains twelve Ready services. The established
internal PPAP production set in that project is `ppap-upload-service`,
`ppap-download-service` and `ppap-virus-scan`; the scan service is Ready at
revision `ppap-virus-scan-recipient-note-fix2` and its non-secret Cloud SQL
annotation targets `msp-customer-portal-db`.

`ppap-sso-verify-service` is separately Ready at revision
`ppap-sso-verify-service-00020-vqm` in project `atlib-sso-verify-spike`. Its
Cloud SQL annotation also targets `msp-customer-portal-db`, not the acceptance
target `secumie-sg-shared-prod-db`. Historical inventory records the deliberate
project split for OAuth consent isolation. It must not be required as though it
were an `msp-zabbix` service.

The fixed same-project protected set is therefore corrected only by replacing
`ppap-sso-verify-service` with `ppap-virus-scan`. The five-service exact-set,
Ready condition, before/after revision-and-URL equality and all other GCP gate
conditions remain strict. No service, GCP, database or Secret change was made.
Production execution requires a new fixed Launcher SHA and separate Owner
approval. Production remains **NO-GO**; Draft, Proxy and Migration Security
Gates remain in force.

## 2026-12-10 arm handoff limited correction

The operator now retains the atomic `ARMED` marker after its final database
readback and while returning its result. The launcher alone consumes the
marker after it has validated the exact operator result and completed the
post-GCP gate. A lost result therefore remains visibly armed and enters the
existing proven safe-return path. An unproved result preserves the non-secret
marker as evidence and cannot be classified as pre-arm.

The operator's own bounded native wrapper now treats an unsuccessful process
tree termination as `NATIVE_TREE_KILL_UNPROVEN_STOP`. Its armed catch path
does not run recovery DDL and propagates the fixed
`ARMED_PROCESS_STOP_UNPROVEN_STOP` classification to the launcher. The
launcher preserves that classification instead of converting it to an
ordinary operator failure.

Changed-boundary Windows PowerShell 5.1 evidence covers normal arm handoff,
result loss followed by proven safe return, outer tree-stop uncertainty, and
inner operator tree-stop uncertainty with no recovery DDL. The isolated TLS
PostgreSQL 16 test additionally requires the inner unproved marker to remain
and the target database state to remain unchanged. Raw-byte SHA-256 values:

- launcher: `ace0c6400c7f1dc6d5cbfbd9634fdb8ee9b9ec48646df7aa0c7010d004f6dde2`
- operator: `3070d8ceda8d33c6363a2233a430434566a2a1685fda3f3869d26706046cec73`
- operator fixture: `5f1ac47c01f25b493cabbd9ade4fd152c62b80bcb39ab6f2a605c7130b8e2f6c`
- Windows Launcher E2E: `6275efd7288d216ce42779675e446664b6693942c71fe2ddfb3234d5aa05606f`

No Production or GCP operation was performed. Fixed SQL, database design,
Application and Migration remain unchanged. Production remains **NO-GO**; the
Proxy and Migration Security Gates and Draft state remain unchanged.
