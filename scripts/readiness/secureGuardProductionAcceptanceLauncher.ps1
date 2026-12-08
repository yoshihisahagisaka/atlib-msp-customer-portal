param(
  [Parameter(Mandatory=$true)][string]$OperatorPath,
  [Parameter(Mandatory=$true)][string]$OperatorSha256,
  [Parameter(Mandatory=$true)][string]$Step1Path,
  [Parameter(Mandatory=$true)][string]$PsqlPath,
  [Parameter(Mandatory=$true)][string]$NodePath,
  [Parameter(Mandatory=$true)][string]$AssetManifestPath,
  [Parameter(Mandatory=$true)][string]$AssetManifestSha256
)
$ErrorActionPreference='Stop';Set-StrictMode -Version Latest
$project='msp-zabbix';$region='asia-northeast1';$zone='asia-northeast1-a';$instance='secumie-sg-shared-prod-db';$vm='msp-frontend-server';$port=65432
$tunnel=$null;$listenerPid=$null;$caPath=$null;$startedAt=[DateTime]::UtcNow
function Raw-Sha([string]$p){if(-not(Test-Path -LiteralPath $p)){throw "LAUNCH_ASSET_MISSING:$p"};(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
function Gcloud-Json([string[]]$a){$raw=& gcloud.cmd @a --format=json;if($LASTEXITCODE-ne0){throw 'GCP_GATE_COMMAND_STOP'};$raw|ConvertFrom-Json}
function Step([string]$name,[scriptblock]$body){$s=[Diagnostics.Stopwatch]::StartNew();try{$value=&$body;Write-Host ([pscustomobject]@{stage=$name;result='PASS';elapsedMs=$s.ElapsedMilliseconds}|ConvertTo-Json -Compress);return $value}catch{Write-Host ([pscustomobject]@{stage=$name;result='STOP';elapsedMs=$s.ElapsedMilliseconds;error=$_.Exception.Message}|ConvertTo-Json -Compress);throw}}
try{
 Step 'ASSET_GATE' {if((Raw-Sha $OperatorPath)-ne$OperatorSha256){throw 'OPERATOR_SHA_STOP'};if((Raw-Sha $AssetManifestPath)-ne$AssetManifestSha256){throw 'MANIFEST_SHA_STOP'};if((Raw-Sha $Step1Path)-ne'94f6f0c101285b5565a4d29eb833c8f59bf32f1b41d9c8e4f2569321ea65e167'){throw 'STEP1_SHA_STOP'};if((&$PsqlPath --version)-notmatch'psql \(PostgreSQL\) 16\.16'){throw 'PSQL_16_16_STOP'}}
 $sql=Step 'GCP_GATE' {
  $cfg=&gcloud.cmd config get-value project 2>$null;if($LASTEXITCODE-ne0-or$cfg-ne$project){throw 'GCP_PROJECT_STOP'}
  $i=Gcloud-Json @('sql','instances','describe',$instance,'--project',$project);if($i.state-ne'RUNNABLE'-or$i.databaseVersion-ne'POSTGRES_16'-or-not$i.settings.backupConfiguration.enabled-or-not$i.settings.backupConfiguration.pointInTimeRecoveryEnabled){throw 'CLOUD_SQL_STATE_STOP'}
  $running=@(Gcloud-Json @('sql','operations','list','--instance',$instance,'--project',$project,'--filter','status!=DONE'));if($running.Count){throw 'CLOUD_SQL_OPERATION_STOP'}
  $backup=@(Gcloud-Json @('sql','backups','list','--instance',$instance,'--project',$project,'--limit','1'));if($backup.Count-ne1-or$backup[0].status-ne'SUCCESSFUL'){throw 'CLOUD_SQL_BACKUP_STOP'}
  $services=@(Gcloud-Json @('run','services','list','--project',$project,'--region',$region));if($services.Count-eq0-or@($services|Where-Object{$_.status.conditions|Where-Object{$_.type-eq'Ready'-and$_.status-ne'True'}}).Count){throw 'CLOUD_RUN_READY_STOP'}
  $private=@($i.ipAddresses|Where-Object{$_.type-eq'PRIVATE'}|Select-Object -ExpandProperty ipAddress);if($private.Count-ne1){throw 'PRIVATE_IP_STOP'}
  $script:caPath=Join-Path ([IO.Path]::GetTempPath()) ('sg-prod-ca-'+[guid]::NewGuid().ToString('N')+'.pem');[IO.File]::WriteAllText($script:caPath,[string]$i.serverCaCert.cert,[Text.UTF8Encoding]::new($false));if(-not(Test-Path $script:caPath)){throw 'CA_WRITE_STOP'}
  return $private[0]
 }
 Step 'IAP_TUNNEL' {
  $forward="-L 127.0.0.1:${port}:${sql}:5432";$dry=&gcloud.cmd compute ssh $vm --project=$project --zone=$zone --tunnel-through-iap --strict-host-key-checking=yes --ssh-flag='-N' --ssh-flag=$forward --dry-run;if($LASTEXITCODE-ne0-or($dry-join' ')-notmatch'putty\.exe'-or($dry-join' ')-notmatch[regex]::Escape($forward)){throw 'IAP_DRY_RUN_STOP'}
  $script:tunnel=Start-Process -FilePath 'gcloud.cmd' -ArgumentList @('compute','ssh',$vm,"--project=$project","--zone=$zone",'--tunnel-through-iap','--strict-host-key-checking=yes','--ssh-flag=-N',"--ssh-flag=$forward") -WindowStyle Hidden -PassThru
  $deadline=[DateTime]::UtcNow.AddSeconds(30);do{Start-Sleep -Milliseconds 250;$listener=Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen -ErrorAction SilentlyContinue}until($listener-or[DateTime]::UtcNow-ge$deadline);if(-not$listener-or$tunnel.HasExited){throw 'IAP_LISTENER_STOP'};$script:listenerPid=$listener.OwningProcess
 }
 Step 'OPERATOR' {& powershell.exe -NoProfile -File $OperatorPath -Mode Production -Step1Path $Step1Path -PsqlPath $PsqlPath -NodePath $NodePath -CaPath $caPath -AssetManifestPath $AssetManifestPath -AssetManifestSha256 $AssetManifestSha256;if($LASTEXITCODE-ne0){throw 'OPERATOR_STOP'}}
 Step 'POST_GCP_GATE' {$services=@(Gcloud-Json @('run','services','list','--project',$project,'--region',$region));if($services.Count-eq0-or@($services|Where-Object{$_.status.conditions|Where-Object{$_.type-eq'Ready'-and$_.status-ne'True'}}).Count){throw 'CLOUD_RUN_POST_READY_STOP'}}
}finally{
 $cleanup=$true;if($listenerPid){Stop-Process -Id $listenerPid -Force -ErrorAction SilentlyContinue};if($tunnel-and-not$tunnel.HasExited){Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue;$tunnel.WaitForExit(5000)|Out-Null};Start-Sleep -Milliseconds 250;if(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen -ErrorAction SilentlyContinue){$cleanup=$false};if($caPath-and(Test-Path $caPath)){Remove-Item -LiteralPath $caPath -Force};Remove-Item Env:PGPASSWORD,Env:PGSSLMODE,Env:PGSSLROOTCERT,Env:PGCONNECT_TIMEOUT -ErrorAction SilentlyContinue;[pscustomobject]@{stage='CLEANUP';result=if($cleanup){'PASS'}else{'STOP'};elapsedMs=([DateTime]::UtcNow-$startedAt).TotalMilliseconds}|ConvertTo-Json -Compress;if(-not$cleanup){throw 'CLEANUP_STOP'}
}
