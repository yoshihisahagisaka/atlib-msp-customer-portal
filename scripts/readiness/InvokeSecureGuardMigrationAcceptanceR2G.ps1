param(
  [Parameter(Mandatory=$true)][string]$PsqlPath,
  [Parameter(Mandatory=$true)][string]$SqlPath,
  [Parameter(Mandatory=$true)][string]$ValidatorPath,
  [Parameter(Mandatory=$true)][string]$ManifestPath,
  [Parameter(Mandatory=$true)][string]$FixturePath,
  [Parameter(Mandatory=$true)][string]$EvidenceRoot,
  [Parameter(Mandatory=$true)][string]$ExpectedCommit
)
$ErrorActionPreference='Stop';Set-StrictMode -Version Latest
$runId=[guid]::NewGuid().ToString('N');$evidence=Join-Path $EvidenceRoot $runId;$original=$null;$cleanupError=$null;$validated=$false;$post=$false;$cleanup=$false
New-Item -ItemType Directory -Path $evidence -Force|Out-Null
function Sha([string]$p){(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
function Save([string]$name,$value){$p=Join-Path $evidence $name;[IO.File]::WriteAllText($p,($value|ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false));$p}
function Native([string]$file,[string[]]$arguments,[int]$timeout){$p=[Diagnostics.Process]::new();try{$p.StartInfo.FileName=$file;$p.StartInfo.Arguments=(($arguments|ForEach-Object{if($_-match'[\s"]'){'"'+([string]$_).Replace('"','\"')+'"'}else{$_}})-join' ');$p.StartInfo.UseShellExecute=$false;$p.StartInfo.RedirectStandardOutput=$true;$p.StartInfo.RedirectStandardError=$true;$p.StartInfo.CreateNoWindow=$true;if(-not$p.Start()){throw 'NATIVE_START_STOP'};$o=$p.StandardOutput.ReadToEndAsync();$e=$p.StandardError.ReadToEndAsync();if(-not$p.WaitForExit($timeout)){try{$p.Kill($true)}catch{$p.Kill()};throw 'NATIVE_TIMEOUT_STOP'};if(-not[Threading.Tasks.Task]::WaitAll(@($o,$e),5000)){throw 'NATIVE_PIPE_STOP'};[pscustomobject]@{ExitCode=$p.ExitCode;Out=$o.Result;Err=$e.Result}}finally{$p.Dispose()}}
function Stage([string]$name,[scriptblock]$body){$s=[Diagnostics.Stopwatch]::StartNew();try{$v=&$body;Save "$name.json" ([ordered]@{stage=$name;result='PASS';elapsedMs=$s.ElapsedMilliseconds})|Out-Null;$v}catch{Save "$name.json" ([ordered]@{stage=$name;result='STOP';elapsedMs=$s.ElapsedMilliseconds;error=$_.Exception.Message})|Out-Null;throw}}
try{
  Stage 'PRE_GATE' {
    if($env:GITHUB_EVENT_NAME-ne'push'-or$env:GITHUB_REF-ne'refs/heads/review/sg-migration-acceptance-r2g-20261211'-or$env:GITHUB_RUN_ATTEMPT-ne'1'-or$env:GITHUB_SHA-ne$ExpectedCommit){throw 'R2G_GITHUB_IDENTITY_STOP'}
    foreach($p in @($PsqlPath,$SqlPath,$ValidatorPath,$ManifestPath,$FixturePath)){if(-not(Test-Path -LiteralPath $p)){throw 'R2G_ASSET_MISSING_STOP'}}
    $v=Native $PsqlPath @('--version') 10000;if($v.ExitCode-ne0-or$v.Err-or$v.Out-notmatch'^psql \(PostgreSQL\) 16\.'){throw 'R2G_PSQL_VERSION_STOP'}
    Save 'asset-sha.json' ([ordered]@{sql=Sha $SqlPath;validator=Sha $ValidatorPath;manifest=Sha $ManifestPath;fixture=Sha $FixturePath;entrypoint=Sha $PSCommandPath})|Out-Null
  }
  Stage 'SQL' {
    $sql=Native $PsqlPath @('-X','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p','55432','-U','secure_guard_migration_prod','-d','secure_guard','-A','-t','-f',$SqlPath) 30000
    [IO.File]::WriteAllText((Join-Path $evidence 'sql.stdout'),$sql.Out,[Text.UTF8Encoding]::new($false));[IO.File]::WriteAllText((Join-Path $evidence 'sql.stderr'),$sql.Err,[Text.UTF8Encoding]::new($false));Save 'sql-process.json' ([ordered]@{exitCode=$sql.ExitCode;stdoutSha256=Sha (Join-Path $evidence 'sql.stdout');stderrSha256=Sha (Join-Path $evidence 'sql.stderr')})|Out-Null
    if($sql.ExitCode-ne0-or-not[string]::IsNullOrWhiteSpace($sql.Err)){throw 'R2G_SQL_STOP'}
  }
  Stage 'VALIDATOR' {
    $v=Native 'node' @($ValidatorPath,(Join-Path $evidence 'sql.stdout'),$ManifestPath) 10000
    [IO.File]::WriteAllText((Join-Path $evidence 'validator.stdout'),$v.Out,[Text.UTF8Encoding]::new($false));[IO.File]::WriteAllText((Join-Path $evidence 'validator.stderr'),$v.Err,[Text.UTF8Encoding]::new($false));if($v.ExitCode-ne0-or$v.Err-or$v.Out.Trim()-ne'R2G_ACCEPTANCE_VALIDATED'){throw 'R2G_VALIDATOR_STOP'};$script:validated=$true
  }
  Stage 'POST_GATE' {
    $s=Native $PsqlPath @('-X','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p','55432','-U','postgres','-d','postgres','-A','-t','-c',"SELECT count(*) FROM pg_stat_activity WHERE datname='secure_guard' AND pid<>pg_backend_pid()") 10000
    if($s.ExitCode-ne0-or$s.Err-or$s.Out.Trim()-ne'0'){throw 'R2G_SESSION_STOP'};Save 'post-gate-session.json' ([ordered]@{otherSecureGuardSessions=0})|Out-Null;$script:post=$true
  }
}catch{$original=$_.Exception.Message;Save 'original-error.json' ([ordered]@{error=$original;validated=$validated;post=$post})|Out-Null}
finally{
  try{$c=Native 'node' @($FixturePath,'cleanup') 30000;[IO.File]::WriteAllText((Join-Path $evidence 'cleanup.stdout'),$c.Out,[Text.UTF8Encoding]::new($false));[IO.File]::WriteAllText((Join-Path $evidence 'cleanup.stderr'),$c.Err,[Text.UTF8Encoding]::new($false));if($c.ExitCode-ne0-or$c.Err){throw 'R2G_CLEANUP_STOP'};$cleanup=$true}catch{$cleanupError=$_.Exception.Message}
  Save 'cleanup.json' ([ordered]@{result=if($cleanup){'PASS'}else{'STOP'};error=$cleanupError})|Out-Null
  $files=@(Get-ChildItem -LiteralPath $evidence -File|ForEach-Object{[ordered]@{name=$_.Name;sha256=Sha $_.FullName;length=$_.Length}});Save 'evidence-manifest.json' ([ordered]@{runId=$runId;files=$files;originalError=$original;cleanupError=$cleanupError})|Out-Null
}
$result=if(-not$original-and$validated-and$post-and$cleanup){'PASS'}else{'STOP'};Save 'final.json' ([ordered]@{result=$result;runId=$runId;evidence=$evidence})|Out-Null
Write-Output ([ordered]@{Result=$result;RunId=$runId;Evidence=$evidence;OriginalError=$original;CleanupError=$cleanupError}|ConvertTo-Json -Compress)
if($result-ne'PASS'){exit 1}
