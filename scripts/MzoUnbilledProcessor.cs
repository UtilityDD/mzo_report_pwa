using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Xml;

namespace MzoUnbilledProcessor
{
    public class OfficeInfo
    {
        public string CccCode;
        public string BillOff;
        public string OfficeName;
        public bool IsCcc;
        public string Division;
        public string Region;
    }

    public class SummaryBucket
    {
        public string CccCode;
        public string CccName;
        public string Division;
        public string Cycle;
        public string BaseClass;
        public string SmartFlag;
        public string Parent;
        public int Unbilled;
        public int NeedsAttn;
    }

    public class ProcessResult
    {
        public double Seconds;
        public int FileCount;
        public string ReportDate;
        public string MrPeriod;
        public int TotalRows;
        public int Duplicates;
        public int BilledSkipped;
        public int UnbilledOnly;
        public int NeedsAttention;
        public int SmartUnbilled;
        public int MonthlyTotal;
        public int QuarterlyTotal;
        public int SummaryRows;
        public int DrilldownCccs;
        public int DrilldownRows;
        public string OutputDir;
        public List<string> Alerts = new List<string>();
    }

    public class MainForm : Form
    {
        private TextBox txtFolder;
        private Button btnBrowse;
        private Button btnRun;
        private ProgressBar progressBar;
        private Label lblStatus;
        private Label lblFileInfo;
        private Label valTotal, valUnbilled, valAttn, valSmart, valCycles;
        private TextBox txtLog;
        private Button btnOpenOut, btnOpenDiv, btnOpenAttn, btnOpenUpload;
        private string lastOutputDir = "";

