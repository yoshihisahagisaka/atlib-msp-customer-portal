param(
  [Parameter(Mandatory=$true)][string]$Step1Path,
  [string]$PsqlPath,
  [string]$NodePath = 'node.exe',
  [string]$CaPath,
  [string]$AssetManifestPath,
  [Parameter(Mandatory=$true)][string]$AssetManifestSha256,
  [ValidateSet('Production','Isolated')][string]$Mode = 'Production',
  [ValidateSet('Accept','PreflightOnly','FailClosedOnly')][string]$Action = 'Accept',
  [string]$GcloudPath = 'gcloud.cmd',
  [int]$SecretTimeoutMs = 15000,
  [string]$ArmMarkerPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$project = 'msp-zabbix'
$instance = 'secumie-sg-shared-prod-db'
$database = 'secure_guard'
$adminSecret = 'secumie-prod-db-bootstrap-password'
$productionStep1Sha = '94f6f0c101285b5565a4d29eb833c8f59bf32f1b41d9c8e4f2569321ea65e167'
$HostName = '127.0.0.1'
$Port = if ($Mode -eq 'Production') { 65432 } else { [int]$env:SG_OPERATOR_TEST_PORT }
$acceptanceSql = Join-Path $PSScriptRoot 'secureGuardProductionAcceptance.sql'
$denyHelper = Join-Path $PSScriptRoot 'secureGuardConnectionDenied.cjs'
$roles = @(
  [pscustomobject]@{ Name='secure_guard_runtime_prod'; Secret='secure-guard-prod-db-runtime-password'; DbCreate='f'; SchemaCreate='f' },
  [pscustomobject]@{ Name='secure_guard_overage_prod'; Secret='secure-guard-prod-db-overage-password'; DbCreate='f'; SchemaCreate='f' },
  [pscustomobject]@{ Name='secure_guard_migration_prod'; Secret='secure-guard-prod-db-migration-password'; DbCreate='t'; SchemaCreate='t' }
)
$success = $false
$failClosedArmed = $false
$adminPassword = $null
$rolePassword = $null

function Assert-Hash([string]$Path,[string]$Expected) {
  if (-not (Test-Path -LiteralPath $Path)) { throw "ASSET_MISSING:$Path" }
  $actual=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($Path)))).Replace('-','').ToLowerInvariant()
  if ($actual -ne $Expected) { throw "ASSET_SHA_MISMATCH:$Path" }
}

function Get-Secret([string]$Name) {
  if ($Mode -eq 'Isolated') {
    $key = 'SG_TEST_SECRET_' + $Name.Replace('-','_').ToUpperInvariant()
    $value = [Environment]::GetEnvironmentVariable($key,'Process')
    if (-not $value) { throw "SECRET_ACCESS_STOP:$Name" }
    return $value
  }
  $quoted=@('secrets','versions','access','1',"--secret=$Name","--project=$project")|ForEach-Object{"'"+([string]$_).Replace("'","''")+"'"}
  $command="& '"+$GcloudPath.Replace("'","''")+"' "+($quoted-join' ')
  $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  $result=Invoke-Native 'powershell.exe' @('-NoProfile','-NonInteractive','-EncodedCommand',$encoded) $SecretTimeoutMs @{}
  if ($result.TimedOut -or $result.ExitCode -ne 0 -or $result.Stderr.Count -or $result.Stdout.Count -ne 1 -or -not $result.Stdout[0]) { throw "SECRET_ACCESS_STOP:$Name" }
  return [string]$result.Stdout[0]
}

