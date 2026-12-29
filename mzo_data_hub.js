// mzo_data_hub.js
// Handles centralized data fetching and caching using IndexedDB

const DB_NAME = 'MZODashboardData';
const DB_VERSION = 1;
const STORE_NAME = 'datasets';

// Major datasets to cache
const DATASETS = [
    { key: 'CACHE_SAFETY_v2', label: 'Safety Inspection', url: 'https://docs.google.com/spreadsheets/d/1A2fjKboWKnw10iaOs1wcXDrdg9jhhDGfzF9OagPjA5s/gviz/tq?tqx=out:csv', type: 'csv', lazySync: true },
    { key: 'CACHE_DOCKET', label: 'Docket Calls', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTT56PULgjKw_-wu8lmMWNE6SC1KBDyAKxeHaMloZJWUQ9HQsJoqosYF33DrQK3NX9Bvfn0mjfx-dkP/pub?gid=1059428699&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_DOCKET_KPI', label: 'Docket KPI Summary', url: '/api/docket-kpi/meta', type: 'csv', lazySync: true },
    // originHeavy: skip homepage sync unless meta.csvUrl points at Google or Supabase Storage
    { key: 'CACHE_NSC_v5', label: 'NSC Data', url: '/api/nsc/dataset', type: 'csv', originHeavy: true, versionUrl: '/api/nsc/meta', csvUrlField: 'csvUrl' },
    { key: 'CACHE_LOAD_EXT', label: 'Load Extension', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQP_B-Zl5XhnYkmJiDXKB7B8ksrRRezuLrRqTzEPz4lEw_yDcpGOTnmm0oI8dW9apwuHg9yGqaAqjDS/pub?gid=0&single=true&output=csv', type: 'csv', originHeavy: true, versionUrl: '/api/load-extension/meta', csvUrlField: 'csvUrl', versionField: 'version', lazySync: true },
    { key: 'CACHE_COLLECTION', label: 'Collection Report', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQ2S20QZ57pQpdawzKFHAIqD_OpCNmbmMbYlttluLVA0JZpVK405pS0-2ZIqm-X9jAA8ZB1XwF2serr/pub?gid=1977250749&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_LOSS', label: 'Loss Report', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSYyqn0urGdbqXarhELRbSCeRvgUCSHID_1Z4E_kptBTR5u69R0HHX0Jk23n6KseriNct2q9XwXu04E/pub?output=csv', type: 'csv' },
    { key: 'CACHE_LOSS_TARGET', label: 'Loss Targets', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSYyqn0urGdbqXarhELRbSCeRvgUCSHID_1Z4E_kptBTR5u69R0HHX0Jk23n6KseriNct2q9XwXu04E/pub?gid=2042465667&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_FEEDER_OUTAGE', label: 'Feeder Outage', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTsRzMOPBm3foslF8BadPmN24KrV2kGZCAsX7GWrmIDm0uppSLmov0n51ZkKLMz2vJMIFpqYGJETm7R/pub?gid=0&single=true&output=csv', type: 'csv' },
    // Prefers uploaded dataset via /api/withheld/dataset (Supabase); fallback sheet/JSON on server
    { key: 'CACHE_WITHHELD_v4', label: 'Withheld NSC', url: '/api/withheld/dataset', type: 'csv', originHeavy: true, versionUrl: '/api/nsc/meta', csvUrlField: 'withheldCsvUrl', versionField: 'withheldVersion' },
    { key: 'CACHE_WEEKLY', label: 'Weekly Report', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSMuO-ddereEG6J2s2Bmqp-HXo85ky4S4R5Yt-0HdoNHHa5r8xOEK4MJ1Syhyqzjpm2lTI4sT85nR4N/pub?gid=0&single=true&output=csv', type: 'csv' },
    // lazySync + page forceCheck: published Google CSV has no ETag / Last-Modified.
    // Do not use /api/pending-mc/meta csvUrl — that is the Supabase snapshot.
    { key: 'CACHE_PENDING_MC', label: 'Pending Master Card', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQmOUW4jxUtEGWhPHaoNBsvpBcGzhHJZRUx_9mxFBp91sfg4yD8WIqIK_xv0vlFs2yP-Ljz09JW1U2c/pub?gid=0&single=true&output=csv', type: 'csv', lazySync: true },
    { key: 'CACHE_CMO', label: 'CMO Grievances', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vS7GVh5HflVhouhVfFOEN2RuA1kCBedmD4Q0CJP02K61DAtWuo3P8XIS8CO7ocZQuJ20uCJBa9qsgZ6/pub?gid=1066071765&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_STOCK', label: 'Stock Data', url: '/api/stock/dataset', type: 'csv', originHeavy: true, versionUrl: '/api/stock/meta', csvUrlField: 'csvUrl' },
    { key: 'CACHE_POWER_MAP', label: 'Power Map', url: '/api/power-map/data', type: 'csv', originHeavy: true, versionUrl: '/api/power-map/meta', csvUrlField: 'csvUrl' },
    { key: 'CACHE_STOCK_METADATA', label: 'Stock Metadata', url: 'https://docs.google.com/spreadsheets/d/1wDvPuAxNfdO9QzUaIUubg2JnkFM5ZleFNXQdi8s5uh0/export?format=csv&gid=696716331', type: 'csv' },
    { key: 'CACHE_CAPEX', label: 'CAPEX Details', url: '', type: 'csv' },
    { key: 'CACHE_EOFFICE', label: 'eOffice Files', url: '', type: 'csv' },
    { key: 'CACHE_ACCIDENT', label: 'Accident Reports', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRrrGeyElvh8i8QzTl25Ej7_RJZ9FJ0jicG3tAhguLEvky178oKZ8-QADKcBceUQ5CFjn7hd9eECVJ6/pub?output=csv', type: 'csv' },
    { key: 'CACHE_UNBILLED_DETAIL_SUMMARY', label: 'Unbilled Consumers Summary', url: '', type: 'csv' },
    { key: 'CACHE_UNBILLED_DETAIL_CONSUMERS', label: 'Unbilled Consumers Detail', url: '', type: 'csv', lazySync: true },
    { key: 'CACHE_VENDORS', label: 'Vendor Map', url: '', type: 'csv' },
    { key: 'CACHE_HISTORICAL_NSC_v1', label: 'Historical NSC', url: "https://docs.google.com/spreadsheets/d/e/2PACX-1vT1VYUaMC92oZPb3f452Q2b5WJf3Zhm02JdVq2Hsykt-_ipAcIIYaFdgYm4qZdZ8heGcrDon5eQA7nk/pub?gid=2021450441&single=true&output=csv", type: 'csv', lazySync: true },
    { key: 'CACHE_ADVANCE_ONM_v1', label: 'Advance O&M', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQPBYq0ZQpaAnu0Mp_qN5oGvklgIpjolyRPf3LfSojRaN-GBBBXKHslR9ue1DOv1432oP2PzYznUUmn/pub?gid=512034300&single=true&output=csv', type: 'csv', lazySync: true },
    { key: 'CACHE_COSTCENTER', label: 'Cost Center Map', url: '/costcenter.json', type: 'json', vmCsvToJson: costCenterCsvToJson },
    { key: 'CACHE_REM_v2', label: 'REM Data', url: 'https://docs.google.com/spreadsheets/d/18y_nHZngDDO13nlluN9qba7AfgDe5dKGGHnXRYUU-b8/gviz/tq?tqx=out:csv', type: 'csv' },
    { key: 'CACHE_DEFECTIVE', label: 'Defective Meter', url: 'https://docs.google.com/spreadsheets/d/1dMLSX2bZBqZMPooh7_CrniCjqgy4MijaFW62GKJJldA/export?format=csv&gid=0', type: 'csv', originHeavy: true, versionUrl: '/api/defective/meta', csvUrlField: 'summaryCsvUrl', versionField: 'version', lazySync: true },
    { key: 'CACHE_DEFECTIVE_DETAILS', label: 'Defective Meter Details', url: 'https://docs.google.com/spreadsheets/d/1dMLSX2bZBqZMPooh7_CrniCjqgy4MijaFW62GKJJldA/export?format=csv&gid=1638574999', type: 'csv', originHeavy: true, versionUrl: '/api/defective/meta', csvUrlField: 'detailsCsvUrl', versionField: 'version', lazySync: true },
    { key: 'CACHE_REM_DEFAULTERS', label: 'REM Ind/Com Defaulters', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQOynlOrqc0iXUKYDgqh-tTjIgDA5WidJDcDhYM7MhfKIZzZ7iduFD2LN4fYRXmVvcLCz1X-OJfcmRx/pub?gid=0&single=true&output=tsv', type: 'csv' },
    { key: 'CACHE_REM_AGRI', label: 'REM Agri Defaulters', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRFk-wa_x-dsthFXNsWa9wRxWOQrMD-yEiucvA2FtJIbwnTiGqVs3OT_eXxqyAOBqvGSDRiG-Hr0hK1/pub?gid=0&single=true&output=tsv', type: 'csv' },
    { key: 'CACHE_REM_DOM', label: 'REM Dom Defaulters', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRFk-wa_x-dsthFXNsWa9wRxWOQrMD-yEiucvA2FtJIbwnTiGqVs3OT_eXxqyAOBqvGSDRiG-Hr0hK1/pub?gid=1106133732&single=true&output=tsv', type: 'csv' },
    { key: 'CACHE_SOLAR', label: 'Solar Data', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vR5Vnb9TxymVIcBZsUBWZ-21Frkn77O4IyNus3Zo42qPm09N6MlJ3E0Vh3tHywcMAiy2y0uRm5XfIdk/pub?gid=0&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_JJM', label: 'JJM Connections', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTZfBrOb6Y4kPoF_Lix-MhUxVFy5l7urYoAoI-h-w6EbcTFuZPqIhjWTQ26RYcvYenl51HdpCawEVc7/pub?gid=2138035305&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_WRIDD', label: 'WRIDD Schemes', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTt6H8YfaFRi1H3KzVHv97nbhlJQ-96cuFh4J0KyVjRSw1I78BYxUek9etiE9xs-7vHYn98uPMc6sFj/pub?gid=0&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_BHARATNET', label: 'Bharat Net Connections', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRCD7M4eBch9ixyQH3N0F0k7Yjlw1zw92JNh_76l2orfROh-PElMo62bXeW0EHI9v-Zg5_0olpiQxmT/pub?gid=0&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_ICDS_APLUS', label: 'ICDS Connections A+', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRoJd2-uQ5XxKjJ8LO1kDPpN76DepB_COmXyIg8qtO7fA7DBU0cydL27t87tj7upjxoC_F7JSBdPkvJ/pub?gid=1839469967&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_ICDS_A', label: 'ICDS Connections A', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRoJd2-uQ5XxKjJ8LO1kDPpN76DepB_COmXyIg8qtO7fA7DBU0cydL27t87tj7upjxoC_F7JSBdPkvJ/pub?gid=193110110&single=true&output=csv', type: 'csv' },
    { key: 'CACHE_PMSGY_MALDA', label: 'PM Surya Ghar Malda', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRcFPRu1ywimetADU-XYIZ_x3McWUhR5ZbPUIIySO6_V8VJTyU9Vhw8DD-1RBEPFj0q2pUFMvutYV30/pub?gid=1969412059&single=true&output=csv', type: 'csv', lazySync: true },
    { key: 'CACHE_PMSGY_UD', label: 'PM Surya Ghar Uttar Dinajpur', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRcFPRu1ywimetADU-XYIZ_x3McWUhR5ZbPUIIySO6_V8VJTyU9Vhw8DD-1RBEPFj0q2pUFMvutYV30/pub?gid=711223367&single=true&output=csv', type: 'csv', lazySync: true },
    { key: 'CACHE_PMSGY_DD', label: 'PM Surya Ghar Dakshin Dinajpur', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRcFPRu1ywimetADU-XYIZ_x3McWUhR5ZbPUIIySO6_V8VJTyU9Vhw8DD-1RBEPFj0q2pUFMvutYV30/pub?gid=40136871&single=true&output=csv', type: 'csv', lazySync: true },
    // lazySync: multi‑MB sheets — skip daily homepage sync; fetch on page open via waitForDataset/get
    { key: 'CACHE_METER_ERP', label: 'Meter ERP Data', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSmzya-jypjfu9nN5QWuRJ6sbIgrqQ7Wa1eAx6Wfoepft2UpNwBC4a_rd4uJ6VpLhNu7FnjDBa8mJxW/pub?gid=1335293243&single=true&output=csv', type: 'csv', lazySync: true },
    { key: 'CACHE_METER_MASTER', label: 'Meter Master Data', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSmzya-jypjfu9nN5QWuRJ6sbIgrqQ7Wa1eAx6Wfoepft2UpNwBC4a_rd4uJ6VpLhNu7FnjDBa8mJxW/pub?gid=1053803476&single=true&output=csv', type: 'csv', lazySync: true },
    { key: 'CACHE_METER_CRM', label: 'Meter CRM Data', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSmzya-jypjfu9nN5QWuRJ6sbIgrqQ7Wa1eAx6Wfoepft2UpNwBC4a_rd4uJ6VpLhNu7FnjDBa8mJxW/pub?gid=1638328510&single=true&output=csv', type: 'csv', lazySync: true },
    { key: 'CACHE_METER_ISU', label: 'Meter ISU Data', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSmzya-jypjfu9nN5QWuRJ6sbIgrqQ7Wa1eAx6Wfoepft2UpNwBC4a_rd4uJ6VpLhNu7FnjDBa8mJxW/pub?gid=329630218&single=true&output=csv', type: 'csv', lazySync: true },
    { key: 'CACHE_DISCONNECTION', label: 'Disconnection Tracker', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSkl9m38XuD5aewajE7Fc0hucP9DWz1UwEqJZeu5wELWZivSEEXWrhl7RiHFSezGeGiGdDB53s1bWit/pub?gid=0&single=true&output=csv', type: 'csv', originHeavy: true, versionUrl: '/api/disconnection/meta', csvUrlField: 'csvUrl', versionField: 'version', lazySync: true },
    { key: 'CACHE_PMSGY_0', label: 'PMSGY Data 0', url: 'https://docs.google.com/spreadsheets/d/1u44ctXxvX4GI3Pm7ZPAoaH7rGn9RkxEWkyK5AyMlxGo/export?format=csv&gid=0', type: 'csv', lazySync: true },
    { key: 'CACHE_PMSGY_1', label: 'PMSGY Data 1', url: 'https://docs.google.com/spreadsheets/d/1u44ctXxvX4GI3Pm7ZPAoaH7rGn9RkxEWkyK5AyMlxGo/export?format=csv&gid=1665942193', type: 'csv', lazySync: true },
    { key: 'CACHE_PMSGY_2', label: 'PMSGY Data 2', url: 'https://docs.google.com/spreadsheets/d/1u44ctXxvX4GI3Pm7ZPAoaH7rGn9RkxEWkyK5AyMlxGo/export?format=csv&gid=1873088391', type: 'csv', lazySync: true },
    { key: 'CACHE_DD_VISIT', label: 'DD Visit Consumers', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSCKEl95dh4kyG-QPJbFJ5x7U7yo7h5bJGuMewsMr2hjMAlCj7UWxqvL_a-2hdyQd-laI8BAX3hU5_T/pub?gid=0&single=true&output=csv', type: 'csv', lazySync: true },
    { key: 'CACHE_UPCOMING_DD', label: 'Upcoming DD', url: 'https://docs.google.com/spreadsheets/d/1aUeVnSc-OmFqqrUdoZxv8v8659u52zlIWddnpJgU9Uk/gviz/tq?tqx=out:csv&gid=487034861', type: 'csv' },
    { key: 'CACHE_UNBILLED', label: 'Unbilled Consumers', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQw4ZHZXq2QUdLR4U0Khh7JEa99IeRzFBbrHWu-EhImdNM3nCtJZo6uwqItxqtwjeegXRC7IOV3a_dF/pub?output=csv', type: 'csv' },
    { key: 'CACHE_THEFT_ASSESSMENT_v2', label: 'Theft Assessment Billing', url: 'https://docs.google.com/spreadsheets/d/1RiP2NDE6BgtgEp3Fufpx1G8p9k3VR786TY60LpvMdZM/export?format=csv', type: 'csv', lazySync: true }
];

const FETCH_TIMEOUT_MS = 90000;

/** Parsed/index copies that must die when the raw dump is replaced. */
const PARSED_COMPANIONS = {
    CACHE_NSC_v5: ['CACHE_NSC_PARSED_v7', 'CACHE_NSC_PARSED_v5'],
    CACHE_WITHHELD_v4: ['CACHE_WITHHELD_PARSED_v4'],
    CACHE_PENDING_MC: ['CACHE_PENDING_MC_PARSED'],
    CACHE_METER_ERP: ['CACHE_METER_PARSED_v1'],
    CACHE_METER_MASTER: ['CACHE_METER_PARSED_v1'],
    CACHE_METER_CRM: ['CACHE_METER_PARSED_v1'],
    CACHE_METER_ISU: ['CACHE_METER_PARSED_v1']
};

const HUB_VERSIONS_URL = '/api/hub/versions';
const PROBE_MAX_BYTES = 2048;
const VM_ZONES_BASE = (typeof window !== 'undefined' && window.MZO_VM_ZONES_BASE)
    ? String(window.MZO_VM_ZONES_BASE).replace(/\/+$/, '')
    : 'https://stock-vm.130.210.43.11.sslip.io/data-zones';
const VM_DATASET_SLUGS = {
    CACHE_UNBILLED: 'unbilled',
    CACHE_NSC_v5: 'nsc',
    CACHE_WITHHELD_v4: 'withheld',
    CACHE_STOCK: 'stock',
    CACHE_DEFECTIVE: 'defective',
    CACHE_DEFECTIVE_DETAILS: 'defective_details',
    CACHE_DISCONNECTION: 'disconnection',
    CACHE_PENDING_MC: 'pending_mc',
    CACHE_LOAD_EXT: 'load_ext',
    CACHE_LOSS: 'loss',
    CACHE_COLLECTION: 'collection',
    CACHE_DOCKET: 'docket',
    CACHE_DOCKET_KPI: 'docket_kpi',
    CACHE_CMO: 'cmo',
    CACHE_UPCOMING_DD: 'upcoming_dd',
    CACHE_DD_VISIT: 'dd_visit',
    CACHE_CAPEX: 'capex',
    CACHE_EOFFICE: 'eoffice',
    CACHE_ACCIDENT: 'accident',
    CACHE_UNBILLED_DETAIL_SUMMARY: 'unbilled_detail_summary',
    CACHE_UNBILLED_DETAIL_CONSUMERS: 'unbilled_detail_consumers',
    CACHE_ICDS_APLUS: 'icds_aplus',
    CACHE_ICDS_A: 'icds_a',
    CACHE_VENDORS: 'vendors',
    CACHE_COSTCENTER: 'costcenter'
};

// Fixed Cost Center Map CSV (from VM) -> array shape the report pages read.
function costCenterCsvToJson(text) {
    const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(function (l) { return l.trim(); });
    if (!lines.length) return [];
    const parseLine = function (line) {
        const out = [];
        let cur = '', q = false;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (c === '"') {
                if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q;
            } else if (c === ',' && !q) {
                out.push(cur);
                cur = '';
            } else cur += c;
        }
        out.push(cur);
        return out;
    };
    const header = parseLine(lines[0]).map(function (h) { return h.trim(); });
    return lines.slice(1).map(function (line) {
        const cols = parseLine(line);
        const obj = {};
        header.forEach(function (h, i) {
            obj[h] = String(cols[i] == null ? '' : cols[i]).trim();
        });
        return obj;
    });
}

class DataHub {
    constructor() {
        this.db = null;
        this.initPromise = this._initDB();
        this.syncStatus = {}; // Tracks: 'idle', 'syncing', 'done', 'error'
        this.syncPromises = {}; // Tracks active fetch promises for individual datasets
        this.lastSyncStats = { checked: 0, updated: 0, failed: 0, total: 0 };
        this._manualSyncDepth = 0;
        this._suppressPageNote = 0;
        this.pageDatasets = Object.create(null);
        this._knownDatasetKeys = Object.create(null);
        DATASETS.forEach((d) => { this._knownDatasetKeys[d.key] = true; });
        // Office-hours refresh. 12 minutes sits inside the 10–15 minute window.
        this.autoSyncIntervalMs = 12 * 60 * 1000;
        this.autoSyncJitterMs = 90 * 1000;
        this.officeOpenMin = 9 * 60;
        this.officeCloseMin = 20 * 60;
        this._lastAutoSyncAt = 0;
        this._autoSyncRunning = false;
        this._autoSyncStarted = false;
        this._pendingViewRefresh = false;
        this._pendingKeys = [];
        this._vmManifestCache = Object.create(null);
        this._vmManifestPromise = Object.create(null);
    }

    _activeZoneId() {
        try {
            if (typeof window !== 'undefined' && window.MzoScope && typeof window.MzoScope.getZoneId === 'function') {
                return String(window.MzoScope.getZoneId() || 'malda').toLowerCase();
            }
        } catch (e) {}
        return 'malda';
    }

    async _getVmZoneManifest(force) {
        if (!VM_ZONES_BASE || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
        const zoneId = this._activeZoneId();
        const cached = this._vmManifestCache[zoneId];
        if (!force && cached && (Date.now() - cached.at < 60000)) return cached.data;
        if (!force && this._vmManifestPromise[zoneId]) return this._vmManifestPromise[zoneId];
        this._vmManifestPromise[zoneId] = (async () => {
            try {
                const res = await this._fetchWithTimeout(
                    VM_ZONES_BASE + '/' + encodeURIComponent(zoneId) + '/manifest.json',
                    { credentials: 'omit', cache: 'no-store' },
                    3000
                );
                if (!res || !res.ok) {
                    this._vmManifestCache[zoneId] = { at: Date.now(), data: null };
                    return null;
                }
                const data = await res.json().catch(() => null);
                this._vmManifestCache[zoneId] = { at: Date.now(), data };
                return data;
            } catch (e) {
                this._vmManifestCache[zoneId] = { at: Date.now(), data: null };
                return null;
            } finally {
                delete this._vmManifestPromise[zoneId];
            }
        })();
        return this._vmManifestPromise[zoneId];
    }

    resetVersionChecks() {
        Object.keys(this.syncStatus).forEach((k) => {
            this.syncStatus[k] = 'idle';
        });
        this.syncPromises = {};
    }

    async _invalidateCompanions(key) {
        const extras = PARSED_COMPANIONS[key] || [];
        for (let i = 0; i < extras.length; i++) {
            try { await this.delete(extras[i]); } catch (e) {}
            this._writeStoredVersion(extras[i], '');
        }
    }

    _initDB() {
        return new Promise((resolve, reject) => {
            try {
                if (typeof indexedDB === 'undefined') {
                    console.warn("IndexedDB not supported. Falling back to memory storage.");
                    this.useMemoryFallback = true;
                    this.memoryCache = {};
                    resolve();
                    return;
                }
                const request = indexedDB.open(DB_NAME, DB_VERSION);

                request.onerror = (event) => {
                    console.warn("IndexedDB blocked (possibly incognito). Falling back to memory storage:", event.target.error);
                    this.useMemoryFallback = true;
                    this.memoryCache = {};
                    resolve();
                };

                request.onsuccess = (event) => {
                    this.db = event.target.result;
                    resolve(this.db);
                };

                request.onupgradeneeded = (event) => {
                    const db = event.target.result;
                    if (!db.objectStoreNames.contains(STORE_NAME)) {
                        db.createObjectStore(STORE_NAME);
                    }
                };
            } catch (err) {
                console.warn("Error opening IndexedDB. Falling back to memory storage:", err.message);
                this.useMemoryFallback = true;
                this.memoryCache = {};
                resolve();
            }
        });
    }

    // Save data to cache
    async set(key, data) {
        await this.initPromise;
        if (this.useMemoryFallback) {
            this.memoryCache[key] = data;
            return;
        }
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const request = store.put(data, key);
            transaction.oncomplete = () => resolve();
            transaction.onabort = () => reject(transaction.error || new Error('Storage error'));
            request.onerror = (e) => reject(e.target.error);
        });
    }

    _versionStorageKey(key) {
        return 'mzo_hub_ver_' + key;
    }

    _readStoredVersion(key) {
        try {
            return localStorage.getItem(this._versionStorageKey(key)) || '';
        } catch (e) {
            return '';
        }
    }

    _writeStoredVersion(key, ver) {
        try {
            const storageKey = this._versionStorageKey(key);
            if (ver) localStorage.setItem(storageKey, String(ver));
            else localStorage.removeItem(storageKey);
        } catch (e) {}
    }

    _fetchedDayKey(key) {
        return 'mzo_hub_fetched_' + key;
    }

    _readFetchedDay(key) {
        try {
            return localStorage.getItem(this._fetchedDayKey(key)) || '';
        } catch (e) {
            return '';
        }
    }

    _writeFetchedDay(key) {
        try {
            localStorage.setItem(this._fetchedDayKey(key), new Date().toDateString());
        } catch (e) {}
    }

    _cleanEtag(raw) {
        return String(raw || '')
            .replace(/^W\//i, '')
            .replace(/"/g, '')
            .trim();
    }

    _usableVersion(ver) {
        const s = String(ver || '').trim();
        if (!s) return '';
        if (/^l:0+$/.test(s)) return '';
        if (/^f:n0\|/.test(s)) return '';
        return s;
    }

    _versionFromHeaders(res) {
        if (!res) return '';
        const etag = this._cleanEtag(res.headers.get('ETag'));
        if (etag) return 'e:' + etag;
        const lm = String(res.headers.get('Last-Modified') || '').trim();
        const rawLen = String(res.headers.get('Content-Length') || '').trim();
        const len = (rawLen && rawLen !== '0') ? rawLen : '';
        if (lm && len) return 'm:' + lm + '|' + len;
        if (lm) return 'm:' + lm;
        const range = String(res.headers.get('Content-Range') || '').trim();
        const rangeLen = /\/(\d+)\s*$/.exec(range);
        const rangeTotal = (rangeLen && rangeLen[1] !== '0') ? rangeLen[1] : '';
        if (lm && rangeTotal) return 'm:' + lm + '|' + rangeTotal;
        if (len) return 'l:' + len;
        if (rangeTotal) return 'l:' + rangeTotal;
        return '';
    }

    _bodyText(data) {
        if (typeof data === 'string') return data;
        try {
            return JSON.stringify(data == null ? '' : data);
        } catch (e) {
            return String(data == null ? '' : data);
        }
    }

    _bodyRows(data, text) {
        if (typeof data === 'string') {
            return Math.max(0, text.split(/\r?\n/).filter((l) => l.trim().length).length - 1);
        }
        if (Array.isArray(data)) return data.length;
        return 0;
    }

    _hexBytes(bytes) {
        let hex = '';
        for (let i = 0; i < bytes.length; i++) {
            hex += bytes[i].toString(16).padStart(2, '0');
        }
        return hex;
    }

    // Full-body checksum. SHA-256 runs off the main thread via SubtleCrypto.
    // Older browsers fall back to a checksum of every character (not a sample).
    async _strongChecksum(text) {
        const subtle = (typeof crypto !== 'undefined' && crypto.subtle) ? crypto.subtle : null;
        if (subtle && typeof TextEncoder === 'function') {
            try {
                const buf = await subtle.digest('SHA-256', new TextEncoder().encode(text));
                return { kind: 's', hex: this._hexBytes(new Uint8Array(buf)) };
            } catch (e) {}
        }
        return { kind: 'c', hex: await this._fullChecksumHex(text) };
    }

    async _fullChecksumHex(text) {
        let h1 = 0x811c9dc5;
        let h2 = 0x811c9dc5 ^ 0x01000193;
        const n = text.length;
        for (let i = 0; i < n; i++) {
            const c = text.charCodeAt(i);
            h1 ^= c;
            h1 = Math.imul(h1, 0x01000193);
            h2 ^= c;
            h2 = Math.imul(h2, 0x85ebca6b);
            if ((i & 0x3ffff) === 0x3ffff) {
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        }
        return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
    }

    // f:n<chars>|r<rows>|s<sha256>  (legacy sampled hashes used |h)
    async _fingerprint(data) {
        const text = this._bodyText(data);
        const rows = this._bodyRows(data, text);
        const sum = await this._strongChecksum(text);
        return 'f:n' + text.length + '|r' + rows + '|' + sum.kind + sum.hex;
    }

    _fingerprintParts(ver) {
        const m = /^f:n\d+\|r\d+\|([hsc])([0-9a-f]+)$/i.exec(String(ver || '').trim());
        if (!m) return null;
        return { kind: m[1].toLowerCase(), hex: m[2].toLowerCase() };
    }

    _isWeakFingerprint(ver) {
        const parts = this._fingerprintParts(ver);
        return !!(parts && parts.kind === 'h');
    }

    _isLengthOnlyVersion(ver) {
        return /^l:\d+$/.test(String(ver || '').trim());
    }

    // A published Google CSV often keeps the same Content-Length and Last-Modified
    // when a cell changes. forceCheck on a sheet with no version API must download
    // the body and compare the checksum. Length-only probes are also ignored when
    // the caller sets contentCheck.
    _trustProbeVersion(dataset, opts, remoteVer) {
        if (!remoteVer) return false;
        if (String(remoteVer).indexOf('z:') === 0) return true;
        const forceCheck = !!(opts && opts.forceCheck);
        const contentCheck = !!(opts && opts.contentCheck);
        if (contentCheck && this._isLengthOnlyVersion(remoteVer)) return false;
        if (forceCheck && !(dataset && dataset.versionUrl)) return false;
        return true;
    }

    // A stored token we are willing to keep. Length-only and the old sampled
    // fingerprint are not content identity.
    _isStorableVersion(ver) {
        const usable = this._usableVersion(ver);
        if (!usable) return false;
        if (this._isLengthOnlyVersion(usable)) return false;
        if (this._isWeakFingerprint(usable)) return false;
        return true;
    }

    _isVercelApiUrl(url) {
        return /\/api\//i.test(String(url || ''));
    }

    _hasBody(peeked) {
        return peeked != null && peeked !== '';
    }

    _looksLikeHtml(value) {
        if (typeof value !== 'string') return false;
        const sample = value.replace(/^\uFEFF/, '').trim().slice(0, 500).toLowerCase();
        if (!sample) return false;
        if (sample.startsWith('<!doctype') || sample.startsWith('<html') || sample.startsWith('<head') || sample.startsWith('<body')) return true;
        if (sample.startsWith('<') && /<html[\s>]/.test(sample)) return true;
        return false;
    }

    // empty: blank body. html: a page came back instead of a sheet.
    _sheetProblem(data, dataset) {
        const type = dataset && dataset.type;
        if (type === 'json') {
            if (data == null || data === '') return 'empty';
            if (typeof data === 'string' && this._looksLikeHtml(data)) return 'html';
            return '';
        }
        if (typeof data !== 'string') return '';
        if (!data.trim()) return 'empty';
        if (this._looksLikeHtml(data)) return 'html';
        return '';
    }

    _reportDataFailure(key, info) {
        const detail = {
            key: key,
            cached: !!(info && info.cached),
            fetched: info && info.fetched ? String(info.fetched) : ''
        };
        this.lastDataError = detail;
        try {
            if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
                window.dispatchEvent(new CustomEvent('mzo-data-error', { detail: detail }));
            }
        } catch (e) {}
    }

    _lengthFromVersion(ver) {
        const s = String(ver || '');
        let m = /^f:n(\d+)/.exec(s);
        if (m && m[1] !== '0') return m[1];
        m = /^l:(\d+)/.exec(s);
        if (m && m[1] !== '0') return m[1];
        m = /^m:[^|]*\|(\d+)/.exec(s);
        if (m && m[1] !== '0') return m[1];
        return '';
    }

    _versionsMatch(local, remote) {
        const a = this._usableVersion(local);
        const b = this._usableVersion(remote);
        if (!a || !b) return false;
        if (a === b) return true;
        const aFinger = a.charAt(0) === 'f' && a.charAt(1) === ':';
        const bFinger = b.charAt(0) === 'f' && b.charAt(1) === ':';
        // Two body fingerprints match only when the checksum matches.
        // Same character count is not a match: a status edit often keeps the length.
        if (aFinger && bFinger) {
            const ha = this._fingerprintParts(a);
            const hb = this._fingerprintParts(b);
            if (!ha || !hb || ha.kind !== hb.kind) return false;
            return ha.hex === hb.hex;
        }
        const strip = (s) => String(s).replace(/^[evmf]:/, '');
        if (strip(a) === strip(b)) return true;
        // A length probe (l: or m:date|len) may still match a stored body so an
        // unchanged Content-Length does not force every cached sheet to download.
        const ll = this._lengthFromVersion(a);
        const rl = this._lengthFromVersion(b);
        return !!(ll && rl && ll === rl);
    }

    // After a download, the bytes decide. A matching Content-Length is not proof
    // the text is the same. Returns whether the cached body can stay, and which
    // version token to store (never a sampled hash or a bare length).
    async _decideCachedBody(opts) {
        const force = !!(opts && opts.force);
        const hasBody = !!(opts && opts.hasBody);
        const data = opts ? opts.data : '';
        const peeked = opts ? opts.peeked : undefined;
        const fpData = await this._fingerprint(data);
        let same = false;
        if (!force && hasBody) {
            if (peeked === data) same = true;
            else same = (await this._fingerprint(peeked)) === fpData;
        }
        const token = this._usableVersion(opts && opts.remoteVer) || this._usableVersion(opts && opts.headerVer) || '';
        const storeVer = (opts && opts.preferBody) || !this._isStorableVersion(token)
            ? fpData
            : this._usableVersion(token);
        return { same, storeVer, fpData };
    }

    async _cancelBody(res) {
        try {
            if (res && res.body && typeof res.body.cancel === 'function') await res.body.cancel();
        } catch (e) {}
    }

    async _probeRemoteVersion(url) {
        if (!url) return '';
        const cred = /\/api\//.test(url) ? 'same-origin' : 'omit';
        try {
            const head = await this._fetchWithTimeout(
                url,
                { method: 'HEAD', credentials: cred, cache: 'no-store' },
                8000
            );
            if (head.ok) {
                const ver = this._usableVersion(this._versionFromHeaders(head));
                if (ver) return ver;
            }
        } catch (e) {}
        try {
            const res = await this._fetchWithTimeout(
                url,
                {
                    method: 'GET',
                    credentials: cred,
                    cache: 'no-store',
                    headers: { Range: 'bytes=0-511' }
                },
                8000
            );
            const headerVer = this._usableVersion(this._versionFromHeaders(res));
            const range = String(res.headers.get('Content-Range') || '').trim();
            const rangeLen = /\/(\d+)\s*$/.exec(range);
            const declared = Number(res.headers.get('Content-Length') || 0) || (rangeLen ? Number(rangeLen[1]) : 0);
            const partial = res.status === 206 || !!rangeLen;

            if (partial || (declared > PROBE_MAX_BYTES)) {
                await this._cancelBody(res);
                if (headerVer) return headerVer;
                if (rangeLen && rangeLen[1] !== '0') return 'l:' + rangeLen[1];
                if (declared > 0) return 'l:' + declared;
                return '';
            }

            if (declared > 0 && declared <= PROBE_MAX_BYTES && headerVer) {
                await this._cancelBody(res);
                return headerVer;
            }

            if (!res.body || typeof res.body.getReader !== 'function') {
                await this._cancelBody(res);
                return headerVer || (declared > 0 ? 'l:' + declared : '');
            }

            const reader = res.body.getReader();
            let size = 0;
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value ? value.byteLength || value.length || 0 : 0;
                if (size > PROBE_MAX_BYTES) {
                    try { await reader.cancel(); } catch (e) {}
                    return '';
                }
            }
            if (headerVer) return headerVer;
            if (size > 0) return 'l:' + size;
        } catch (e) {}
        return '';
    }

    // IndexedDB read that must not wait on the in-flight retry (avoids deadlock).
    // HTML that was stored by mistake is hidden so a page cannot paint it.
    _docketOwner() {
        const p = JSON.parse(localStorage.getItem('mzo_user_profile') || '{}');
        if (!p?.Username) return '';
        return JSON.stringify([p.Username, p.role, p.zone_id, p.zone_code, p.region_code,
            p.division_code, p.ccc_code, p['nsc-autho']]);
    }

    async _peek(key) {
        if (!this._suppressPageNote) this.notePageDataset(key, 'peek');
        await this.initPromise;
        const value = await this._peekRaw(key);
        if (key === 'CACHE_DOCKET' && value?.direct) {
            return value.owner && value.owner === this._docketOwner() ? value.csv : undefined;
        }
        if (this._looksLikeHtml(value)) return undefined;
        return value;
    }

    async _peekRaw(key) {
        if (this.useMemoryFallback) {
            return this.memoryCache[key];
        }
        if (!this.db) return undefined;
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([STORE_NAME], 'readonly');
            const store = transaction.objectStore(STORE_NAME);
            const request = store.get(key);
            request.onsuccess = () => resolve(request.result);
            request.onerror = (e) => reject(e.target.error);
        });
    }

    async _fetchWithTimeout(url, options, timeoutMs) {
        const ms = timeoutMs || FETCH_TIMEOUT_MS;
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
        try {
            return await fetch(url, Object.assign({}, options || {}, {
                signal: ctrl ? ctrl.signal : (options && options.signal)
            }));
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    async _getDatasetMeta(dataset) {
        if (!dataset || !dataset.versionUrl) return null;
        const res = await this._fetchWithTimeout(
            dataset.versionUrl,
            { credentials: 'same-origin', cache: 'no-store' },
            12000
        );
        if (!res.ok) return null;
        return res.json();
    }

    async _resolveRemoteVersion(dataset) {
        const data = await this._getDatasetMeta(dataset);
        return String((data && data.version) || '').trim();
    }

    async seedDataset(key, data, version) {
        await this.set(key, data);
        if (version) this._writeStoredVersion(key, String(version));
        this.syncStatus[key] = 'done';
        return true;
    }

    // Get data from cache, revalidating via version when this tab has not already confirmed it
    async get(key) {
        this.notePageDataset(key, 'load');
        await this.initPromise;
        if (this.syncPromises[key]) {
            await this.syncPromises[key];
            return this._peek(key);
        }
        if (this.syncStatus[key] !== 'done') {
            try { await this.retryDataset(key); } catch (_) {}
        }
        return this._peek(key);
    }

    // Remove one dataset from IndexedDB / memory cache
    async delete(key) {
        await this.initPromise;
        this.syncStatus[key] = 'idle';
        delete this.syncPromises[key];
        if (this.useMemoryFallback) {
            delete this.memoryCache[key];
            return;
        }
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const request = store.delete(key);
            request.onsuccess = () => resolve();
            request.onerror = (e) => reject(e.target.error);
        });
    }

    // Force re-download of one dataset (used when NSC/stock dumps are updated mid-day)
    async refresh(key) {
        if (key === 'CACHE_DOCKET') return this.retryDataset(key, { force: true });
        this._writeStoredVersion(key, '');
        await this.delete(key);
        return this.retryDataset(key, { force: true });
    }

    // Clear all cached data
    async clear() {
        await this.initPromise;
        if (this.useMemoryFallback) {
            this.memoryCache = {};
            return;
        }
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const request = store.clear();

            request.onsuccess = () => resolve();
            request.onerror = (e) => reject(e.target.error);
        });
    }

    // Checks if a dataset is currently cached (does not hit the network)
    async isCached(key) {
        const data = await this._peek(key);
        return data !== undefined && data !== null && data !== '';
    }

    // Daily Sync Logic
    isFirstSyncOfDay() {
        try {
            const today = new Date().toDateString();
            const lastSyncDate = localStorage.getItem('mzo_last_sync_date');
            return lastSyncDate !== today;
        } catch (e) {
            return true;
        }
    }

    markSyncComplete() {
        try {
            const today = new Date().toDateString();
            localStorage.setItem('mzo_last_sync_date', today);
            localStorage.setItem('mzoDataSynced', 'true'); // Keep old flag for compatibility if needed
        } catch (e) {}
    }

    // --- Modern Hybrid Sync Extensions ---

    getSyncStatus(key) {
        return this.syncStatus[key] || 'idle';
    }

    // Admin-configured months share a sheet but each badge addresses a distinct cell.
    async importantSheetCell(sheetId, range) {
        if (!/^[A-Za-z0-9_-]+$/.test(sheetId) || !/^[A-Z]+[1-9]\d*$/.test(range)) {
            throw new Error('Invalid sheet or cell');
        }
        const key = 'CACHE_IMPORTANT_CELL_v1_' + sheetId + '_' + range;
        if (!this._knownDatasetKeys[key]) {
            DATASETS.push({ key, label: 'Important Sheets ' + range, type: 'csv', lazySync: true,
                url: 'https://docs.google.com/spreadsheets/d/' + sheetId + '/export?format=csv&range=' + range });
            this._knownDatasetKeys[key] = true;
        }
        const online = typeof navigator === 'undefined' || navigator.onLine !== false;
        if (!online) {
            const saved = await this._peek(key);
            if (saved) return saved;
            throw new Error('Cell unavailable offline');
        }
        const checked = await this.waitForDataset(key, { forceCheck: true });
        if (!checked) {
            const saved = await this._peek(key);
            if (saved) return saved;
            throw new Error('Cell unavailable');
        }
        return this.get(key);
    }

    async waitForDataset(key, opts) {
        if (!(opts && opts.homeSync)) this.notePageDataset(key, 'load');
        const forceCheck = !!(opts && opts.forceCheck);
        if (!forceCheck && this.syncStatus[key] === 'done') {
            this.stampUpdated();
            return true;
        }
        if (!forceCheck && this.syncPromises[key]) {
            return this.syncPromises[key];
        }
        return this.retryDataset(key, opts);
    }

    async peekThenRevalidate(key, opts) {
        const cached = await this._peek(key);
        return {
            cached,
            fromCache: this._hasBody(cached),
            revalidate: this.waitForDataset(key, opts)
        };
    }

    // A loaded sheet with no version API must be checksummed. A catalog date
    // (home row labels) is not proof the cells are unchanged. versionUrl
    // datasets (NSC, stock, …) keep the catalog token and skip the download.
    autoSyncCatalogVersion(dataset, rawCatalog, loaded) {
        const raw = String(rawCatalog || '').trim();
        if (loaded && !(dataset && dataset.versionUrl)) return '';
        return raw;
    }

    // 'load' = this page displays the dataset (waitForDataset / get).
    // 'peek' = a cache read only (home date labels). A peek must not
    // full-download a lazy sheet on the office-hours timer.
    notePageDataset(key, how) {
        if (!key || this._suppressPageNote) return;
        if (!this._knownDatasetKeys || !this._knownDatasetKeys[key]) return;
        if (!this.pageDatasets) this.pageDatasets = Object.create(null);
        const next = how === 'peek' ? 'peek' : 'load';
        if (this.pageDatasets[key] === 'load') return;
        this.pageDatasets[key] = next;
    }

    async retryDataset(key, opts) {
        const force = !!(opts && opts.force);
        const forceCheck = !!(opts && (opts.forceCheck || opts.force));
        const skipVercelBody = !!(opts && opts.skipVercelBody);
        const homeSync = !!(opts && opts.homeSync);
        const contentCheck = !!(opts && opts.contentCheck);
        const allowLazyBody = !!(opts && opts.allowLazyBody);
        const dataset = DATASETS.find(d => d.key === key);
        if (!dataset) return false;
        if (!homeSync) this.notePageDataset(key, 'load');
        if (this.syncPromises[key]) {
            const prior = await this.syncPromises[key];
            if (!force && !forceCheck) {
                if (this.syncStatus[key] === 'done') {
                    if (!homeSync) this.stampUpdated();
                    return prior || 'unchanged';
                }
                if (this.syncStatus[key] === 'error') return false;
            }
        }
        if (!force && !forceCheck && this.syncStatus[key] === 'done') {
            if (!homeSync) this.stampUpdated();
            return 'unchanged';
        }

        this.syncStatus[key] = 'syncing';
        this.syncPromises[key] = (async () => {
            try {
                let remoteVer = '';
                let fetchUrl = dataset.url;
                let fallbackUrl = '';
                let metaJson = null;
                const noteDepth = this._suppressPageNote || 0;
                this._suppressPageNote = noteDepth + 1;
                let peeked;
                try {
                    peeked = await this._peek(key);
                } finally {
                    this._suppressPageNote = noteDepth;
                }
                const hasBody = this._hasBody(peeked);
                if (key === 'CACHE_DOCKET') {
                    if (window.mzoSessionReady && !await window.mzoSessionReady) throw Error('Session unavailable');
                    const owner = this._docketOwner();
                    const metaRes = await this._fetchWithTimeout('/api/docket/meta?download=1', {
                        credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }
                    });
                    if (!metaRes.ok) throw Error('HTTP ' + metaRes.status);
                    const meta = await metaRes.json();
                    if (meta.direct === true) {
                        if (!owner || meta.owner !== owner || !meta.ticket || !meta.version || !meta.readUrl) throw Error('Docket access unavailable');
                        const old = await this._peekRaw(key);
                        if (!force && old?.direct && old.owner === owner && old.scopeId === meta.scopeId && old.version === meta.version && old.csv) {
                            this.syncStatus[key] = 'done';
                            return 'unchanged';
                        }
                        const res = await this._fetchWithTimeout(meta.readUrl, {
                            headers: { Authorization: 'Bearer ' + meta.ticket }, credentials: 'omit',
                            cache: 'no-store', redirect: 'error'
                        });
                        if (!res.ok) throw Error('HTTP ' + res.status);
                        const csv = await res.text();
                        if (!csv.startsWith('Divn_code,ccc_code,') || owner !== this._docketOwner() ||
                            csv.trimEnd().split('\n').length !== meta.rows + 1) throw Error('Incomplete Docket export');
                        await this.set(key, { direct: true, owner, scopeId: meta.scopeId, version: meta.version, csv });
                        this._writeStoredVersion(key, meta.version);
                        this._writeFetchedDay(key);
                        this.syncStatus[key] = 'done';
                        return 'updated';
                    }
                    if (meta.direct !== false) throw Error('Invalid Docket metadata');
                }
                let localVer = this._usableVersion(this._readStoredVersion(key));
                // Rewrite a sampled fingerprint from the bytes already on disk.
                // This does not download, and it does not mark the dataset updated.
                if (hasBody && this._isWeakFingerprint(localVer)) {
                    const upgraded = this._usableVersion(await this._fingerprint(peeked));
                    if (upgraded) {
                        this._writeStoredVersion(key, upgraded);
                        localVer = upgraded;
                    }
                }
                const catalogVer = String((opts && opts.catalogVer) || '').trim();
                const catalogCsv = String((opts && opts.catalogCsvUrl) || '').trim();
                if (catalogCsv) fetchUrl = catalogCsv;

                let isVmZoneFetch = false;
                if (VM_DATASET_SLUGS[key]) {
                    const vmManifest = await this._getVmZoneManifest(force || forceCheck);
                    const vmEntry = vmManifest && vmManifest.datasets && vmManifest.datasets[VM_DATASET_SLUGS[key]];
                    if (vmEntry && vmEntry.file) {
                        isVmZoneFetch = true;
                        fallbackUrl = fetchUrl;
                        const vmVer = vmEntry.version ? this._usableVersion(vmEntry.version) : '';
                        fetchUrl = VM_ZONES_BASE + '/' + encodeURIComponent(this._activeZoneId()) + '/' + vmEntry.file
                            + (vmVer ? ('?v=' + encodeURIComponent(vmVer)) : '');
                        if (vmVer) remoteVer = vmVer;
                    }
                }
                if (!isVmZoneFetch && catalogVer) {
                    remoteVer = this._usableVersion(
                        catalogVer.indexOf(':') === 1 ? catalogVer : 'v:' + catalogVer
                    );
                }
                if (!fallbackUrl && !catalogVer) {
                    if (dataset.versionUrl) {
                        try {
                            metaJson = await this._getDatasetMeta(dataset);
                        } catch (e) {}
                        remoteVer = String(
                            (metaJson && dataset.versionField && metaJson[dataset.versionField]) ||
                            (metaJson && metaJson.version) ||
                            ''
                        ).trim();
                        if (remoteVer) remoteVer = this._usableVersion('v:' + remoteVer);
                        const field = dataset.csvUrlField || 'csvUrl';
                        if (metaJson && metaJson[field]) fetchUrl = String(metaJson[field]);
                    } else if (
                        !force &&
                        hasBody &&
                        !(skipVercelBody && dataset.lazySync) &&
                        !(skipVercelBody && this._isVercelApiUrl(fetchUrl))
                    ) {
                        remoteVer = this._usableVersion(await this._probeRemoteVersion(fetchUrl));
                    } else if (forceCheck && hasBody) {
                        remoteVer = this._usableVersion(await this._probeRemoteVersion(fetchUrl));
                    } else if (!hasBody) {
                        remoteVer = this._usableVersion(await this._probeRemoteVersion(fetchUrl));
                    }
                }

                let expectedRows = 0;
                if (dataset.key.startsWith('CACHE_WITHHELD')) {
                    expectedRows = Number(
                        (metaJson && metaJson.meta && metaJson.meta.withheldRows) ||
                        (metaJson && metaJson.withheldRows) ||
                        0
                    );
                }
                let cachedRows = 0;
                if (typeof peeked === 'string') {
                    cachedRows = Math.max(0, peeked.split(/\r?\n/).filter((l) => l.trim().length).length - 1);
                } else if (Array.isArray(peeked)) {
                    cachedRows = peeked.length;
                }
                const rowLooksComplete = !expectedRows || cachedRows >= expectedRows * 0.95;

                const trustRemote = this._trustProbeVersion(dataset, { forceCheck, contentCheck }, remoteVer);
                if (!force && hasBody && trustRemote && localVer && this._versionsMatch(localVer, remoteVer) && rowLooksComplete) {
                    if (localVer !== remoteVer && this._isStorableVersion(remoteVer)) {
                        this._writeStoredVersion(key, remoteVer);
                    }
                    this._writeFetchedDay(key);
                    this.syncStatus[key] = 'done';
                    return 'unchanged';
                }

                // Lazy dumps (Meter, CAPEX): never full-GET without a cheap version.
                // Homepage Sync still skips them via skipVercelBody below.
                // A report that passes forceCheck (PM Surya Ghar, Pending Master
                // Card) downloads when Google sends no ETag, Last-Modified, or
                // length, then compares a full-body checksum. Clerk sheets (Loss, Collection, …):
                // same-day skip on page open; header Sync / a new day still downloads.
                if (!force && hasBody && !remoteVer) {
                    if (dataset.lazySync && !forceCheck) {
                        this.syncStatus[key] = 'done';
                        return 'unchanged';
                    }
                    if (!forceCheck && localVer && this._readFetchedDay(key) === new Date().toDateString()) {
                        this.syncStatus[key] = 'done';
                        return 'unchanged';
                    }
                }

                // Homepage Sync must not pull dump bytes through Vercel.
                // originHeavy datasets keep /api/.../dataset as a fallback URL; use the
                // origin csvUrl from meta instead. Tiny /api/.../meta JSON is fine.
                if (skipVercelBody && this._isVercelApiUrl(fetchUrl)) {
                    if (homeSync) throw new Error('Source unavailable');
                    this.syncStatus[key] = 'done';
                    return 'unchanged';
                }

                // Homepage Sync: do not download multi-MB lazy dumps just to fingerprint
                // them. Google published CSVs usually have no ETag, so a "version check"
                // would otherwise GET the whole sheet and can hang the overlay.
                if (skipVercelBody && dataset.lazySync && !force && !allowLazyBody) {
                    if (homeSync && (!hasBody || !remoteVer || (rowLooksComplete && this._versionsMatch(localVer, remoteVer)))) {
                        this.syncStatus[key] = 'idle';
                        return 'deferred';
                    }
                    if (hasBody && remoteVer && localVer && this._versionsMatch(localVer, remoteVer) && rowLooksComplete) {
                        this.syncStatus[key] = 'done';
                        return 'unchanged';
                    }
                    if (!remoteVer || !hasBody) {
                        this.syncStatus[key] = 'done';
                        return 'unchanged';
                    }
                }

                let allowConditional = !force && !!localVer;
                let response = null;
                for (let attempt = 0; attempt < 2; attempt++) {
                    const headers = {};
                    const stored = this._readStoredVersion(key);
                    if (allowConditional && stored && !isVmZoneFetch && !/docs\.google\.com|spreadsheets\.google\.com/i.test(fetchUrl)) {
                        if (stored.indexOf('m:') === 0) {
                            const lm = stored.slice(2).split('|')[0];
                            if (lm) headers['If-Modified-Since'] = lm;
                        } else if (stored.indexOf('f:') !== 0 && stored.indexOf('l:') !== 0) {
                            const tag = stored.replace(/^[ev]:/, '').replace(/"/g, '');
                            if (tag) headers['If-None-Match'] = '"' + tag + '"';
                        }
                    }
                    const timeoutMs = skipVercelBody
                        ? (dataset.lazySync ? 60000 : 30000)
                        : (dataset.lazySync ? 180000 : FETCH_TIMEOUT_MS);
                    try {
                        response = await this._fetchWithTimeout(fetchUrl, {
                            credentials: /\/api\//.test(fetchUrl) ? 'same-origin' : 'omit',
                            cache: (isVmZoneFetch || /docs\.google\.com|spreadsheets\.google\.com|googleusercontent\.com/i.test(fetchUrl)) ? 'no-store' : 'default',
                            headers
                        }, timeoutMs);
                    } catch (fetchErr) {
                        // Zero-downtime dual-run: if VM .csv.gz fails, retry legacy Google Sheet / Supabase URL
                        if (fallbackUrl && fetchUrl !== fallbackUrl) {
                            fetchUrl = fallbackUrl;
                            fallbackUrl = '';
                            isVmZoneFetch = false;
                            remoteVer = '';
                            allowConditional = false;
                            continue;
                        }
                        if (skipVercelBody && hasBody && !homeSync) {
                            this.syncStatus[key] = 'done';
                            this._reportDataFailure(key, { cached: true, fetched: this._readFetchedDay(key) });
                            return 'unchanged';
                        }
                        throw fetchErr;
                    }
                    if (!response.ok && response.status !== 304 && fallbackUrl && fetchUrl !== fallbackUrl) {
                        fetchUrl = fallbackUrl;
                        fallbackUrl = '';
                        isVmZoneFetch = false;
                        remoteVer = '';
                        allowConditional = false;
                        continue;
                    }
                    if (response.status !== 304) break;
                    const cached = await this._peek(key);
                    if (this._hasBody(cached)) {
                        const headerKeep = this._usableVersion(this._versionFromHeaders(response));
                        let keep = '';
                        if (this._isStorableVersion(remoteVer)) keep = this._usableVersion(remoteVer);
                        else if (this._isStorableVersion(headerKeep)) keep = headerKeep;
                        else if (this._isStorableVersion(stored)) keep = this._usableVersion(stored);
                        if (keep) this._writeStoredVersion(key, keep);
                        this._writeFetchedDay(key);
                        this.syncStatus[key] = 'done';
                        return 'unchanged';
                    }
                    allowConditional = false;
                }
                if (!response || !response.ok) {
                    if (skipVercelBody && hasBody && !homeSync) {
                        this.syncStatus[key] = 'done';
                        this._reportDataFailure(key, { cached: true, fetched: this._readFetchedDay(key) });
                        return 'unchanged';
                    }
                    throw new Error(`HTTP ${response ? response.status : 0}`);
                }

                const contentType = String(response.headers.get('content-type') || '').toLowerCase();
                const vmCsvJson = !!(isVmZoneFetch && typeof dataset.vmCsvToJson === 'function');
                let data;
                if (dataset.type === 'json' && !vmCsvJson) {
                    if (contentType.indexOf('text/html') !== -1 || contentType.indexOf('application/xhtml') !== -1) {
                        throw new Error('Sheet returned a page');
                    }
                    data = await response.json();
                } else {
                    data = await response.text();
                }
                if (vmCsvJson && typeof data === 'string') {
                    data = dataset.vmCsvToJson(data);
                }
                if (this._sheetProblem(data, dataset) || (dataset.type !== 'json' && (contentType.indexOf('text/html') !== -1 || contentType.indexOf('application/xhtml') !== -1))) {
                    throw new Error(this._sheetProblem(data, dataset) === 'empty' ? 'Sheet was empty' : 'Sheet returned a page');
                }
                const headerVer = this._usableVersion(this._versionFromHeaders(response));
                const decision = await this._decideCachedBody({
                    force,
                    hasBody,
                    peeked,
                    data,
                    remoteVer,
                    headerVer,
                    preferBody: forceCheck && !dataset.versionUrl && !/^z:/.test(String(remoteVer || ''))
                });
                if (decision.same) {
                    if (decision.storeVer) this._writeStoredVersion(key, decision.storeVer);
                    this._writeFetchedDay(key);
                    this.syncStatus[key] = 'done';
                    return 'unchanged';
                }

                // NSC / Withheld: refuse to cache a truncated CSV (stale sheet / partial response)
                if (dataset.key.startsWith('CACHE_NSC') && typeof data === 'string') {
                    const lines = data.split(/\r?\n/).filter((l) => l.trim().length);
                    const rowCount = Math.max(0, lines.length - 1);
                    const expected = Number(
                        response.headers.get('X-NSC-Published-Rows') ||
                        response.headers.get('X-NSC-Row-Count') ||
                        (metaJson && metaJson.meta && metaJson.meta.publishedRows) ||
                        0
                    );
                    console.log(
                        `[DataHub] ${dataset.key} rows=${rowCount}` +
                        (expected ? ` expected=${expected}` : '') +
                        ` source=${response.headers.get('X-NSC-Source') || '?'}`
                    );
                    if (expected > 0 && rowCount < expected * 0.95) {
                        throw new Error(
                            `NSC incomplete: got ${rowCount} rows, server has ${expected}`
                        );
                    }
                }
                if (dataset.key.startsWith('CACHE_WITHHELD') && typeof data === 'string') {
                    const lines = data.split(/\r?\n/).filter((l) => l.trim().length);
                    const rowCount = Math.max(0, lines.length - 1);
                    const expected = Number(
                        response.headers.get('X-Withheld-Rows') ||
                        response.headers.get('X-Withheld-Row-Count') ||
                        (metaJson && metaJson.meta && metaJson.meta.withheldRows) ||
                        0
                    );
                    console.log(
                        `[DataHub] ${dataset.key} rows=${rowCount}` +
                        (expected ? ` expected=${expected}` : '') +
                        ` source=${response.headers.get('X-Withheld-Source') || '?'}`
                    );
                    if (expected > 0 && rowCount < expected * 0.95) {
                        throw new Error(
                            `Withheld incomplete: got ${rowCount} rows, server has ${expected}`
                        );
                    }
                }

                await this.set(dataset.key, data);
                await this._invalidateCompanions(dataset.key);
                if (decision.storeVer) this._writeStoredVersion(key, decision.storeVer);
                this._writeFetchedDay(key);
                this.syncStatus[key] = 'done';
                return 'updated';
            } catch (err) {
                console.warn(`[DataHub] Fetch optional dataset failed for ${key}:`, err.message || err);
                let cached = false;
                let fetched = '';
                try {
                    const depth = this._suppressPageNote || 0;
                    this._suppressPageNote = depth + 1;
                    try { cached = this._hasBody(await this._peek(key)); }
                    finally { this._suppressPageNote = depth; }
                } catch (e) {}
                fetched = this._readFetchedDay(key);
                this._reportDataFailure(key, { cached: cached, fetched: fetched });
                if (homeSync && opts.onFailure) {
                    const message = String(err && err.message || '');
                    const reason = err?.name === 'AbortError' ? 'Request timed out'
                        : err?.name === 'QuotaExceededError' ? 'Device storage full'
                        : /^HTTP [1-5]\d\d$/.test(message) ? 'Source returned ' + message
                        : /Sheet|incomplete|JSON/.test(message) ? 'Invalid or incomplete report'
                        : typeof navigator !== 'undefined' && navigator.onLine === false ? 'Offline'
                        : 'Could not verify source';
                    opts.onFailure({ cached, fetched, reason });
                }
                if (skipVercelBody && cached) {
                    this.syncStatus[key] = 'done';
                    return 'unchanged';
                }
                this.syncStatus[key] = 'error';
                return false;
            } finally {
                delete this.syncPromises[key];
            }
        })();

        const pending = this.syncPromises[key];
        let result;
        try {
            result = await pending;
        } catch (e) {
            result = false;
        }
        if (!homeSync && (result === 'updated' || result === 'unchanged')) this.stampUpdated();
        return result;
    }

    beginManualSync() {
        this._manualSyncDepth = (this._manualSyncDepth || 0) + 1;
    }

    endManualSync() {
        this._manualSyncDepth = Math.max(0, (this._manualSyncDepth || 0) - 1);
        if (this._manualSyncDepth === 0 && this._autoSyncStarted) this._armAutoSync();
    }

    _istParts(date) {
        const d = date || new Date();
        let hour = 0;
        let minute = 0;
        let year = d.getUTCFullYear();
        let month = d.getUTCMonth() + 1;
        let day = d.getUTCDate();
        try {
            const fmt = new Intl.DateTimeFormat('en-GB', {
                timeZone: 'Asia/Kolkata',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hourCycle: 'h23'
            });
            const map = {};
            fmt.formatToParts(d).forEach((part) => { map[part.type] = part.value; });
            hour = Number(map.hour);
            minute = Number(map.minute);
            year = Number(map.year);
            month = Number(map.month);
            day = Number(map.day);
        } catch (e) {
            const shifted = new Date(d.getTime() + (330 + d.getTimezoneOffset()) * 60000);
            hour = shifted.getUTCHours();
            minute = shifted.getUTCMinutes();
            year = shifted.getUTCFullYear();
            month = shifted.getUTCMonth() + 1;
            day = shifted.getUTCDate();
        }
        if (hour === 24) hour = 0;
        return { year, month, day, hour, minute };
    }

    // 09:00 inclusive through 19:59 IST. 20:00 is the close.
    isOfficeHours(date) {
        const c = this._istParts(date || new Date());
        const mins = c.hour * 60 + c.minute;
        return mins >= this.officeOpenMin && mins < this.officeCloseMin;
    }

    formatUpdatedHm(date) {
        const c = this._istParts(date || new Date());
        return String(c.hour).padStart(2, '0') + ':' + String(c.minute).padStart(2, '0');
    }

    msUntilOfficeOpen(date) {
        const d = date || new Date();
        const c = this._istParts(d);
        const mins = c.hour * 60 + c.minute;
        const addDays = mins >= this.officeCloseMin ? 1 : 0;
        const targetUtc = Date.UTC(c.year, c.month - 1, c.day + addDays, 9, 0, 0) - (5.5 * 60 * 60 * 1000);
        const wait = targetUtc - d.getTime();
        return wait > 0 ? wait : 60 * 1000;
    }

    // null = paused (hidden or offline), no timer. 0 = poll now.
    nextPollDelayMs(state) {
        const s = state || {};
        if (s.hidden || s.onLine === false) return null;
        if (s.manual || s.busy) return 20000;
        const now = s.now || new Date();
        if (!this.isOfficeHours(now)) return this.msUntilOfficeOpen(now);
        const last = s.lastAt || 0;
        if (!last) return 0;
        const elapsed = now.getTime() - last;
        if (elapsed >= this.autoSyncIntervalMs) return 0;
        return this.autoSyncIntervalMs - elapsed;
    }

    shouldAutoPoll(state) {
        return this.nextPollDelayMs(state) === 0;
    }

    _autoSyncState() {
        return {
            now: new Date(),
            hidden: typeof document !== 'undefined' && !!document.hidden,
            onLine: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
            manual: (this._manualSyncDepth || 0) > 0,
            busy: !!this._autoSyncRunning,
            lastAt: this._lastAutoSyncAt || 0
        };
    }

    stampUpdated(when) {
        const t = when instanceof Date ? when : new Date();
        this._updatedAt = t;
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('mzo_autosync_at', String(t.getTime()));
            }
        } catch (e) {}
        this._renderUpdatedBadge(t);
    }

    _renderStoredBadge() {
        let raw = '';
        try { raw = localStorage.getItem('mzo_autosync_at') || ''; } catch (e) {}
        const n = Number(raw);
        if (!n) return;
        this._renderUpdatedBadge(new Date(n));
    }

    _renderUpdatedBadge(when) {
        if (typeof document === 'undefined' || !document.getElementById || !document.body) return;
        let el = document.getElementById('mzo-autosync-badge');
        if (!el) {
            el = document.createElement('div');
            el.id = 'mzo-autosync-badge';
            el.setAttribute('aria-live', 'polite');
            el.style.cssText = [
                'position:fixed',
                'left:50%',
                'bottom:calc(14px + env(safe-area-inset-bottom, 0px))',
                'transform:translateX(-50%)',
                'z-index:40',
                'pointer-events:none',
                'font:600 11px/1.2 system-ui,sans-serif',
                'letter-spacing:0.01em',
                'color:#f8fafc',
                'background:rgba(15,23,42,0.78)',
                'border:1px solid rgba(255,255,255,0.16)',
                'border-radius:999px',
                'padding:4px 10px',
                'box-shadow:0 1px 2px rgba(0,0,0,0.18)'
            ].join(';');
            document.body.appendChild(el);
        }
        const label = 'Updated ' + this.formatUpdatedHm(when);
        el.textContent = label;
        el.setAttribute('aria-label', label);
    }

    _userIsEditing() {
        if (typeof document === 'undefined') return false;
        const el = document.activeElement;
        if (!el || el === document.body || el === document.documentElement) return false;
        const tag = el.tagName;
        if (tag === 'TEXTAREA' || el.isContentEditable) {
            return String(el.value || el.textContent || '').trim().length > 0;
        }
        if (tag === 'INPUT') {
            const type = String(el.type || 'text').toLowerCase();
            if (/^(button|submit|reset|checkbox|radio|file|hidden|image)$/.test(type)) return false;
            return String(el.value || '').trim().length > 0;
        }
        return false;
    }

    _canReloadNow() {
        if (typeof document === 'undefined') return false;
        const detail = document.getElementById && document.getElementById('detailPage');
        if (detail && detail.classList && detail.classList.contains('active')) return false;
        return !this._userIsEditing();
    }

    _reloadForUpdates(keys) {
        if (typeof window === 'undefined' || !window.location) return;
        const list = keys || [];
        const versions = list.map((k) => k + '=' + this._readStoredVersion(k)).join('&');
        try {
            if (typeof sessionStorage !== 'undefined') {
                if (sessionStorage.getItem('mzo_autosync_reload') === versions) return;
                sessionStorage.setItem('mzo_autosync_reload', versions);
            }
        } catch (e) {}
        this._pendingViewRefresh = false;
        window.location.reload();
    }

    _refreshOpenPage(keys) {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        const list = (keys || []).slice();
        let prevented = false;
        try {
            const ev = new CustomEvent('mzo-hub-updated', { cancelable: true, detail: { keys: list } });
            window.dispatchEvent(ev);
            prevented = ev.defaultPrevented;
        } catch (e) {}
        if (prevented) return;
        this._pendingKeys = list;
        this._pendingViewRefresh = true;
        if (!this._canReloadNow()) return;
        this._reloadForUpdates(list);
    }

    _watchShell() {
        if (this._shellWatch || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
        const detail = document.getElementById && document.getElementById('detailPage');
        if (!detail) return;
        this._shellWatch = new MutationObserver(() => {
            if (this._pendingViewRefresh && this._canReloadNow()) {
                this._reloadForUpdates(this._pendingKeys || []);
            }
        });
        this._shellWatch.observe(detail, { attributes: true, attributeFilter: ['class'] });
    }

    async runAutoSync() {
        if (this._autoSyncRunning) return;
        if ((this._manualSyncDepth || 0) > 0) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!this.isOfficeHours(new Date())) return;
        const keys = Object.keys(this.pageDatasets || {});
        if (!keys.length) return;
        this._autoSyncRunning = true;
        const updated = [];
        try {
            let versions = {};
            let csvUrls = {};
            let catalogOk = false;
            try {
                const catRes = await this._fetchWithTimeout(
                    HUB_VERSIONS_URL,
                    { credentials: 'same-origin', cache: 'no-store' },
                    12000
                );
                if (catRes && catRes.status === 401) return;
                if (catRes && catRes.ok) {
                    const cat = await catRes.json();
                    versions = (cat && cat.versions) || {};
                    csvUrls = (cat && cat.csvUrls) || {};
                    catalogOk = true;
                }
            } catch (e) {}
            if (!catalogOk && typeof navigator !== 'undefined' && navigator.onLine === false) return;
            for (let i = 0; i < keys.length; i++) {
                if ((this._manualSyncDepth || 0) > 0) break;
                if (typeof document !== 'undefined' && document.hidden) break;
                if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
                const key = keys[i];
                if (!this._knownDatasetKeys[key]) continue;
                const dataset = DATASETS.find((d) => d.key === key);
                const rawCat = String(versions[key] || '').trim();
                const loaded = this.pageDatasets[key] === 'load';
                // A home-page date peek has no body to refresh unless the catalog
                // version actually changed. A loaded report with no version API
                // (Pending Master Card, Loss, …) still downloads and checksums.
                if (!loaded && !rawCat) continue;
                if (!loaded && rawCat) {
                    const remote = this._usableVersion(rawCat.indexOf(':') === 1 ? rawCat : 'v:' + rawCat);
                    const local = this._usableVersion(this._readStoredVersion(key));
                    if (remote && local && this._versionsMatch(local, remote)) continue;
                }
                const catVer = this.autoSyncCatalogVersion(dataset, rawCat, loaded);
                try {
                    const result = await this.retryDataset(key, {
                        forceCheck: true,
                        skipVercelBody: true,
                        allowLazyBody: loaded,
                        contentCheck: loaded,
                        homeSync: false,
                        catalogVer: catVer,
                        catalogCsvUrl: String(csvUrls[key] || '').trim()
                    });
                    if (result === 'updated') updated.push(key);
                } catch (e) {}
            }
            this.stampUpdated();
            if (updated.length) this._refreshOpenPage(updated);
            else if (this._pendingViewRefresh && this._canReloadNow()) {
                this._reloadForUpdates(this._pendingKeys || []);
            }
        } finally {
            this._autoSyncRunning = false;
        }
    }

    _armAutoSync() {
        if (this._autoTimer) clearTimeout(this._autoTimer);
        this._autoTimer = null;
        if (typeof document === 'undefined' || document.hidden) return;
        const delay = this.nextPollDelayMs(this._autoSyncState());
        if (delay == null) return;
        let wait = delay;
        if (delay === 0) wait = 1000 + Math.floor(Math.random() * 3000);
        else if (delay >= 60 * 1000 && delay <= this.autoSyncIntervalMs) {
            wait = delay + Math.floor(Math.random() * this.autoSyncJitterMs);
        }
        this._autoTimer = setTimeout(() => { this._onAutoSyncTimer(); }, Math.max(0, wait));
    }

    async _onAutoSyncTimer() {
        this._autoTimer = null;
        try {
            if (this.shouldAutoPoll(this._autoSyncState())) {
                this._lastAutoSyncAt = Date.now();
                await this.runAutoSync();
            }
        } catch (e) {}
        this._armAutoSync();
    }

    startAutoSync() {
        if (this._autoSyncStarted) return;
        if (typeof document === 'undefined') return;
        this._autoSyncStarted = true;
        this._lastAutoSyncAt = Date.now();
        const boot = () => {
            this._renderStoredBadge();
            this._watchShell();
            this._armAutoSync();
            document.addEventListener('visibilitychange', () => this._armAutoSync());
            window.addEventListener('online', () => this._armAutoSync());
            window.addEventListener('offline', () => this._armAutoSync());
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
        else boot();
    }
}

const mzoDataHub = new DataHub();
window.mzoDataHub = mzoDataHub;

// Concurrent callers share one run so retries cannot overwrite its failure list.
let activeSync;
function syncAllData(progressCallback, opts) {
    if (!activeSync) {
        activeSync = Promise.resolve().then(() => runDatasetSync(progressCallback, opts))
            .finally(() => { activeSync = null; });
    }
    return activeSync;
}

async function runDatasetSync(progressCallback, opts) {
    if (mzoDataHub && typeof mzoDataHub.beginManualSync === 'function') mzoDataHub.beginManualSync();
    try {
    opts = opts || {};
    const previous = mzoDataHub.lastSyncStats;
    const retry = opts.retryFailed && previous.checked === previous.total && previous.day === new Date().toDateString() && previous.failures?.length;
    const day = new Date().toDateString();
    const retryKeys = new Set((previous.failures || []).map(item => item.key));
    const syncDatasets = DATASETS.filter(d => retry ? retryKeys.has(d.key) : opts.includeLazy || !d.lazySync);
    const failures = [];
    let checked = 0, updated = 0, current = 0, deferred = 0;
    try {
        localStorage.setItem('mzo_last_sync_attempt', new Date().toISOString());
        localStorage.setItem('mzo_sync_pending', '1');
    } catch (e) {}
    const total = syncDatasets.length;
    const BATCH_SIZE = 6;
    const inFlight = new Set();
    const snapshot = () => ({
        day, checked, updated, current, deferred, total, failures,
        failed: failures.length, failedLabels: failures.map(item => item.label)
    });
    mzoDataHub.lastSyncStats = snapshot();

    let catalogVersions = {};
    let catalogCsvUrls = {};
    try {
        const catRes = await mzoDataHub._fetchWithTimeout(
            HUB_VERSIONS_URL,
            { credentials: 'same-origin', cache: 'no-store' },
            12000
        );
        if (catRes && catRes.ok) {
            const cat = await catRes.json();
            catalogVersions = (cat && cat.versions) || {};
            catalogCsvUrls = (cat && cat.csvUrls) || {};
        }
    } catch (e) {}

    try {
        const queue = [...syncDatasets];
        const workers = [];

        const summary = () =>
            'Checked ' + checked + ' / ' + total + ' · Updated ' + updated;

        const updateProgress = (label) => {
            if (!progressCallback) return;
            const active = [...inFlight].slice(0, 3).join(', ');
            const detail = active
                ? summary() + ' · still: ' + active
                : label;
            progressCallback(checked, total, detail);
        };

        const executeWorker = async () => {
            while (queue.length > 0) {
                const dataset = queue.shift();
                if (!dataset) break;

                inFlight.add(dataset.label);
                updateProgress('Checking ' + dataset.label + '…');
                let result = false, failure;
                try {
                    result = await mzoDataHub.retryDataset(dataset.key, {
                        forceCheck: true,
                        skipVercelBody: true,
                        homeSync: true,
                        onFailure: detail => { failure = detail; },
                        catalogVer: catalogVersions[dataset.key] || '',
                        catalogCsvUrl: catalogCsvUrls[dataset.key] || ''
                    });
                } catch (e) {
                    result = false;
                }
                checked++;
                inFlight.delete(dataset.label);
                if (failure || !result) {
                    failures.push({ key: dataset.key, label: dataset.label,
                        ...(failure || { cached: false, reason: 'Check interrupted' }) });
                } else if (result === 'updated') updated++;
                else if (result === 'deferred') deferred++;
                else current++;
                mzoDataHub.lastSyncStats = snapshot();
                updateProgress(summary());
            }
        };

        for (let i = 0; i < Math.min(BATCH_SIZE, queue.length); i++) {
            workers.push(executeWorker());
        }

        await Promise.all(workers);

        const allDone = checked === total && total > 0 && !failures.length;
        if (progressCallback) progressCallback(checked, total,
            allDone ? 'Check complete' : failures.length + ' reports could not be verified');
        if (allDone && day === new Date().toDateString()) {
            mzoDataHub.markSyncComplete();
            try {
                localStorage.setItem('mzo_last_sync_success', new Date().toISOString());
                localStorage.removeItem('mzo_sync_pending');
            } catch (e) {}
            mzoDataHub.stampUpdated();
        }
        return allDone && day === new Date().toDateString();

    } catch (error) {
        console.error("Error during data sync:", error);
        if (progressCallback) {
            progressCallback(checked, total, "Sync encountered a critical error.");
        }
        return false;
    }
    } finally {
        if (mzoDataHub && typeof mzoDataHub.endManualSync === 'function') mzoDataHub.endManualSync();
    }
}

// Function checking if sync is needed
function isSyncNeeded() {
    try {
        return !!localStorage.getItem('mzo_sync_pending') || localStorage.getItem('mzoDataSynced') !== 'true';
    } catch (e) {
        return true;
    }
}

window.syncAllData = syncAllData;
window.isSyncNeeded = isSyncNeeded;
window.MZO_DATASETS = DATASETS;

if (typeof document !== 'undefined') {
    mzoDataHub.startAutoSync();
}