        private static readonly Regex SmartPrefixRe = new Regex("^(IJ|IL|IT|PP)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly Regex ExecDateRe = new Regex(@"Report Execution Date:\s*([0-9./-]+)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly Regex MrPeriodRe = new Regex(@"Scheduled MR Date from\s+([0-9./-]+)\s+to\s+([0-9./-]+)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly Regex DashLineRe = new Regex(@"^\|-+\|$", RegexOptions.Compiled);

        private static readonly Dictionary<string, Tuple<string, string>> DivPrefixMap = new Dictionary<string, Tuple<string, string>>
        {
            { "6611", Tuple.Create("Malda", "Malda") },
            { "6612", Tuple.Create("Chanchal", "Malda") },
            { "6613", Tuple.Create("Gazole", "Malda") },
            { "6621", Tuple.Create("Raiganj", "Raiganj") },
            { "6622", Tuple.Create("Islampur", "Raiganj") },
            { "6631", Tuple.Create("Balurghat", "Balurghat") },
            { "6632", Tuple.Create("Buniadpur", "Balurghat") }
        };

        public MainForm()
        {
            Text = "MZO Unbilled Report Processor (SAP .TXT)";
            Size = new Size(860, 640);
            MinimumSize = new Size(760, 560);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(15, 23, 42);
            ForeColor = Color.FromArgb(241, 245, 249);
            Font = new Font("Segoe UI", 9.5f);

            var mainPanel = new Panel { Dock = DockStyle.Fill, Padding = new Padding(16) };
            Controls.Add(mainPanel);

            // Header
            var lblTitle = new Label
            {
                Text = "MZO Unbilled Report Processor",
                Font = new Font("Segoe UI", 15f, FontStyle.Bold),
                ForeColor = Color.White,
                Location = new Point(16, 12),
                AutoSize = true
            };
            var lblSub = new Label
            {
                Text = "Processes SAP .TXT exports (8+ lakh rows) -> Summary CSV, Division-wise CSVs, Needs Attention & Alerts",
                Font = new Font("Segoe UI", 9f),
                ForeColor = Color.FromArgb(148, 163, 184),
                Location = new Point(18, 42),
                AutoSize = true
            };
            mainPanel.Controls.Add(lblTitle);
            mainPanel.Controls.Add(lblSub);

            // Folder selector
            var lblFld = new Label { Text = "SAP Unbilled Folder:", Location = new Point(18, 76), AutoSize = true, ForeColor = Color.FromArgb(203, 213, 225) };
            txtFolder = new TextBox
            {
                Location = new Point(18, 98),
                Size = new Size(690, 28),
                Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right,
                BackColor = Color.FromArgb(30, 41, 59),
                ForeColor = Color.White,
                BorderStyle = BorderStyle.FixedSingle,
                Text = DetectDefaultFolder()
            };
            btnBrowse = MakeButton("Browse...", new Point(718, 96), new Size(106, 30), Color.FromArgb(51, 65, 85));
            btnBrowse.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            btnBrowse.Click += (s, e) => BrowseFolder();

            lblFileInfo = new Label
            {
                Location = new Point(18, 130),
                Size = new Size(800, 20),
                ForeColor = Color.FromArgb(148, 163, 184),
                Font = new Font("Segoe UI", 8.5f)
            };
            mainPanel.Controls.AddRange(new Control[] { lblFld, txtFolder, btnBrowse, lblFileInfo });

            // Run button + progress
            btnRun = MakeButton("Process SAP Unbilled Files", new Point(18, 156), new Size(230, 38), Color.FromArgb(79, 70, 229));
            btnRun.Font = new Font("Segoe UI", 10f, FontStyle.Bold);
            btnRun.Click += async (s, e) => await RunProcessingAsync();

            progressBar = new ProgressBar
            {
                Location = new Point(260, 163),
                Size = new Size(564, 24),
                Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right,
                Style = ProgressBarStyle.Continuous
            };
            lblStatus = new Label
            {
                Location = new Point(18, 200),
                Size = new Size(800, 20),
                ForeColor = Color.FromArgb(148, 163, 184),
                Text = "Ready. Click 'Process SAP Unbilled Files' to start."
            };
            mainPanel.Controls.AddRange(new Control[] { btnRun, progressBar, lblStatus });

            // KPI Cards
            var kpiFlow = new FlowLayoutPanel
            {
                Location = new Point(18, 226),
                Size = new Size(810, 74),
                Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right,
                WrapContents = false
            };
            valTotal = AddKpiCard(kpiFlow, "Records Read", "-", Color.FromArgb(99, 102, 241));
            valUnbilled = AddKpiCard(kpiFlow, "Unbilled (Blank)", "-", Color.FromArgb(245, 158, 11));
            valAttn = AddKpiCard(kpiFlow, "Needs Attention", "-", Color.FromArgb(239, 68, 68));
            valSmart = AddKpiCard(kpiFlow, "Smart (IJ/IL/IT/PP)", "-", Color.FromArgb(16, 185, 129));
            valCycles = AddKpiCard(kpiFlow, "MPR / QPR", "-", Color.FromArgb(56, 189, 248));
            mainPanel.Controls.Add(kpiFlow);

            // Log & Alerts output
            var lblLog = new Label { Text = "Summary & Validation Alerts:", Location = new Point(18, 306), AutoSize = true, ForeColor = Color.FromArgb(203, 213, 225) };
            txtLog = new TextBox
            {
                Location = new Point(18, 328),
                Size = new Size(806, 202),
                Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Both,
                WordWrap = false,
                BackColor = Color.FromArgb(2, 6, 23),
                ForeColor = Color.FromArgb(226, 232, 240),
                Font = new Font("Consolas", 9.5f),
                BorderStyle = BorderStyle.FixedSingle
            };
            mainPanel.Controls.AddRange(new Control[] { lblLog, txtLog });

            // Bottom quick action buttons
            btnOpenOut = MakeButton("Open Output Folder", new Point(18, 542), new Size(165, 36), Color.FromArgb(30, 41, 59));
            btnOpenDiv = MakeButton("Division-Wise CSVs", new Point(193, 542), new Size(165, 36), Color.FromArgb(30, 41, 59));
            btnOpenAttn = MakeButton("Needs Attention CSVs", new Point(368, 542), new Size(175, 36), Color.FromArgb(30, 41, 59));
            btnOpenUpload = MakeButton("Open MZO Upload Page", new Point(553, 542), new Size(271, 36), Color.FromArgb(16, 185, 129));
            foreach (var b in new[] { btnOpenOut, btnOpenDiv, btnOpenAttn, btnOpenUpload })
            {
                b.Anchor = AnchorStyles.Bottom | AnchorStyles.Left;
                mainPanel.Controls.Add(b);
            }
            btnOpenOut.Enabled = btnOpenDiv.Enabled = btnOpenAttn.Enabled = false;
            btnOpenOut.Click += (s, e) => OpenExplorer(lastOutputDir);
            btnOpenDiv.Click += (s, e) => OpenExplorer(Path.Combine(lastOutputDir, "Division_Wise"));
            btnOpenAttn.Click += (s, e) => OpenExplorer(Path.Combine(lastOutputDir, "Needs_Attention"));
            btnOpenUpload.Click += (s, e) =>
            {
                try { Process.Start("https://mzo-reports.vercel.app/upload.html"); } catch { }
            };

            txtFolder.TextChanged += (s, e) => RefreshFolderInfo();
            RefreshFolderInfo();
        }

        private string DetectDefaultFolder()
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            if (File.Exists(Path.Combine(exeDir, "OFFICE CODE DEATILS.xlsx"))) return exeDir;
            string fallback = @"E:\Codes\MZO Data Hub\Unbilled Report";
            if (Directory.Exists(fallback)) return fallback;
            return exeDir;
        }

        private Button MakeButton(string text, Point loc, Size size, Color bg)
        {
            var btn = new Button
            {
                Text = text,
                Location = loc,
                Size = size,
                BackColor = bg,
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Cursor = Cursors.Hand
            };
            btn.FlatAppearance.BorderColor = Color.FromArgb(71, 85, 105);
            return btn;
        }

        private Label AddKpiCard(FlowLayoutPanel host, string title, string initial, Color accent)
        {
            var card = new Panel
            {
                Size = new Size(154, 66),
                Margin = new Padding(0, 0, 8, 0),
                BackColor = Color.FromArgb(30, 41, 59)
            };
            var bar = new Panel { Dock = DockStyle.Left, Width = 4, BackColor = accent };
            var lblT = new Label
            {
                Text = title,
                Location = new Point(10, 7),
                AutoSize = true,
                Font = new Font("Segoe UI", 8f, FontStyle.Bold),
                ForeColor = Color.FromArgb(148, 163, 184)
            };
            var lblV = new Label
            {
                Text = initial,
                Location = new Point(10, 27),
                Size = new Size(138, 30),
                Font = new Font("Segoe UI", 14f, FontStyle.Bold),
                ForeColor = Color.White
            };
            card.Controls.AddRange(new Control[] { bar, lblT, lblV });
            host.Controls.Add(card);
            return lblV;
        }

        private void BrowseFolder()
        {
            using (var dlg = new FolderBrowserDialog())
            {
                dlg.Description = "Select folder containing SAP .TXT files and OFFICE CODE DEATILS.xlsx";
                if (Directory.Exists(txtFolder.Text)) dlg.SelectedPath = txtFolder.Text;
                if (dlg.ShowDialog() == DialogResult.OK)
                {
                    txtFolder.Text = dlg.SelectedPath;
                }
            }
        }

        private void RefreshFolderInfo()
        {
            string dir = txtFolder.Text.Trim();
            if (!Directory.Exists(dir))
            {
                lblFileInfo.Text = "Folder does not exist.";
                lblFileInfo.ForeColor = Color.FromArgb(248, 113, 113);
                return;
            }
            int txtCount = Directory.GetFiles(dir, "*.txt").Length;
            bool hasXlsx = File.Exists(Path.Combine(dir, "OFFICE CODE DEATILS.xlsx"));
            lblFileInfo.Text = string.Format("Found {0} .TXT file(s)  |  OFFICE CODE DEATILS.xlsx: {1}", txtCount, hasXlsx ? "OK" : "MISSING");
            lblFileInfo.ForeColor = (txtCount > 0 && hasXlsx) ? Color.FromArgb(52, 211, 153) : Color.FromArgb(251, 191, 36);
        }

        private void OpenExplorer(string folder)
        {
            if (!string.IsNullOrEmpty(folder) && Directory.Exists(folder))
            {
                try { Process.Start("explorer.exe", folder); } catch { }
            }
        }

        private async Task RunProcessingAsync()
        {
            string dir = txtFolder.Text.Trim();
            if (!Directory.Exists(dir))
            {
                MessageBox.Show("Select a valid folder first.", "Folder Missing", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            btnRun.Enabled = btnBrowse.Enabled = false;
            progressBar.Value = 0;
            lblStatus.Text = "Reading OFFICE CODE DEATILS.xlsx and streaming SAP .TXT files...";
            txtLog.Text = "Processing started...\r\n";

            try
            {
                var progress = new Progress<Tuple<int, string>>(p =>
                {
                    progressBar.Value = Math.Max(0, Math.Min(100, p.Item1));
                    lblStatus.Text = p.Item2;
                });

                var res = await Task.Run(() => ProcessFolder(dir, progress));
                lastOutputDir = res.OutputDir;
                btnOpenOut.Enabled = btnOpenDiv.Enabled = btnOpenAttn.Enabled = true;

                valTotal.Text = res.TotalRows.ToString("N0", CultureInfo.InvariantCulture);
                valUnbilled.Text = res.UnbilledOnly.ToString("N0", CultureInfo.InvariantCulture);
                valAttn.Text = res.NeedsAttention.ToString("N0", CultureInfo.InvariantCulture);
                valSmart.Text = res.SmartUnbilled.ToString("N0", CultureInfo.InvariantCulture);
                valCycles.Text = string.Format("{0:N0} / {1:N0}", res.MonthlyTotal, res.QuarterlyTotal);

                var sb = new StringBuilder();
                sb.AppendLine(string.Format("Completed in {0:0.00}s  |  Files: {1}  |  Report Date: {2}  |  MR: {3}", res.Seconds, res.FileCount, res.ReportDate, res.MrPeriod));
                sb.AppendLine(string.Format("Unique Rows: {0:N0} (Duplicates skipped: {1:N0}, Billed skipped: {2:N0})", res.TotalRows, res.Duplicates, res.BilledSkipped));
                sb.AppendLine(string.Format("Unbilled: {0:N0}  |  Needs Attention: {1:N0}  |  Smart Meter: {2:N0}", res.UnbilledOnly, res.NeedsAttention, res.SmartUnbilled));
                sb.AppendLine(string.Format("Summary Upload CSV: {0} ({1} rows)", Path.Combine(res.OutputDir, "Unbilled_Summary_Upload.csv"), res.SummaryRows));
                sb.AppendLine(string.Format("Drill-down (<1000/CCC): {0} CCCs ({1:N0} rows)", res.DrilldownCccs, res.DrilldownRows));
                sb.AppendLine();
                sb.AppendLine("=== VALIDATION ALERTS ===");
                if (res.Alerts.Count == 0)
                    sb.AppendLine("No alerts — all divisions, CCCs, and billing cycles present.");
                else
                    foreach (var a in res.Alerts) sb.AppendLine(a);

                txtLog.Text = sb.ToString();
                progressBar.Value = 100;
                lblStatus.Text = res.Alerts.Count > 0
                    ? string.Format("Done with {0} alert(s). Ready to upload Output\\Unbilled_Summary_Upload.csv.", res.Alerts.Count)
                    : "Done with 0 alerts! Ready to upload Output\\Unbilled_Summary_Upload.csv.";

                if (res.Alerts.Count > 0)
                {
                    MessageBox.Show(string.Join("\n\n", res.Alerts.Take(6)), "Validation Alerts Found", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
            catch (Exception ex)
            {
                txtLog.Text = "ERROR: " + ex.Message + "\r\n" + ex.StackTrace;
                lblStatus.Text = "Failed: " + ex.Message;
                MessageBox.Show(ex.Message, "Processing Failed", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                btnRun.Enabled = btnBrowse.Enabled = true;
                RefreshFolderInfo();
            }
        }

        private static string CsvEsc(string v)
        {
            if (string.IsNullOrEmpty(v)) return "";
            if (v.IndexOfAny(new[] { ',', '"', '\r', '\n' }) >= 0)
                return "\"" + v.Replace("\"", "\"\"") + "\"";
            return v;
        }

        private static string NormClass(string raw)
        {
            string u = (raw ?? "").Trim().ToUpperInvariant();
            if (u.Length == 0) return "Misc";
            if (u == "D" || u.StartsWith("DOM")) return "Dom";
            if (u == "C" || u.StartsWith("COM")) return "Com";
            if (u == "I" || u.StartsWith("IND")) return "Ind";
            if (u == "A" || u.StartsWith("AGRI")) return "Agri";
            return "Misc";
        }

        private static string SafeFile(string name)
        {
            string s = Regex.Replace(name ?? "Unknown", "[^a-zA-Z0-9_-]+", "_").Trim('_');
            return string.IsNullOrEmpty(s) ? "Unknown" : s;
        }

        private static Tuple<Dictionary<string, OfficeInfo>, Dictionary<string, OfficeInfo>, Dictionary<string, string>> LoadOfficeMap(string xlsxPath)
        {
            if (!File.Exists(xlsxPath)) throw new FileNotFoundException("OFFICE CODE DEATILS.xlsx not found in folder.", xlsxPath);
            string tmp = Path.Combine(Path.GetTempPath(), "mzo_office_" + Guid.NewGuid().ToString("N") + ".xlsx");
            try
            {
                using (var fsIn = new FileStream(xlsxPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                using (var fsOut = File.Create(tmp))
                    fsIn.CopyTo(fsOut);

                var byTwo = new Dictionary<string, OfficeInfo>(StringComparer.OrdinalIgnoreCase);
                var expectedCccs = new Dictionary<string, OfficeInfo>(StringComparer.OrdinalIgnoreCase);
                var parentByCode = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

                using (var zip = ZipFile.OpenRead(tmp))
                {
                    var sharedStrings = new List<string>();
                    var ssEntry = zip.GetEntry("xl/sharedStrings.xml");
                    if (ssEntry != null)
                    {
                        var xss = new XmlDocument();
                        using (var s = ssEntry.Open()) xss.Load(s);
                        var siNodes = xss.GetElementsByTagName("si");
                        foreach (XmlNode si in siNodes) sharedStrings.Add(si.InnerText);
                    }

                    var shEntry = zip.GetEntry("xl/worksheets/sheet1.xml");
                    if (shEntry == null) throw new Exception("Sheet1 not found in OFFICE CODE DEATILS.xlsx");
                    var xsh = new XmlDocument();
                    using (var s = shEntry.Open()) xsh.Load(s);

                    var rows = xsh.GetElementsByTagName("row");
                    bool first = true;
                    foreach (XmlNode row in rows)
                    {
                        if (first) { first = false; continue; }
                        string colA = "", colB = "", colC = "";
                        foreach (XmlNode c in row.ChildNodes)
                        {
                            if (c.Name != "c") continue;
                            string rRef = c.Attributes["r"] != null ? c.Attributes["r"].Value : "";
                            string col = Regex.Replace(rRef, "[0-9]", "");
                            string tAttr = c.Attributes["t"] != null ? c.Attributes["t"].Value : "";
                            string val = "";
                            foreach (XmlNode ch in c.ChildNodes)
                            {
                                if (ch.Name == "v") val = ch.InnerText;
                            }
                            if (tAttr == "s")
                            {
                                int idx;
                                if (int.TryParse(val, out idx) && idx >= 0 && idx < sharedStrings.Count)
                                    val = sharedStrings[idx];
                            }
                            if (col == "A") colA = (val ?? "").Trim();
                            else if (col == "B") colB = (val ?? "").Trim().ToUpperInvariant();
                            else if (col == "C") colC = (val ?? "").Trim();
                        }
                        if (string.IsNullOrEmpty(colA) || string.IsNullOrEmpty(colB)) continue;
                        string cleanName = Regex.Replace(colC, @"\s*CUSTOMER CARE CENT(ER|RE)\s*$", "", RegexOptions.IgnoreCase).Trim();
                        bool isCcc = Regex.IsMatch(colA, @"^66\d{5}$") && !colA.EndsWith("000");
                        Tuple<string, string> dr;
                        string div = "Unknown", reg = "Unknown";
                        if (colA.Length >= 4 && DivPrefixMap.TryGetValue(colA.Substring(0, 4), out dr))
                        {
                            div = dr.Item1;
                            reg = dr.Item2;
                        }
                        var info = new OfficeInfo
                        {
                            CccCode = colA,
                            BillOff = colB,
                            OfficeName = string.IsNullOrEmpty(cleanName) ? colA : cleanName,
                            IsCcc = isCcc,
                            Division = div,
                            Region = reg
                        };
                        byTwo[colB] = info;
                        if (isCcc) expectedCccs[colA] = info;
                    }

                    // Sheet3: Parent mapping (Col A = NAT OF CONN, Col B = PARENT code)
                    var sh3Entry = zip.GetEntry("xl/worksheets/sheet3.xml");
                    if (sh3Entry != null)
                    {
                        var xsh3 = new XmlDocument();
                        using (var s = sh3Entry.Open()) xsh3.Load(s);
                        var rows3 = xsh3.GetElementsByTagName("row");
                        bool first3 = true;
                        foreach (XmlNode row in rows3)
                        {
                            if (first3) { first3 = false; continue; }
                            string pName = "", pCode = "";
                            foreach (XmlNode c in row.ChildNodes)
                            {
                                if (c.Name != "c") continue;
                                string rRef = c.Attributes["r"] != null ? c.Attributes["r"].Value : "";
                                string col = Regex.Replace(rRef, "[0-9]", "");
                                string tAttr = c.Attributes["t"] != null ? c.Attributes["t"].Value : "";
                                string val = "";
                                foreach (XmlNode ch in c.ChildNodes) { if (ch.Name == "v") val = ch.InnerText; }
                                if (tAttr == "s")
                                {
                                    int idx;
                                    if (int.TryParse(val, out idx) && idx >= 0 && idx < sharedStrings.Count)
                                        val = sharedStrings[idx];
                                }
                                if (col == "A") pName = (val ?? "").Trim();
                                else if (col == "B") pCode = (val ?? "").Trim();
                            }
                            if (!string.IsNullOrEmpty(pCode) && !string.IsNullOrEmpty(pName))
                                parentByCode[pCode] = pName;
                        }
                    }
                }
                return Tuple.Create(byTwo, expectedCccs, parentByCode);
            }
            finally
            {
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
            }
        }

        private static ProcessResult ProcessFolder(string inputDir, IProgress<Tuple<int, string>> progress)
        {
            var sw = Stopwatch.StartNew();
            var maps = LoadOfficeMap(Path.Combine(inputDir, "OFFICE CODE DEATILS.xlsx"));
            var byTwo = maps.Item1;
            var expectedCccs = maps.Item2;
            var parentByCode = maps.Item3;

            var txtFiles = Directory.GetFiles(inputDir, "*.txt").OrderBy(f => f).ToArray();
            if (txtFiles.Length == 0) throw new Exception("No .TXT files found in " + inputDir);

            string outDir = Path.Combine(inputDir, "Output");
            string divDir = Path.Combine(outDir, "Division_Wise");
            string attnDir = Path.Combine(outDir, "Needs_Attention");
            string stateDir = Path.Combine(outDir, ".state");
            Directory.CreateDirectory(outDir);
            Directory.CreateDirectory(divDir);
            Directory.CreateDirectory(attnDir);
            Directory.CreateDirectory(stateDir);

            const string detailHeader = "CCC_CODE,CCC_NAME,DIVISION,PORTION,BILL_CYCLE,TARIFF_TYPE,BASE_CLASS,CON_ID,INST_NO,NAME,METER_NO,METER_TYPE,STATUS,BILLING_DOC_NO,INVOICE_NO,PLANNED_MR_DATE,MR_DATE,MR_STATUS,MR_NOTE,PARENT";
            var divWriters = new Dictionary<string, StreamWriter>(StringComparer.OrdinalIgnoreCase);
            var attnWriters = new Dictionary<string, StreamWriter>(StringComparer.OrdinalIgnoreCase);

            var seenConsumers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var presentCccs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var presentDivs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var presentCycles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var cyclesByCcc = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
            var unmappedPrefixes = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var summaryBuckets = new Dictionary<string, SummaryBucket>(StringComparer.OrdinalIgnoreCase);
            var cccTotals = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var drillByCcc = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
            var overLimitCccs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            var res = new ProcessResult { FileCount = txtFiles.Length, OutputDir = outDir, ReportDate = "", MrPeriod = "" };
            DateTime latestExecDate = DateTime.MinValue;
            var allExecDates = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var allMrPeriods = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            Action<Dictionary<string, StreamWriter>, string, string, string> writeRow = (pool, folder, fileName, rowLine) =>
            {
                StreamWriter w;
                if (!pool.TryGetValue(fileName, out w))
                {
                    w = new StreamWriter(Path.Combine(folder, fileName), false, Encoding.UTF8, 65536);
                    w.WriteLine(detailHeader);
                    pool[fileName] = w;
                }
                w.WriteLine(rowLine);
            };

            try
            {
                for (int fi = 0; fi < txtFiles.Length; fi++)
                {
                    string fp = txtFiles[fi];
                    progress.Report(Tuple.Create((int)(fi * 85.0 / txtFiles.Length), string.Format("Streaming {0} ({1}/{2})...", Path.GetFileName(fp), fi + 1, txtFiles.Length)));

                    int iPortion = -1, iTariff = -1, iConId = -1, iInst = -1, iName = -1, iMeter = -1, iMrStat = -1, iBillDoc = -1, iInv = -1, iPlanMr = -1, iMrDate = -1, iMrNote = -1, iCentralPay = -1;
                    bool headerFound = false;

                    using (var sr = new StreamReader(fp, Encoding.UTF8, true, 65536))
                    {
                        string rawLine;
                        while ((rawLine = sr.ReadLine()) != null)
                        {
                            string line = rawLine.Trim();
                            if (line.Length == 0) continue;

                            if (!headerFound)
                            {
                                var m1 = ExecDateRe.Match(line);
                                if (m1.Success)
                                {
                                    string rawDt = m1.Groups[1].Value.Replace('.', '-').Replace('/', '-');
                                    allExecDates.Add(rawDt);
                                    DateTime parsedDt;
                                    if (DateTime.TryParseExact(rawDt, new[] { "dd-MM-yyyy", "d-M-yyyy", "yyyy-MM-dd" }, CultureInfo.InvariantCulture, DateTimeStyles.None, out parsedDt))
                                    {
                                        if (parsedDt > latestExecDate)
                                        {
                                            latestExecDate = parsedDt;
                                            res.ReportDate = parsedDt.ToString("dd-MM-yyyy");
                                        }
                                    }
                                    else if (string.IsNullOrEmpty(res.ReportDate))
                                    {
                                        res.ReportDate = rawDt;
                                    }
                                }
                                var m2 = MrPeriodRe.Match(line);
                                if (m2.Success)
                                {
                                    string per = m2.Groups[1].Value + " to " + m2.Groups[2].Value;
                                    allMrPeriods.Add(per);
                                }
                                if (line.StartsWith("|") && line.IndexOf("Portion", StringComparison.OrdinalIgnoreCase) >= 0 && line.IndexOf("Tariff", StringComparison.OrdinalIgnoreCase) >= 0)
                                {
                                    var cols = line.Split('|');
                                    for (int c = 1; c < cols.Length - 1; c++)
                                    {
                                        string h = cols[c].Trim().ToUpperInvariant();
                                        int idx = c - 1;
                                        if (h == "PORTION") iPortion = idx;
                                        else if (h.Contains("TARIFF")) iTariff = idx;
                                        else if (h.Contains("CONTRACT ACCOUNT")) iConId = idx;
                                        else if (h.Contains("INSTALLATION")) iInst = idx;
                                        else if (h == "NAME") iName = idx;
                                        else if (h.Contains("METER NUMBER")) iMeter = idx;
                                        else if (h.Contains("METER READING STATUS")) iMrStat = idx;
                                        else if (h.Contains("BILLING DOC")) iBillDoc = idx;
                                        else if (h.Contains("INVOICE NO")) iInv = idx;
                                        else if (h.Contains("PLANNED MR")) iPlanMr = idx;
                                        else if (h == "METER READING DATE") iMrDate = idx;
                                        else if (h.Contains("MR NOTE")) iMrNote = idx;
                                        else if (h.Contains("CENTRAL PAYMENT")) iCentralPay = idx;
                                    }
                                    headerFound = true;
                                }
                                continue;
                            }

                            if (!line.StartsWith("|") || DashLineRe.IsMatch(line)) continue;
                            var parts = line.Split('|');
                            if (parts.Length < 12) continue;

                            Func<int, string> get = idx => (idx >= 0 && idx + 1 < parts.Length - 1) ? parts[idx + 1].Trim() : "";
                            string portion = get(iPortion).ToUpperInvariant();
                            if (portion.Length < 2 || portion == "PORTION" || portion.StartsWith("*")) continue;

                            string conId = get(iConId);
                            string instNo = get(iInst);
                            string dedup = !string.IsNullOrEmpty(conId) ? conId : instNo;
                            if (!string.IsNullOrEmpty(dedup))
                            {
                                if (!seenConsumers.Add(dedup))
                                {
                                    res.Duplicates++;
                                    continue;
                                }
                            }

                            res.TotalRows++;
                            string off2 = portion.Substring(0, 2);
                            string suf3 = portion.Length >= 3 ? portion.Substring(portion.Length - 3) : "";
                            string cycle = suf3 == "QPR" ? "Quarterly" : (suf3 == "MPR" ? "Monthly" : "Other");
                            string tariffRaw = get(iTariff);
                            string baseClass = NormClass(tariffRaw);
                            string meterNo = get(iMeter);
                            bool isSmart = SmartPrefixRe.IsMatch(meterNo);
                            string billDoc = get(iBillDoc);
                            string invNo = get(iInv);

                            OfficeInfo mapped;
                            if (!byTwo.TryGetValue(off2, out mapped))
                            {
                                int cnt;
                                unmappedPrefixes.TryGetValue(off2, out cnt);
                                unmappedPrefixes[off2] = cnt + 1;
                            }
                            string cccCode = mapped != null ? mapped.CccCode : ("UNMAPPED_" + off2);
                            string cccName = mapped != null ? mapped.OfficeName : off2;
                            string division = mapped != null ? mapped.Division : "Unknown";

                            presentCccs.Add(cccCode);
                            if (division != "Unknown") presentDivs.Add(division);
                            presentCycles.Add(cycle);
                            HashSet<string> cycSet;
                            if (!cyclesByCcc.TryGetValue(cccCode, out cycSet)) { cycSet = new HashSet<string>(); cyclesByCcc[cccCode] = cycSet; }
                            cycSet.Add(cycle);

                            if (!string.IsNullOrEmpty(invNo))
                            {
                                res.BilledSkipped++;
                                continue;
                            }

                            bool isNeedsAttn = !string.IsNullOrEmpty(billDoc);
                            string status = isNeedsAttn ? "Needs Attention" : "Unbilled";
                            if (isNeedsAttn) res.NeedsAttention++; else res.UnbilledOnly++;
                            if (isSmart) res.SmartUnbilled++;
                            if (cycle == "Quarterly") res.QuarterlyTotal++; else res.MonthlyTotal++;

                            string smartStr = isSmart ? "Smart" : "Non-Smart";
                            string centralPay = get(iCentralPay);
                            string parentGroup = "";
                            if (!string.IsNullOrEmpty(centralPay))
                            {
                                string mappedParent;
                                parentGroup = parentByCode.TryGetValue(centralPay, out mappedParent) ? mappedParent : ("Other (" + centralPay + ")");
                            }
                            string bKey = cccCode + "|" + cycle + "|" + baseClass + "|" + smartStr + "|" + parentGroup;
                            SummaryBucket b;
                            if (!summaryBuckets.TryGetValue(bKey, out b))
                            {
                                b = new SummaryBucket { CccCode = cccCode, CccName = cccName, Division = division, Cycle = cycle, BaseClass = baseClass, SmartFlag = smartStr, Parent = parentGroup };
                                summaryBuckets[bKey] = b;
                            }
                            if (isNeedsAttn) b.NeedsAttn++; else b.Unbilled++;

                            int cTot;
                            cccTotals.TryGetValue(cccCode, out cTot);
                            cccTotals[cccCode] = cTot + 1;

                            string detailRow = string.Join(",", new[]
                            {
                                cccCode, cccName, division, portion, cycle, tariffRaw, baseClass,
                                conId, instNo, get(iName), meterNo, smartStr,
                                status, billDoc, invNo, get(iPlanMr), get(iMrDate), get(iMrStat), get(iMrNote), parentGroup
                            }.Select(CsvEsc));

                            writeRow(divWriters, divDir, SafeFile(division) + "_Unbilled.csv", detailRow);
                            if (isNeedsAttn)
                            {
                                writeRow(attnWriters, attnDir, SafeFile(division) + "_Needs_Attention.csv", detailRow);
                                writeRow(attnWriters, attnDir, "ALL_Needs_Attention.csv", detailRow);
                            }

                            if (!overLimitCccs.Contains(cccCode))
                            {
                                List<string> list;
                                if (!drillByCcc.TryGetValue(cccCode, out list)) { list = new List<string>(); drillByCcc[cccCode] = list; }
                                if (list.Count < 1000) list.Add(detailRow);
                                else { drillByCcc.Remove(cccCode); overLimitCccs.Add(cccCode); }
                            }
                        }
                    }
                }
            }
            finally
            {
                foreach (var w in divWriters.Values) w.Dispose();
                foreach (var w in attnWriters.Values) w.Dispose();
            }

            progress.Report(Tuple.Create(90, "Writing summary CSVs and checking validation alerts..."));
            if (string.IsNullOrEmpty(res.ReportDate)) res.ReportDate = DateTime.Now.ToString("dd-MM-yyyy");
            res.MrPeriod = allMrPeriods.Count > 0 ? string.Join(" | ", allMrPeriods.OrderBy(x => x)) : "";
            if (allExecDates.Count > 1)
                res.Alerts.Add("[WARN] Mixed Report Execution Dates across .TXT files: " + string.Join(", ", allExecDates.OrderBy(x => x)) + " (using latest: " + res.ReportDate + ")");

            // 1. Unbilled_Summary_Upload.csv
            var sortedBuckets = summaryBuckets.Values
                .OrderBy(x => x.CccCode).ThenBy(x => x.Cycle).ThenBy(x => x.BaseClass).ThenBy(x => x.SmartFlag).ThenBy(x => x.Parent)
                .ToList();
            using (var w = new StreamWriter(Path.Combine(outDir, "Unbilled_Summary_Upload.csv"), false, Encoding.UTF8))
            {
                w.WriteLine("CCC_CODE,BILL_CYCLE,BASE_CLASS,SMART_FLAG,UNBILLED_COUNT,NEEDS_ATTENTION_COUNT,REPORT_DATE,MR_PERIOD,PARENT");
                foreach (var b in sortedBuckets)
                {
                    w.WriteLine(string.Join(",", new[]
                    {
                        b.CccCode, b.Cycle, b.BaseClass, b.SmartFlag,
                        b.Unbilled.ToString(), b.NeedsAttn.ToString(), res.ReportDate, res.MrPeriod, b.Parent ?? ""
                    }.Select(CsvEsc)));
                }
            }
            res.SummaryRows = sortedBuckets.Count;

            // 2. Unbilled_Summary_CCC.csv
            var cccGroups = sortedBuckets.GroupBy(b => b.CccCode).Select(g => new
            {
                CccCode = g.Key,
                CccName = g.First().CccName,
                Division = g.First().Division,
                Monthly = g.Where(x => x.Cycle != "Quarterly").Sum(x => x.Unbilled + x.NeedsAttn),
                Quarterly = g.Where(x => x.Cycle == "Quarterly").Sum(x => x.Unbilled + x.NeedsAttn),
                Smart = g.Where(x => x.SmartFlag == "Smart").Sum(x => x.Unbilled + x.NeedsAttn),
                NonSmart = g.Where(x => x.SmartFlag != "Smart").Sum(x => x.Unbilled + x.NeedsAttn),
                Unbilled = g.Sum(x => x.Unbilled),
                NeedsAttn = g.Sum(x => x.NeedsAttn),
                Total = g.Sum(x => x.Unbilled + x.NeedsAttn)
            }).OrderByDescending(x => x.Total).ToList();

            using (var w = new StreamWriter(Path.Combine(outDir, "Unbilled_Summary_CCC.csv"), false, Encoding.UTF8))
            {
                w.WriteLine("CCC_CODE,CCC_NAME,DIVISION,MONTHLY,QUARTERLY,SMART_METER,NON_SMART,UNBILLED_ONLY,NEEDS_ATTENTION,TOTAL_UNBILLED,DRILLDOWN_ELIGIBLE");
                foreach (var p in cccGroups)
                {
                    w.WriteLine(string.Join(",", new[]
                    {
                        p.CccCode, p.CccName, p.Division, p.Monthly.ToString(), p.Quarterly.ToString(),
                        p.Smart.ToString(), p.NonSmart.ToString(), p.Unbilled.ToString(), p.NeedsAttn.ToString(),
                        p.Total.ToString(), p.Total < 1000 ? "YES" : "NO (>=1000)"
                    }.Select(CsvEsc)));
                }
            }

            // 3. Unbilled_Detail_Under1000.csv
            using (var w = new StreamWriter(Path.Combine(outDir, "Unbilled_Detail_Under1000.csv"), false, Encoding.UTF8))
            {
                w.WriteLine(detailHeader);
                foreach (var kv in drillByCcc)
                {
                    if (kv.Value.Count < 1000)
                    {
                        res.DrilldownCccs++;
                        foreach (var r in kv.Value) { w.WriteLine(r); res.DrilldownRows++; }
                    }
                }
            }

            // 4. Validation Alerts
            var allDivs = DivPrefixMap.Values.Select(x => x.Item1).Distinct().ToList();
            var missDivs = allDivs.Where(d => !presentDivs.Contains(d)).ToList();
            if (missDivs.Count > 0)
                res.Alerts.Add(string.Format("[ALERT] Missing Divisions ({0}/{1}): {2}", missDivs.Count, allDivs.Count, string.Join(", ", missDivs)));

            var missCccs = expectedCccs.Where(kv => !presentCccs.Contains(kv.Key))
                .Select(kv => string.Format("{0} ({1}/{2})", kv.Value.OfficeName, kv.Key, kv.Value.BillOff)).ToList();
            if (missCccs.Count > 0)
                res.Alerts.Add(string.Format("[ALERT] Missing CCCs ({0}/{1}): {2}{3}", missCccs.Count, expectedCccs.Count, string.Join(", ", missCccs.Take(12)), missCccs.Count > 12 ? " ... +" + (missCccs.Count - 12) + " more" : ""));

            if (!presentCycles.Contains("Quarterly")) res.Alerts.Add("[ALERT] Missing Quarterly (QPR) data across all files!");
            if (!presentCycles.Contains("Monthly")) res.Alerts.Add("[ALERT] Missing Monthly (MPR) data across all files!");

            var cccsMissCyc = new List<string>();
            foreach (var kv in cyclesByCcc)
            {
                var m = new List<string>();
                if (!kv.Value.Contains("Monthly")) m.Add("MPR");
                if (!kv.Value.Contains("Quarterly")) m.Add("QPR");
                if (m.Count > 0)
                {
                    OfficeInfo inf;
                    string nm = expectedCccs.TryGetValue(kv.Key, out inf) ? inf.OfficeName : kv.Key;
                    cccsMissCyc.Add(nm + " missing " + string.Join("/", m));
                }
            }
            if (cccsMissCyc.Count > 0)
                res.Alerts.Add(string.Format("[WARN] CCCs missing a billing cycle ({0}): {1}{2}", cccsMissCyc.Count, string.Join("; ", cccsMissCyc.Take(10)), cccsMissCyc.Count > 10 ? " ... +" + (cccsMissCyc.Count - 10) + " more" : ""));

            if (unmappedPrefixes.Count > 0)
                res.Alerts.Add("[ALERT] Unmapped 2-char Portion codes: " + string.Join(", ", unmappedPrefixes.Select(kv => kv.Key + " (" + kv.Value + ")")));

            // Day-over-day abnormal change check
            string stateFile = Path.Combine(stateDir, "history_prev_run.txt");
            int grandUnbilled = res.UnbilledOnly + res.NeedsAttention;
            if (File.Exists(stateFile))
            {
                var prevMap = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
                string prevDate = "";
                int prevGrand = 0;
                foreach (var sl in File.ReadAllLines(stateFile))
                {
                    var sp = sl.Split('=');
                    if (sp.Length != 2) continue;
                    if (sp[0] == "DATE") prevDate = sp[1];
                    else if (sp[0] == "TOTAL") int.TryParse(sp[1], out prevGrand);
                    else { int v; if (int.TryParse(sp[1], out v)) prevMap[sp[0]] = v; }
                }
                if (prevGrand > 0)
                {
                    int diff = grandUnbilled - prevGrand;
                    double pct = Math.Abs(diff) / (double)prevGrand;
                    if (pct >= 0.30 && Math.Abs(diff) >= 50)
                        res.Alerts.Add(string.Format("[ALERT] Abnormal Zone change vs {0}: {1:N0} -> {2:N0} ({3}{4:0.0}%)", prevDate, prevGrand, grandUnbilled, diff > 0 ? "+" : "", pct * 100));
                }
                var abn = new List<string>();
                foreach (var kv in cccTotals)
                {
                    int old;
                    if (prevMap.TryGetValue(kv.Key, out old) && old > 0)
                    {
                        int d = kv.Value - old;
                        double p = Math.Abs(d) / (double)old;
                        if (p >= 0.30 && Math.Abs(d) >= 50)
                        {
                            OfficeInfo inf;
                            string nm = expectedCccs.TryGetValue(kv.Key, out inf) ? inf.OfficeName : kv.Key;
                            abn.Add(string.Format("{0}: {1}->{2} ({3}{4:0}%)", nm, old, kv.Value, d > 0 ? "+" : "", p * 100));
                        }
                    }
                }
                if (abn.Count > 0)
                    res.Alerts.Add(string.Format("[ALERT] Abnormal CCC changes vs {0} ({1}): {2}", prevDate, abn.Count, string.Join("; ", abn.Take(8))));
            }

            var stLines = new List<string> { "DATE=" + res.ReportDate, "TOTAL=" + grandUnbilled };
            foreach (var kv in cccTotals) stLines.Add(kv.Key + "=" + kv.Value);
            File.WriteAllLines(stateFile, stLines);

            File.WriteAllLines(Path.Combine(outDir, "Validation_Alerts.txt"), res.Alerts.Count > 0 ? res.Alerts : new List<string> { "No alerts." });

            sw.Stop();
            res.Seconds = sw.Elapsed.TotalSeconds;
            return res;
        }

        [STAThread]
        public static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