function Invoke-Native([string]$File,[string[]]$Arguments,[int]$TimeoutMs=30000,[hashtable]$Environment=@{}) {
  $stdout=[IO.Path]::GetTempFileName(); $stderr=[IO.Path]::GetTempFileName()
  $saved=@{}
  try {
    foreach($key in $Environment.Keys){$saved[$key]=[Environment]::GetEnvironmentVariable($key,'Process');[Environment]::SetEnvironmentVariable($key,[string]$Environment[$key],'Process')}
    $psi=[Diagnostics.ProcessStartInfo]::new();$psi.FileName=$File;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
    $psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
    $psi.Arguments=($Arguments|ForEach-Object{if($_ -match '[\s"]'){ '"'+$_.Replace('"','\"')+'"' }else{$_}})-join' '
    $process=[Diagnostics.Process]::new();$process.StartInfo=$psi
    if($Mode-eq'Isolated' -and $failClosedArmed -and $env:SG_OPERATOR_TEST_NATIVE_UNPROVEN-eq'true'){throw 'NATIVE_TREE_KILL_UNPROVEN_STOP'}
    if(-not $process.Start()){throw 'NATIVE_START_STOP'}
    $outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
    $timedOut=-not $process.WaitForExit($TimeoutMs)
    if($timedOut){$killer=Start-Process taskkill.exe -ArgumentList @('/PID',[string]$process.Id,'/T','/F') -WindowStyle Hidden -PassThru -Wait;if($killer.ExitCode-ne0){$process.Kill();$null=$process.WaitForExit(5000);throw 'NATIVE_TREE_KILL_UNPROVEN_STOP'};if(-not$process.WaitForExit(5000)-or(Get-Process -Id $process.Id -ErrorAction SilentlyContinue)){throw 'NATIVE_TREE_KILL_UNPROVEN_STOP'}}
    if(-not[Threading.Tasks.Task]::WaitAll(@($outTask,$errTask),5000)){throw 'NATIVE_PIPE_WAIT_STOP'}
    $out=@(($outTask.Result -split "`r?`n")|Where-Object{$_ -ne ''});$err=@(($errTask.Result -split "`r?`n")|Where-Object{$_ -ne ''})
    [pscustomobject]@{ExitCode=if($timedOut){-999}else{$process.ExitCode};TimedOut=$timedOut;Stdout=$out;Stderr=$err}
  } finally {
    foreach($key in $Environment.Keys){[Environment]::SetEnvironmentVariable($key,$saved[$key],'Process')}
    Remove-Item $stdout,$stderr -Force -ErrorAction SilentlyContinue
  }
}

function Invoke-Psql([string]$Db,[string]$User,[string]$Password,[string]$SqlPath,[int]$TimeoutMs=30000) {
  $old = $env:PGPASSWORD
  try {
    return Invoke-Native $PsqlPath @('-X','-w','-A','-t','-h',$HostName,'-p',[string]$Port,'-U',$User,'-d',$Db,'-v','ON_ERROR_STOP=1','-P','pager=off','-f',$SqlPath) $TimeoutMs @{PGPASSWORD=$Password}
  } finally { $env:PGPASSWORD = $old }
}

function Assert-SqlResult([object]$Result,[string]$Marker,[bool]$RequireCommit) {
  if ($Result.TimedOut -or $Result.ExitCode -ne 0) { throw "SQL_EXIT_STOP:$Marker" }
  if (@($Result.Stdout|Where-Object{$_ -eq 'ROLLBACK'}).Count -or @($Result.Stderr|Where-Object{$_ -match '(?:^|:\s+)(?:ERROR|FATAL|WARNING):'}).Count) { throw "SQL_OUTPUT_STOP:$Marker" }
  if ($RequireCommit -and @($Result.Stdout | Where-Object { $_ -eq 'COMMIT' }).Count -ne 1) { throw "SQL_COMMIT_STOP:$Marker" }
  if ($Marker) {
    $markerLines=@($Result.Stdout|Where-Object{$_ -eq $Marker})+@($Result.Stderr|Where-Object{$_ -match ('NOTICE:\s{2}'+[regex]::Escape($Marker)+'$')})
    if($markerLines.Count -ne 1){throw "SQL_MARKER_STOP:$Marker"}
    $unexpected=@($Result.Stderr|Where-Object{$_ -notmatch ('NOTICE:\s{2}'+[regex]::Escape($Marker)+'$')})
    if($unexpected.Count){throw "SQL_STDERR_STOP:$Marker"}
  } elseif($Result.Stderr.Count){throw 'SQL_STDERR_STOP'}
}

