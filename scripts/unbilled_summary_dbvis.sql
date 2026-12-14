-- Unbilled Consumers Summary (Malda Zone: CCC_CODE LIKE '66%')
-- Sources:
--   1. ISUDATA.CURR_MON_UNBIL_REPORT   (Monthly unbilled consumers)
--   2. ISUDATA.CURR_3MON_UNBIL_REPORT  (Quarterly / 3-Month unbilled consumers)
--
-- Run in DbVisualizer -> Export Result Set as CSV (e.g. C:\MZO_Exports\unbilled_summary.csv)
-- Then either:
--   a) Paste directly into your published Unbilled Google Sheet, OR
--   b) Run: npm run sync:unbilled -- C:\MZO_Exports\unbilled_summary.csv
--
-- Note: If your table uses CLASS / TARIFF_CLASS / CATEGORY instead of BASE_CLASS,
-- replace BASE_CLASS below (or export raw SELECT * CSVs and pass --monthly / --quarterly
-- to npm run sync:unbilled, which auto-detects the class column and summarizes locally).

SELECT
  TRIM(CCC_CODE) AS CCC_CODE,
  'Monthly' AS BILL_CYCLE,
  CASE UPPER(TRIM(NVL(BASE_CLASS, 'Misc')))
    WHEN 'D' THEN 'Dom'
    WHEN 'C' THEN 'Com'
    WHEN 'I' THEN 'Ind'
    WHEN 'A' THEN 'Agri'
    ELSE NVL(TRIM(BASE_CLASS), 'Misc')
  END AS BASE_CLASS,
  COUNT(*) AS UNBILLED_COUNT,
  TO_CHAR(SYSDATE, 'DD-MM-YYYY') AS REPORT_DATE
FROM ISUDATA.CURR_MON_UNBIL_REPORT
WHERE CCC_CODE LIKE '66%'
GROUP BY
  TRIM(CCC_CODE),
  CASE UPPER(TRIM(NVL(BASE_CLASS, 'Misc')))
    WHEN 'D' THEN 'Dom'
    WHEN 'C' THEN 'Com'
    WHEN 'I' THEN 'Ind'
    WHEN 'A' THEN 'Agri'
    ELSE NVL(TRIM(BASE_CLASS), 'Misc')
  END

UNION ALL

SELECT
  TRIM(CCC_CODE) AS CCC_CODE,
  'Quarterly' AS BILL_CYCLE,
  CASE UPPER(TRIM(NVL(BASE_CLASS, 'Misc')))
    WHEN 'D' THEN 'Dom'
    WHEN 'C' THEN 'Com'
    WHEN 'I' THEN 'Ind'
    WHEN 'A' THEN 'Agri'
    ELSE NVL(TRIM(BASE_CLASS), 'Misc')
  END AS BASE_CLASS,
  COUNT(*) AS UNBILLED_COUNT,
  TO_CHAR(SYSDATE, 'DD-MM-YYYY') AS REPORT_DATE
FROM ISUDATA.CURR_3MON_UNBIL_REPORT
WHERE CCC_CODE LIKE '66%'
GROUP BY
  TRIM(CCC_CODE),
  CASE UPPER(TRIM(NVL(BASE_CLASS, 'Misc')))
    WHEN 'D' THEN 'Dom'
    WHEN 'C' THEN 'Com'
    WHEN 'I' THEN 'Ind'
    WHEN 'A' THEN 'Agri'
    ELSE NVL(TRIM(BASE_CLASS), 'Misc')
  END

ORDER BY CCC_CODE, BILL_CYCLE, BASE_CLASS;
