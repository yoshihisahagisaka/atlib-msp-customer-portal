@echo off
if "%~1"=="json-empty" echo []& exit /b 0
if "%~1"=="json-one" echo [{"name":"one"}]& exit /b 0
if "%~1"=="json-many" echo [{"name":"one"},{"name":"two"}]& exit /b 0
if "%~1"=="json-object" echo {"name":"object"}& exit /b 0
if "%~1"=="json-null" echo null& exit /b 0
if "%~1"=="json-invalid" echo not-json& exit /b 0
if "%~1"=="json-error" echo fixture-error 1>&2& exit /b 17
echo GCLOUD_STUB^|%*
