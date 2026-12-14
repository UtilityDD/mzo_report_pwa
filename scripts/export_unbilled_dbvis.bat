@echo off
setlocal
REM 1-Click DbVisualizer export for Unbilled Consumers Summary
REM Exports ISUDATA.CURR_MON_UNBIL_REPORT + CURR_3MON_UNBIL_REPORT summary
REM into a target local folder ready for MZO Upload Center (upload.html).
REM
REM Configure your DbVisualizer connection name once below (exact name shown in DbVisualizer):
if "%DBVIS_CONNECTION%"=="" set "DBVIS_CONNECTION=ISUDATA"
if "%MZO_EXPORT_DIR%"=="" set "MZO_EXPORT_DIR=C:\MZO_Exports"

set "DBVIS_CMD=C:\Program Files\DbVisualizer\dbviscmd.bat"
if not exist "%DBVIS_CMD%" set "DBVIS_CMD=%LOCALAPPDATA%\DbVisualizer\dbviscmd.bat"
if not exist "%DBVIS_CMD%" (
  echo [ERROR] dbviscmd.bat not found. Install DbVisualizer or set DBVIS_CMD.
  exit /b 1
)

if not exist "%MZO_EXPORT_DIR%" mkdir "%MZO_EXPORT_DIR%"
set "SQL_FILE=%~dp0unbilled_summary_dbvis.sql"
set "OUT_FILE=%MZO_EXPORT_DIR%\unbilled_summary.csv"

echo Running Unbilled Consumers summary query on connection "%DBVIS_CONNECTION%"...
echo Target file: "%OUT_FILE%"
call "%DBVIS_CMD%" -connection "%DBVIS_CONNECTION%" -sqlfile "%SQL_FILE%" -outputfile "%OUT_FILE%" -outputformat csv
if errorlevel 1 (
  echo.
  echo [FAILED] Check that DBVIS_CONNECTION matches your DbVisualizer connection name.
  echo Example: set DBVIS_CONNECTION=MyOracleConn ^&^& "%~f0"
  exit /b 1
)

echo.
echo [OK] Exported to "%OUT_FILE%"
echo Next: Open MZO Reports -> Upload Center (cloud icon) -> select "%MZO_EXPORT_DIR%" -> Publish.
endlocal