function Invoke-Denial([string]$Role,[string]$Password,[string]$BlockedDb,[string]$CaPem) {
  $names = @('SG_DENY_HOST','SG_DENY_PORT','SG_DENY_DATABASE','SG_DENY_USER','SG_DENY_PASSWORD','SG_DENY_CA_PEM')
  $saved = @{}
  foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
  try {
    $env:SG_DENY_HOST=$HostName; $env:SG_DENY_PORT=[string]$Port; $env:SG_DENY_DATABASE=$BlockedDb
    $env:SG_DENY_USER=$Role; $env:SG_DENY_PASSWORD=$Password; $env:SG_DENY_CA_PEM=$CaPem
    $result=Invoke-Native $NodePath @($denyHelper) 15000 @{}
    if($result.TimedOut -or $result.ExitCode -ne 0 -or $result.Stderr.Count -or $result.Stdout.Count -ne 1){throw "DENIAL_STOP:${Role}:${BlockedDb}"}
    $json = $result.Stdout[0] | ConvertFrom-Json
    if ($json.result -ne 'DENIED' -or $json.code -ne '42501' -or $json.severity -ne 'FATAL' -or $json.database-ne$BlockedDb -or $json.user-ne$Role) { throw "DENIAL_RESULT_STOP:${Role}:${BlockedDb}" }
  } finally {
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$saved[$name],'Process') }
  }
}

function Set-FailClosed {
  if (-not $adminPassword) { return }
  $sql = Join-Path ([IO.Path]::GetTempPath()) ('sg-failclosed-'+[guid]::NewGuid().ToString('N')+'.sql')
  $readback = Join-Path ([IO.Path]::GetTempPath()) ('sg-failclosed-readback-'+[guid]::NewGuid().ToString('N')+'.sql')
  try {
    [IO.File]::WriteAllText($sql,"BEGIN;`nSET LOCAL lock_timeout='5s';`nSET LOCAL statement_timeout='10s';`nDO `$`$ BEGIN IF current_database()<>'postgres' OR current_user<>'postgres' OR current_setting('server_version_num')::int/10000<>16 THEN RAISE EXCEPTION 'SG_FAIL_CLOSED_TARGET_STOP'; END IF; IF NOT pg_try_advisory_xact_lock(7161113::bigint) THEN RAISE EXCEPTION 'SG_FAIL_CLOSED_STEP1_BUSY'; END IF; IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname='secure_guard') THEN RAISE EXCEPTION 'SG_FAIL_CLOSED_ACTIVE_SESSION'; END IF; END `$`$;`nSELECT format('ALTER DATABASE %I ALLOW_CONNECTIONS false','secure_guard') FROM pg_database WHERE datname='secure_guard' AND datallowconn `\gexec`nCOMMIT;`n",[Text.UTF8Encoding]::new($false))
    $result = Invoke-Psql 'postgres' 'postgres' $adminPassword $sql
    if ($result.TimedOut -or $result.ExitCode -ne 0 -or $result.Stderr.Count -or $result.Stdout[-1]-ne'COMMIT') { throw 'FAIL_CLOSED_VERIFY_STOP' }
    [IO.File]::WriteAllText($readback,"SELECT datallowconn::text || '|' || (SELECT count(*) FROM pg_stat_activity WHERE datname='secure_guard')::text FROM pg_database WHERE datname='secure_guard';`n",[Text.UTF8Encoding]::new($false))
    $verified = Invoke-Psql 'postgres' 'postgres' $adminPassword $readback
    if ($verified.TimedOut -or $verified.ExitCode -ne 0 -or $verified.Stderr.Count -or $verified.Stdout.Count-ne1 -or $verified.Stdout[0]-ne'false|0') { throw 'FAIL_CLOSED_READBACK_STOP' }
  } finally { Remove-Item -LiteralPath $sql,$readback -Force -ErrorAction SilentlyContinue }
}

