@echo off
setlocal
REM 1-Click SAP Unbilled Report Processor (handles 8+ lakh rows)
REM Reads all *.TXT files + OFFICE CODE DEATILS.xlsx from the target folder
REM and generates:
REM   - Output\Unbilled_Summary_Upload.csv   (drop into MZO Reports Upload Data page)
REM   - Output\Unbilled_Summary_CCC.csv      (CCC-wise summary)
REM   - Output\Division_Wise\*.csv           (Division-wise consumer unbilled CSVs)
REM   - Output\Needs_Attention\*.csv         (Billing Doc generated, Invoice blank)
REM   - Output\Unbilled_Detail_Under1000.csv (Consumer drill-down for CCCs < 1000)
REM   - Output\Validation_Alerts.txt         (Missing CCC/Div/Cycle & abnormal day-over-day alerts)

if "%UNBILLED_DIR%"=="" set "UNBILLED_DIR=E:\Codes\MZO Data Hub\Unbilled Report"

node "%~dp0process_sap_unbilled.js" "%UNBILLED_DIR%"
if errorlevel 1 (
  echo.
  echo [ERROR] Processing failed. See message above.
  pause
  exit /b 1
)

echo.
echo [DONE] Upload "%UNBILLED_DIR%\Output\Unbilled_Summary_Upload.csv" in MZO Reports -> Upload Data.
pause
endlocal
