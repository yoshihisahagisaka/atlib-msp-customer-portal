param([string]$Action='Accept',[string]$Mode,[string]$Step1Path,[string]$PsqlPath,[string]$NodePath,[string]$CaPath,[string]$AssetManifestPath,[string]$AssetManifestSha256)
if($Action -eq 'FailClosedOnly'){[IO.File]::WriteAllText($env:SG_LAUNCHER_STATE,'false|0');'{"Result":"FAIL_CLOSED","Verified":"false|0"}';exit 0}
[IO.File]::WriteAllText($env:SG_LAUNCHER_STATE,'true|0');'{"Result":"OPERATOR_PASS_PENDING_LAUNCHER"}'