try {
  if (-not $PsqlPath -or -not (Test-Path -LiteralPath $PsqlPath)) { throw 'PSQL16_NOT_FOUND' }
  if ((& $PsqlPath --version) -notmatch 'psql \(PostgreSQL\) 16\.') { throw 'PSQL16_REQUIRED' }
  Assert-Hash $AssetManifestPath $AssetManifestSha256
  $manifest=Get-Content -LiteralPath $AssetManifestPath -Raw|ConvertFrom-Json
  foreach($asset in $manifest.assets){Assert-Hash (Join-Path $PSScriptRoot $asset.path) $asset.sha256}
  Assert-Hash $Step1Path $manifest.step1Sha256
  if($Mode-eq'Production' -and $manifest.step1Sha256-ne$productionStep1Sha){throw 'PRODUCTION_STEP1_SHA_STOP'}
  if(-not $CaPath){$CaPath=if($Mode-eq'Isolated'){$env:SG_OPERATOR_TEST_CA}else{$null}}
  if(-not(Test-Path $CaPath)){throw 'CA_NOT_FOUND'}
  $env:PGSSLMODE='verify-ca'; $env:PGSSLROOTCERT=$CaPath; $env:PGCONNECT_TIMEOUT='8'
  $adminPassword = Get-Secret $adminSecret

  if($Action-eq'FailClosedOnly'){
    Set-FailClosed
    if($ArmMarkerPath){Remove-Item -LiteralPath $ArmMarkerPath -Force -ErrorAction SilentlyContinue}
    [pscustomobject]@{Result='FAIL_CLOSED';Database=$database;Verified='false|0'}|ConvertTo-Json -Compress
    return
  }

  $preflight = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($preflight,"SELECT current_user||'|'||current_database()||'|'||(current_setting('server_version_num')::int/10000)::text||'|'||datallowconn::text||'|'||(SELECT count(*) FROM pg_stat_activity WHERE datname='secure_guard')::text FROM pg_database WHERE datname='secure_guard';`n",[Text.UTF8Encoding]::new($false))
    $pre = Invoke-Psql 'postgres' 'postgres' $adminPassword $preflight
    if($Mode-eq'Isolated' -and $env:SG_OPERATOR_TEST_INJECT-eq'PREFLIGHT_MISMATCH'){$pre.Stdout=@('postgres|postgres|16|true|0')}
    if ($pre.TimedOut -or $pre.ExitCode -ne 0 -or $pre.Stderr.Count -or $pre.Stdout.Count -ne 1 -or $pre.Stdout[0] -ne 'postgres|postgres|16|false|0') { throw 'PREFLIGHT_STOP' }
  } finally { Remove-Item $preflight -Force }

  if($Action-eq'PreflightOnly'){
    [pscustomobject]@{Result='PREFLIGHT_PASS';Database=$database;Verified='false|0'}|ConvertTo-Json -Compress
    return
  }

  if($ArmMarkerPath){$markerTemp="$ArmMarkerPath.tmp";[IO.File]::WriteAllText($markerTemp,'ARMED',[Text.UTF8Encoding]::new($false));Move-Item -LiteralPath $markerTemp -Destination $ArmMarkerPath -Force}
  $failClosedArmed = $true
  $step1 = Invoke-Psql 'postgres' 'postgres' $adminPassword $Step1Path
  if($Mode-eq'Isolated' -and $env:SG_OPERATOR_TEST_INJECT-eq'STEP1_MARKER_MISSING'){$step1.Stderr=@($step1.Stderr|Where-Object{$_-notmatch'SG_RESUME_DATABASE_ACL_VERIFIED'})}
  Assert-SqlResult $step1 'SG_RESUME_DATABASE_ACL_VERIFIED' $true
  $readback = Invoke-Psql $database 'postgres' $adminPassword $acceptanceSql
  if($Mode-eq'Isolated' -and $env:SG_OPERATOR_TEST_INJECT-eq'ACCEPTANCE_MARKER_MISSING'){$readback.Stdout=@($readback.Stdout|Where-Object{$_-ne'SG_REMAINING_READBACK_PASS'})}
  Assert-SqlResult $readback 'SG_REMAINING_READBACK_PASS' $true

  $roleSql = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($roleSql,"SELECT current_user||'|'||current_database()||'|'||has_database_privilege(current_user,current_database(),'CONNECT')::text||'|'||has_database_privilege(current_user,current_database(),'CREATE')::text||'|'||has_database_privilege(current_user,current_database(),'TEMPORARY')::text||'|'||has_schema_privilege(current_user,'public','USAGE')::text||'|'||has_schema_privilege(current_user,'public','CREATE')::text||'|'||has_database_privilege(current_user,current_database(),'CONNECT WITH GRANT OPTION')::text||'|'||has_schema_privilege(current_user,'public','USAGE WITH GRANT OPTION')::text||'|'||(SELECT ssl::text FROM pg_stat_ssl WHERE pid=pg_backend_pid());`n",[Text.UTF8Encoding]::new($false))
    $caPem = [IO.File]::ReadAllText($CaPath)
    foreach ($spec in $roles) {
      $rolePassword = Get-Secret $spec.Secret
      $auth = Invoke-Psql $database $spec.Name $rolePassword $roleSql
      if($Mode-eq'Isolated' -and $env:SG_OPERATOR_TEST_INJECT-eq'ROLE_AUTH_MISMATCH'){$auth.Stdout=@('injected|mismatch')}
      $expected = "$($spec.Name)|secure_guard|true|$($spec.DbCreate -eq 't')|false|true|$($spec.SchemaCreate -eq 't')|false|false|true".ToLowerInvariant()
      if ($auth.TimedOut -or $auth.ExitCode -ne 0 -or $auth.Stderr.Count -or $auth.Stdout.Count -ne 1 -or $auth.Stdout[0].ToLowerInvariant() -ne $expected) { throw "ROLE_AUTH_STOP:$($spec.Name)" }
      foreach ($blocked in @('secumie_insight','secumie_general')) { Invoke-Denial $spec.Name $rolePassword $blocked $caPem }
      $rolePassword = $null
    }
  } finally { Remove-Item $roleSql -Force }
  $finalSql=[IO.Path]::GetTempFileName()
  try{[IO.File]::WriteAllText($finalSql,"SELECT datallowconn::text||'|'||(SELECT count(*) FROM pg_stat_activity WHERE datname='secure_guard')::text FROM pg_database WHERE datname='secure_guard';`n",[Text.UTF8Encoding]::new($false));$final=Invoke-Psql 'postgres' 'postgres' $adminPassword $finalSql;if($Mode-eq'Isolated' -and $env:SG_OPERATOR_TEST_INJECT-eq'FINAL_STATE_MISMATCH'){$final.Stdout=@('true|1')};if($final.TimedOut-or$final.ExitCode-ne0-or$final.Stderr.Count-or$final.Stdout.Count-ne1-or$final.Stdout[0]-ne'true|0'){throw 'FINAL_STATE_STOP'}}finally{Remove-Item $finalSql -Force}
  $failClosedArmed = $false
  $success = $true
  [pscustomobject]@{ Result=if($Mode-eq'Production'){'OPERATOR_PASS_PENDING_LAUNCHER'}else{'PASS'}; Database=$database; DenialChecks=6; ProductionNoGo=$true } | ConvertTo-Json -Compress
} catch {
  $unproven=$_.Exception.Message-match'NATIVE_(?:TREE_KILL_UNPROVEN|PIPE_WAIT)_STOP'
  if($failClosedArmed -and $unproven){throw 'ARMED_PROCESS_STOP_UNPROVEN_STOP'}
  if ($failClosedArmed) { Set-FailClosed;if($ArmMarkerPath){Remove-Item -LiteralPath $ArmMarkerPath -Force -ErrorAction SilentlyContinue} }
  throw
} finally {
  Remove-Item Env:PGPASSWORD,Env:PGSSLMODE,Env:PGSSLROOTCERT,Env:PGCONNECT_TIMEOUT -ErrorAction SilentlyContinue
  $adminPassword=$null; $rolePassword=$null
}
