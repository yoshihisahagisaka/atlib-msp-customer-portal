param([string]$Action='Accept',[string]$Mode,[string]$Step1Path,[string]$PsqlPath,[string]$NodePath,[string]$CaPath,[string]$AssetManifestPath,[string]$AssetManifestSha256,[string]$GcloudPath,[string]$ArmMarkerPath)
if($Action -eq 'PreflightOnly'){
  if($env:SG_LAUNCHER_PREFLIGHT_MISMATCH -eq 'true'){throw 'PREFLIGHT_STOP'}
  '{"Result":"PREFLIGHT_PASS","Verified":"false|0"}';exit 0
}
if($Action -eq 'FailClosedOnly'){[IO.File]::WriteAllText($env:SG_LAUNCHER_STATE,'false|0');if($ArmMarkerPath){Remove-Item -LiteralPath $ArmMarkerPath -Force -ErrorAction SilentlyContinue};'{"Result":"FAIL_CLOSED","Verified":"false|0"}';exit 0}
if($ArmMarkerPath){[IO.File]::WriteAllText($ArmMarkerPath,'ARMED')}
[IO.File]::WriteAllText($env:SG_LAUNCHER_STATE,'true|0')
if($env:SG_LAUNCHER_OPERATOR_UNKNOWN -eq 'true'){$sink=[IO.Path]::GetTempFileName();$child=Start-Process powershell.exe -ArgumentList @('-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 300') -RedirectStandardOutput $sink -RedirectStandardError ($sink+'.err') -WindowStyle Hidden -PassThru;[IO.File]::WriteAllText($env:SG_LAUNCHER_CHILD_PID,[string]$child.Id);Wait-Process -Id $child.Id;exit 91}
if($env:SG_LAUNCHER_OPERATOR_INNER_UNPROVEN -eq 'true'){[Console]::Error.WriteLine('ARMED_PROCESS_STOP_UNPROVEN_STOP');exit 92}
if($env:SG_LAUNCHER_ACCEPT_RESULT_LOST -eq 'true'){exit 0}
'{"Result":"OPERATOR_PASS_PENDING_LAUNCHER"}'
