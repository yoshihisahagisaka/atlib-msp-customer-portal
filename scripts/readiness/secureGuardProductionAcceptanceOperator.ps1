param(
  [Parameter(Mandatory=$true)][string]$Step1Path,
  [string]$PsqlPath,
  [string]$NodePath = 'node.exe',
  [string]$HostName = '127.0.0.1',
  [int]$Port = 65432,
  [string]$CaPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$project = 'msp-zabbix'
$instance = 'secumie-sg-shared-prod-db'
$database = 'secure_guard'
$adminSecret = 'secumie-prod-db-bootstrap-password'
$step1Sha = '94f6f0c101285b5565a4d29eb833c8f59bf32f1b41d9c8e4f2569321ea65e167'
$acceptanceSql = Join-Path $PSScriptRoot 'secureGuardProductionAcceptance.sql'
$denyHelper = Join-Path $PSScriptRoot 'secureGuardConnectionDenied.cjs'
$roles = @(
  [pscustomobject]@{ Name='secure_guard_runtime_prod'; Secret='secure-guard-prod-db-runtime-password'; DbCreate='f'; SchemaCreate='f' },
  [pscustomobject]@{ Name='secure_guard_overage_prod'; Secret='secure-guard-prod-db-overage-password'; DbCreate='f'; SchemaCreate='f' },
  [pscustomobject]@{ Name='secure_guard_migration_prod'; Secret='secure-guard-prod-db-migration-password'; DbCreate='t'; SchemaCreate='t' }
)
$success = $false
$dbEnabled = $false
$adminPassword = $null
$rolePassword = $null

function Assert-Hash([string]$Path,[string]$Expected) {
  if (-not (Test-Path -LiteralPath $Path)) { throw "ASSET_MISSING:$Path" }
  $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $Expected) { throw "ASSET_SHA_MISMATCH:$Path" }
}

function Get-Secret([string]$Name) {
  $value = & gcloud.cmd secrets versions access 1 --secret=$Name --project=$project
  if ($LASTEXITCODE -ne 0 -or -not $value) { throw "SECRET_ACCESS_STOP:$Name" }
  return [string]$value
}

function Invoke-Psql([string]$Db,[string]$User,[string]$Password,[string]$SqlPath) {
  $old = $env:PGPASSWORD
  try {
    $env:PGPASSWORD = $Password
    $output = @(& $PsqlPath -X -w -A -t -h $HostName -p $Port -U $User -d $Db -v ON_ERROR_STOP=1 -P pager=off -f $SqlPath 2>&1)
    return [pscustomobject]@{ ExitCode=$LASTEXITCODE; Lines=$output }
  } finally { $env:PGPASSWORD = $old }
}

function Assert-SqlResult([object]$Result,[string]$Marker,[bool]$RequireCommit) {
  if ($Result.ExitCode -ne 0) { throw "SQL_EXIT_STOP:$Marker" }
  $text = $Result.Lines -join "`n"
  if ($text -match '(?m)^(ERROR|FATAL|WARNING):' -or $text -match '(?m)^ROLLBACK$') { throw "SQL_OUTPUT_STOP:$Marker" }
  if ($RequireCommit -and @($Result.Lines | Where-Object { $_ -eq 'COMMIT' }).Count -ne 1) { throw "SQL_COMMIT_STOP:$Marker" }
  if ($Marker -and @($Result.Lines | Where-Object { $_ -match [regex]::Escape($Marker) }).Count -ne 1) { throw "SQL_MARKER_STOP:$Marker" }
}

function Invoke-Denial([string]$Role,[string]$Password,[string]$BlockedDb,[string]$CaPem) {
  $names = @('SG_DENY_HOST','SG_DENY_PORT','SG_DENY_DATABASE','SG_DENY_USER','SG_DENY_PASSWORD','SG_DENY_CA_PEM')
  $saved = @{}
  foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
  try {
    $env:SG_DENY_HOST=$HostName; $env:SG_DENY_PORT=[string]$Port; $env:SG_DENY_DATABASE=$BlockedDb
    $env:SG_DENY_USER=$Role; $env:SG_DENY_PASSWORD=$Password; $env:SG_DENY_CA_PEM=$CaPem
    $result = @(& $NodePath $denyHelper 2>&1)
    if ($LASTEXITCODE -ne 0) { throw "DENIAL_STOP:${Role}:${BlockedDb}:$($result -join ' ')" }
    $json = $result[-1] | ConvertFrom-Json
    if ($json.result -ne 'DENIED' -or $json.code -ne '42501' -or $json.severity -ne 'FATAL') { throw "DENIAL_RESULT_STOP:${Role}:${BlockedDb}" }
  } finally {
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$saved[$name],'Process') }
  }
}

