/* Home KPI Inline Sparklines + Interactive Chart.js Trend Modal */
(function (root) {
  'use strict';

  var ENDPOINTS = {
    nsc30: { url: '/api/nsc/trend', title: 'Pending NSC', better: 'low' },
    mc90: { url: '/api/trend/pending_mc', title: 'Pending Master Card', better: 'low' },
    def10: { url: '/api/trend/defective', title: 'Defective Meters', better: 'low' },
    cmo: { url: '/api/trend/cmo', title: 'CMO Grievances Pending', better: 'low' },
    docket: { url: '/api/trend/docket', title: 'Docket Calls Pending', better: 'low' },
    capex: { url: '/api/trend/capex', title: 'Advance to Vendor', better: 'low', moneyCr: true }
  };

  var REGION_ALIASES = {
    'malda': 'Malda', 'malda region': 'Malda',
    'raiganj': 'Raiganj', 'uttar dinajpur': 'Raiganj', 'uttar dinajpur region': 'Raiganj', 'u/dinajpur': 'Raiganj', 'ud': 'Raiganj',
    'balurghat': 'Balurghat', 'dakshin dinajpur': 'Balurghat', 'dakshin dinajpur region': 'Balurghat', 'd/dinajpur': 'Balurghat', 'dd': 'Balurghat'
  };

  var cache = Object.create(null);
  var chartJsPromise = null;
  var chartInst = null;
  var modalState = { key: '', title: '', unitLabel: '', pts: [], better: 'low', range: '30' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtInt(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-IN');
  }

  function fmtShortDay(iso) {
    var p = String(iso || '').split('-');
    if (p.length !== 3) return iso || '';
    var m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return Number(p[2]) + ' ' + (m[Number(p[1]) - 1] || p[1]);
  }

  function normName(raw) {
    return String(raw || '').trim().replace(/\s+(region|division|ccc)$/i, '').replace(/\s+/g, ' ').toLowerCase();
  }

  function ensureStyles() {
    if (document.getElementById('mzoHomeTrendStyle')) return;
    var st = document.createElement('style');
    st.id = 'mzoHomeTrendStyle';
    st.textContent =
      '.ds-trend-row{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:6px;padding-top:5px;border-top:1px dashed rgba(148,163,184,.2);width:100%}' +
      '.ds-trend-btn{display:inline-flex;align-items:center;gap:6px;padding:2px 6px;border-radius:7px;border:1px solid rgba(148,163,184,.25);background:rgba(148,163,184,.08);color:inherit;font:inherit;font-size:10.5px;font-weight:700;cursor:pointer;line-height:1.2;transition:border-color .15s,background .15s;width:100%;justify-content:space-between}' +
      '.ds-trend-btn:hover{border-color:#3b82f6;background:rgba(59,130,246,.14)}' +
      '.ds-trend-spark{display:block;width:58px;height:18px;overflow:visible;flex-shrink:0}' +
      '.ds-trend-delta{font-variant-numeric:tabular-nums;white-space:nowrap}' +
      '.ds-trend-good{color:#10b981}.ds-trend-bad{color:#ef4444}.ds-trend-flat{color:#94a3b8}' +
      '#mzoHomeTrendModal{position:fixed;inset:0;z-index:2147482000;background:rgba(15,23,42,.65);display:none;align-items:center;justify-content:center;padding:14px;font-family:Inter,system-ui,-apple-system,sans-serif}' +
      '#mzoHomeTrendModal.open{display:flex}' +
      '.mht-box{width:100%;max-width:660px;max-height:88vh;background:var(--mzo-surface,#1e293b);color:var(--mzo-text,#f1f5f9);border:1px solid var(--mzo-line,#334155);border-radius:12px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 18px 46px rgba(0,0,0,.4)}' +
      'body.light-theme .mht-box{background:#ffffff;color:#0f172a;border-color:#cbd5e1}' +
      '.mht-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;background:rgba(15,23,42,.22);border-bottom:1px solid rgba(148,163,184,.2)}' +
      'body.light-theme .mht-hd{background:#f8fafc;border-bottom-color:#e2e8f0}' +
      '.mht-close{border:1px solid rgba(148,163,184,.35);background:transparent;color:inherit;border-radius:7px;padding:3px 9px;font-size:16px;cursor:pointer;line-height:1.2}' +
      '.mht-bd{padding:12px 14px;overflow-y:auto}' +
      '.mht-top{display:flex;align-items:baseline;flex-wrap:wrap;gap:8px;margin-bottom:8px}' +
      '.mht-big{font-size:1.35rem;font-weight:800;font-variant-numeric:tabular-nums}' +
      '.mht-badge{padding:2px 8px;border-radius:999px;font-size:.72rem;font-weight:700;font-variant-numeric:tabular-nums}' +
      '.mht-badge.good{background:rgba(16,185,129,.15);color:#10b981}.mht-badge.bad{background:rgba(239,68,68,.15);color:#ef4444}.mht-badge.flat{background:rgba(148,163,184,.16);color:#94a3b8}' +
      '.mht-seg{display:inline-flex;border:1px solid rgba(148,163,184,.3);border-radius:7px;overflow:hidden;margin-bottom:8px}' +
      '.mht-seg button{border:0;background:transparent;color:inherit;opacity:.75;padding:4px 9px;font-size:.72rem;font-weight:700;cursor:pointer}' +
      '.mht-seg button.active{background:#3b82f6;color:#fff;opacity:1}' +
      '.mht-chart{position:relative;height:215px;width:100%;margin-bottom:10px}' +
      '.mht-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-bottom:8px}' +
      '.mht-stat{background:rgba(148,163,184,.08);border:1px solid rgba(148,163,184,.2);border-radius:8px;padding:6px 8px}' +
      '.mht-stat-l{font-size:.64rem;text-transform:uppercase;letter-spacing:.04em;opacity:.7;font-weight:700}' +
      '.mht-stat-v{font-size:.9rem;font-weight:800;font-variant-numeric:tabular-nums;margin-top:2px}' +
      '.mht-tbl{width:100%;border-collapse:collapse;font-size:.78rem;margin-top:6px}' +
      '.mht-tbl th,.mht-tbl td{padding:5px 8px;border-bottom:1px solid rgba(148,163,184,.18);text-align:left}' +
      '.mht-tbl th.num,.mht-tbl td.num{text-align:right;font-variant-numeric:tabular-nums}' +
      '@media (max-width:600px){.mht-stats{grid-template-columns:repeat(2,minmax(0,1fr))}}';
    (document.head || document.documentElement).appendChild(st);
  }

  function fetchTrend(key) {
    var cfg = ENDPOINTS[key];
    if (!cfg) return Promise.resolve(null);
    if (cache[key]) return cache[key];
    cache[key] = fetch(cfg.url, { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
    return cache[key];
  }

  function lookupSeries(payload, unit) {
    if (!payload || !Array.isArray(payload.days) || !payload.days.length) return [];
    var level = (unit && unit.level) || 'zone';
    var name = (unit && unit.name) || '';
    var ser = null;
    if (level === 'zone') {
      ser = payload.zone || null;
    } else {
      var bucket = payload[level];
      if (bucket) {
        if (bucket[name]) ser = bucket[name];
        else {
          var nk = normName(name);
          if (level === 'region' && REGION_ALIASES[nk] && bucket[REGION_ALIASES[nk]]) {
            ser = bucket[REGION_ALIASES[nk]];
          } else {
            var keys = Object.keys(bucket);
            for (var i = 0; i < keys.length; i++) {
              if (normName(keys[i]) === nk) { ser = bucket[keys[i]]; break; }
            }
          }
        }
      }
    }
    if (!ser || !Array.isArray(ser.total)) return [];
    var pts = [];
    for (var j = 0; j < payload.days.length; j++) {
      var v = ser.total[j];
      if (v == null || isNaN(v)) continue;
      pts.push({ date: payload.days[j], val: Number(v) });
    }
    return pts;
  }

  function sparkSvg(pts, color) {
    var w = 58, h = 18, pad = 2;
    if (pts.length < 2) {
      return '<svg class="ds-trend-spark" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
        '<line x1="' + pad + '" y1="' + (h / 2) + '" x2="' + (w - pad) + '" y2="' + (h / 2) + '" stroke="' + color + '" stroke-width="1.3" stroke-dasharray="2,2" opacity="0.6"></line>' +
        '<circle cx="' + (w - pad - 2) + '" cy="' + (h / 2) + '" r="2.2" fill="' + color + '"></circle></svg>';
    }
    var vals = pts.slice(-18).map(function (p) { return p.val; });
    var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals), span = max - min || 1;
    var coords = vals.map(function (v, idx) {
      return [
        (pad + (idx / (vals.length - 1)) * (w - pad * 2)).toFixed(1),
        (h - pad - ((v - min) / span) * (h - pad * 2)).toFixed(1)
      ];
    });
    var linePath = 'M' + coords.map(function (p) { return p[0] + ',' + p[1]; }).join(' L');
    var areaPath = linePath + ' L' + (w - pad).toFixed(1) + ',' + (h - pad).toFixed(1) + ' L' + pad.toFixed(1) + ',' + (h - pad).toFixed(1) + ' Z';
    var last = coords[coords.length - 1];
    return '<svg class="ds-trend-spark" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
      '<path d="' + areaPath + '" fill="' + color + '" fill-opacity="0.16"></path>' +
      '<path d="' + linePath + '" fill="none" stroke="' + color + '" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></path>' +
      '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="2" fill="' + color + '"></circle></svg>';
  }

  function ensureChartJs() {
    if (root.Chart) return Promise.resolve(root.Chart);
    if (!chartJsPromise) {
      chartJsPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.3/dist/chart.umd.min.js';
        s.onload = function () { resolve(root.Chart); };
        s.onerror = function () { reject(new Error('Chart.js load failed')); };
        document.head.appendChild(s);
      });
    }
    return chartJsPromise;
  }

  function ensureModal() {
    var m = document.getElementById('mzoHomeTrendModal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'mzoHomeTrendModal';
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.innerHTML =
      '<div class="mht-box">' +
      '<div class="mht-hd"><strong id="mhtTitle">Trend</strong><button type="button" class="mht-close" id="mhtClose" aria-label="Close">&times;</button></div>' +
      '<div class="mht-bd" id="mhtBody"></div>' +
      '</div>';
    m.addEventListener('click', function (ev) { if (ev.target === m) m.classList.remove('open'); });
    m.querySelector('#mhtClose').addEventListener('click', function () { m.classList.remove('open'); });
    document.body.appendChild(m);
    return m;
  }

  function renderModal() {
    var m = ensureModal();
    var allPts = modalState.pts || [];
    document.getElementById('mhtTitle').textContent = modalState.title + ' · ' + modalState.unitLabel;
    var body = document.getElementById('mhtBody');
    if (!allPts.length) {
      body.innerHTML = '<p style="opacity:.7;font-size:.85rem;">No daily snapshots recorded yet.</p>';
      m.classList.add('open');
      return;
    }
    var pts = allPts;
    if (modalState.range !== 'all') {
      var daysBack = Number(modalState.range) || 30;
      var cut = new Date();
      cut.setDate(cut.getDate() - daysBack);
      var cutIso = cut.toISOString().slice(0, 10);
      var filtered = allPts.filter(function (p) { return p.date >= cutIso; });
      if (filtered.length) pts = filtered;
    }
    var vals = pts.map(function (p) { return p.val; });
    var cur = vals[vals.length - 1];
    var prev = vals.length >= 2 ? vals[vals.length - 2] : cur;
    var dayDiff = cur - prev;
    var perDiff = cur - vals[0];
    var hi = Math.max.apply(null, vals), lo = Math.min.apply(null, vals);
    var avg = vals.reduce(function (s, v) { return s + v; }, 0) / vals.length;
    var good = modalState.better === 'low' ? (dayDiff <= 0) : (dayDiff >= 0);
    var tone = vals.length < 2 || dayDiff === 0 ? 'flat' : (good ? 'good' : 'bad');
    var stroke = tone === 'good' ? '#10b981' : (tone === 'bad' ? '#ef4444' : '#3b82f6');
    var fmtV = function (v) { return modalState.moneyCr ? ('₹' + Number(v || 0).toFixed(2) + ' Cr') : fmtInt(v); };
    var fmtD = function (d) { return modalState.moneyCr ? ((d > 0 ? '+' : '') + Number(d || 0).toFixed(2) + ' Cr') : ((d > 0 ? '+' : '') + fmtInt(d)); };

    body.innerHTML =
      '<div class="mht-top">' +
      '<span class="mht-big">' + fmtV(cur) + '</span>' +
      '<span class="mht-badge ' + tone + '">' + (vals.length >= 2 ? fmtD(dayDiff) + ' vs prev' : '1st snapshot') + '</span>' +
      '<span style="font-size:.76rem;opacity:.7;">' + pts.length + ' day' + (pts.length === 1 ? '' : 's') + '</span>' +
      '</div>' +
      '<div class="mht-seg" id="mhtRangeSeg">' +
      ['7', '14', '30', '90', 'all'].map(function (r) {
        return '<button type="button" data-r="' + r + '" class="' + (modalState.range === r ? 'active' : '') + '">' + (r === 'all' ? 'All' : r + 'D') + '</button>';
      }).join('') +
      '</div>' +
      '<div class="mht-chart"><canvas id="mhtCanvas"></canvas></div>' +
      '<div class="mht-stats">' +
      '<div class="mht-stat"><div class="mht-stat-l">Period Change</div><div class="mht-stat-v">' + (vals.length >= 2 ? fmtD(perDiff) : '—') + '</div></div>' +
      '<div class="mht-stat"><div class="mht-stat-l">High</div><div class="mht-stat-v">' + fmtV(hi) + '</div></div>' +
      '<div class="mht-stat"><div class="mht-stat-l">Low</div><div class="mht-stat-v">' + fmtV(lo) + '</div></div>' +
      '<div class="mht-stat"><div class="mht-stat-l">Average</div><div class="mht-stat-v">' + fmtV(avg) + '</div></div>' +
      '</div>' +
      '<details><summary style="cursor:pointer;font-size:.76rem;font-weight:700;opacity:.75;">Day-by-day history (' + pts.length + ')</summary>' +
      '<table class="mht-tbl"><thead><tr><th>Date</th><th class="num">' + (modalState.moneyCr ? 'Balance (Cr)' : 'Total') + '</th></tr></thead><tbody>' +
      pts.slice().reverse().map(function (p) {
        return '<tr><td><strong>' + esc(p.date) + '</strong></td><td class="num">' + fmtV(p.val) + '</td></tr>';
      }).join('') +
      '</tbody></table></details>';

    body.querySelectorAll('#mhtRangeSeg button').forEach(function (b) {
      b.addEventListener('click', function () { modalState.range = b.getAttribute('data-r'); renderModal(); });
    });

    m.classList.add('open');
    ensureChartJs().then(function (Chart) {
      var canvas = document.getElementById('mhtCanvas');
      if (!canvas) return;
      if (chartInst) { chartInst.destroy(); chartInst = null; }
      var ctx = canvas.getContext('2d');
      var grad = ctx.createLinearGradient(0, 0, 0, 215);
      grad.addColorStop(0, stroke + '44');
      grad.addColorStop(1, stroke + '02');
      var isLight = document.body.classList.contains('light-theme');
      chartInst = new Chart(ctx, {
        type: 'line',
        data: {
          labels: pts.map(function (p) { return fmtShortDay(p.date); }),
          datasets: [{
            label: modalState.title,
            data: vals,
            borderColor: stroke,
            backgroundColor: grad,
            borderWidth: 2.2,
            fill: true,
            tension: 0.28,
            pointRadius: pts.length <= 15 ? 3.5 : 2,
            pointHoverRadius: 5,
            pointBackgroundColor: stroke
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { display: false } },
          scales: {
            x: { grid: { display: false }, ticks: { color: isLight ? '#475569' : '#94a3b8', font: { size: 11 } } },
            y: {
              grid: { color: isLight ? 'rgba(15,23,42,.08)' : 'rgba(148,163,184,.14)' },
              suggestedMin: Math.max(0, Math.floor(lo * 0.9)),
              suggestedMax: Math.ceil(hi * 1.1 + 1),
              ticks: { color: isLight ? '#475569' : '#94a3b8', font: { size: 11 }, precision: modalState.moneyCr ? 2 : 0, callback: function (v) { return modalState.moneyCr ? ((+Number(v).toFixed(2)) + ' Cr') : fmtInt(v); } }
            }
          }
        }
      });
    }).catch(function () {});
  }

  function attach(gridEl, unit) {
    if (!gridEl) return;
    ensureStyles();
    var unitLabel = (unit && unit.level === 'zone')
      ? ((root.MzoScope && typeof root.MzoScope.getZoneLabel === 'function') ? root.MzoScope.getZoneLabel() : 'Malda Zone')
      : ((unit && unit.name) || 'Office');

    Object.keys(ENDPOINTS).forEach(function (key) {
      var card = gridEl.querySelector('.ds-card[data-ds-key="' + key + '"]');
      if (!card || card.classList.contains('is-skeleton') || card.classList.contains('is-missing')) return;
      fetchTrend(key).then(function (payload) {
        if (!payload || !card.isConnected) return;
        var pts = lookupSeries(payload, unit);
        if (!pts.length) return;
        var existing = card.querySelector('.ds-trend-row');
        if (existing) existing.remove();
        var cfg = ENDPOINTS[key];
        var last = pts[pts.length - 1].val;
        var prev = pts.length >= 2 ? pts[pts.length - 2].val : null;
        var diff = prev != null ? (last - prev) : 0;
        var good = cfg.better === 'low' ? (diff < 0) : (diff > 0);
        var bad = cfg.better === 'low' ? (diff > 0) : (diff < 0);
        var cls = prev == null || diff === 0 ? 'ds-trend-flat' : (good ? 'ds-trend-good' : (bad ? 'ds-trend-bad' : 'ds-trend-flat'));
        var col = cls === 'ds-trend-good' ? '#10b981' : (cls === 'ds-trend-bad' ? '#ef4444' : '#60a5fa');
        var dTxt = prev == null ? (pts.length + 'd') : (cfg.moneyCr
          ? (diff < 0 ? ('▼ ' + Math.abs(diff).toFixed(2) + ' Cr') : (diff > 0 ? ('▲ +' + diff.toFixed(2) + ' Cr') : '— 0'))
          : (diff < 0 ? ('▼ ' + fmtInt(Math.abs(diff))) : (diff > 0 ? ('▲ +' + fmtInt(diff)) : '— 0')));

        var row = document.createElement('div');
        row.className = 'ds-trend-row';
        var btn = document.createElement('span');
        btn.className = 'ds-trend-btn';
        btn.setAttribute('role', 'button');
        btn.setAttribute('tabindex', '0');
        btn.title = 'Click for ' + cfg.title + ' daily trend chart (' + pts.length + 'd)';
        btn.innerHTML = sparkSvg(pts, col) + '<span class="ds-trend-delta ' + cls + '">' + esc(dTxt) + '</span>';
        var openChart = function (ev) {
          ev.stopPropagation();
          ev.preventDefault();
          modalState = { key: key, title: cfg.title, unitLabel: unitLabel, pts: pts, better: cfg.better, moneyCr: !!cfg.moneyCr, range: '30' };
          renderModal();
        };
        btn.addEventListener('click', openChart);
        btn.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') openChart(ev);
        });
        row.appendChild(btn);
        card.appendChild(row);
      });
    });
  }

  root.MzoHomeTrends = { attach: attach };
})(typeof window !== 'undefined' ? window : this);