function Set-FailClosed {
  if (-not $adminPassword) { return }
  $sql = Join-Path ([IO.Path]::GetTempPath()) ('sg-failclosed-'+[guid]::NewGuid().ToString('N')+'.sql')
  try {
    [IO.File]::WriteAllText($sql,"ALTER DATABASE secure_guard ALLOW_CONNECTIONS false;`nSELECT datallowconn::text || '|' || (SELECT count(*) FROM pg_stat_activity WHERE datname='secure_guard')::text FROM pg_database WHERE datname='secure_guard';`n",[Text.UTF8Encoding]::new($false))
    $result = Invoke-Psql 'postgres' 'postgres' $adminPassword $sql
    if ($result.ExitCode -ne 0 -or ($result.Lines -notcontains 'f|0')) { throw 'FAIL_CLOSED_VERIFY_STOP' }
  } finally { Remove-Item -LiteralPath $sql -Force -ErrorAction SilentlyContinue }
}

try {
  if (-not $PsqlPath -or -not (Test-Path -LiteralPath $PsqlPath)) { throw 'PSQL16_NOT_FOUND' }
  if (-not $CaPath -or -not (Test-Path -LiteralPath $CaPath)) { throw 'CA_NOT_FOUND' }
  if ((& $PsqlPath --version) -notmatch 'psql \(PostgreSQL\) 16\.') { throw 'PSQL16_REQUIRED' }
  Assert-Hash $Step1Path $step1Sha
  if (-not (Test-Path $acceptanceSql) -or -not (Test-Path $denyHelper)) { throw 'OPERATOR_ASSET_MISSING' }
  $env:PGSSLMODE='verify-ca'; $env:PGSSLROOTCERT=$CaPath; $env:PGCONNECT_TIMEOUT='8'
  $adminPassword = Get-Secret $adminSecret

  $preflight = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($preflight,"SELECT current_user||'|'||current_database()||'|'||(current_setting('server_version_num')::int/10000)::text||'|'||datallowconn::text||'|'||(SELECT count(*) FROM pg_stat_activity WHERE datname='secure_guard')::text FROM pg_database WHERE datname='secure_guard';`n",[Text.UTF8Encoding]::new($false))
    $pre = Invoke-Psql 'postgres' 'postgres' $adminPassword $preflight
    if ($pre.ExitCode -ne 0 -or $pre.Lines.Count -ne 1 -or $pre.Lines[0] -ne 'postgres|postgres|16|f|0') { throw 'PREFLIGHT_STOP' }
  } finally { Remove-Item $preflight -Force -ErrorAction SilentlyContinue }

  $step1 = Invoke-Psql 'postgres' 'postgres' $adminPassword $Step1Path
  Assert-SqlResult $step1 'SG_RESUME_DATABASE_ACL_VERIFIED' $true
  $dbEnabled = $true
  $readback = Invoke-Psql $database 'postgres' $adminPassword $acceptanceSql
  Assert-SqlResult $readback 'SG_REMAINING_READBACK_PASS' $true

  $roleSql = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($roleSql,"SELECT current_user||'|'||current_database()||'|'||has_database_privilege(current_user,current_database(),'CONNECT')::text||'|'||has_database_privilege(current_user,current_database(),'CREATE')::text||'|'||has_database_privilege(current_user,current_database(),'TEMPORARY')::text||'|'||has_schema_privilege(current_user,'public','USAGE')::text||'|'||has_schema_privilege(current_user,'public','CREATE')::text||'|'||has_database_privilege(current_user,current_database(),'CONNECT WITH GRANT OPTION')::text||'|'||has_schema_privilege(current_user,'public','USAGE WITH GRANT OPTION')::text||'|'||(SELECT ssl::text FROM pg_stat_ssl WHERE pid=pg_backend_pid());`n",[Text.UTF8Encoding]::new($false))
    $caPem = [IO.File]::ReadAllText($CaPath)
    foreach ($spec in $roles) {
      $rolePassword = Get-Secret $spec.Secret
      $auth = Invoke-Psql $database $spec.Name $rolePassword $roleSql
      $expected = "$($spec.Name)|secure_guard|true|$($spec.DbCreate -eq 't')|false|true|$($spec.SchemaCreate -eq 't')|false|false|true".ToLowerInvariant()
      if ($auth.ExitCode -ne 0 -or $auth.Lines.Count -ne 1 -or $auth.Lines[0].ToLowerInvariant() -ne $expected) { throw "ROLE_AUTH_STOP:$($spec.Name)" }
      foreach ($blocked in @('secumie_insight','secumie_general')) { Invoke-Denial $spec.Name $rolePassword $blocked $caPem }
      $rolePassword = $null
    }
  } finally { Remove-Item $roleSql -Force -ErrorAction SilentlyContinue }
  $success = $true
  [pscustomobject]@{ Result='PASS'; Database=$database; DenialChecks=6; ProductionNoGo=$true } | ConvertTo-Json -Compress
} catch {
  if ($dbEnabled) { Set-FailClosed }
  throw
} finally {
  Remove-Item Env:PGPASSWORD,Env:PGSSLMODE,Env:PGSSLROOTCERT,Env:PGCONNECT_TIMEOUT -ErrorAction SilentlyContinue
  $adminPassword=$null; $rolePassword=$null
  if (-not $success) { Write-Error 'SECURE_GUARD_PRODUCTION_ACCEPTANCE_STOP' }
}
