/* mzo_trend_spark.js — Shared Trading-App Inline Sparklines & Trend Detail Modal */
(function (global) {
  'use strict';

  const REGION_ALIASES = {
    'malda': 'Malda', 'malda region': 'Malda',
    'raiganj': 'Raiganj', 'uttar dinajpur': 'Raiganj', 'u/dinajpur': 'Raiganj', 'u/d': 'Raiganj', 'ud': 'Raiganj', 'uttar dinajpur region': 'Raiganj', 'u/dinajpur region': 'Raiganj',
    'balurghat': 'Balurghat', 'dakshin dinajpur': 'Balurghat', 'd/dinajpur': 'Balurghat', 'd/d': 'Balurghat', 'dd': 'Balurghat', 'dakshin dinajpur region': 'Balurghat', 'd/dinajpur region': 'Balurghat'
  };

  const stateByDataset = Object.create(null);
  let activeModal = null;
  let chartInst = null;
  let activeRange = '90';
  let showSecondary = false;
  let injected = false;

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function normName(raw) {
    return String(raw || '')
      .trim()
      .replace(/\s+(region|division|ccc|divisioin)$/i, '')
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  function fmtDateShort(iso) {
    if (!iso || iso === 'Live') return iso || '';
    const p = String(iso).split('-');
    if (p.length !== 3) return iso;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return Number(p[2]) + ' ' + (months[Number(p[1]) - 1] || p[1]) + ' ' + p[0].slice(2);
  }

  function ensureAssets() {
    if (injected || typeof document === 'undefined') return;
    injected = true;

    const style = document.createElement('style');
    style.id = 'mzoTrendSparkCss';
    style.textContent = `
      .mzo-tp-pill {
        display:inline-flex; align-items:center; gap:6px;
        padding:2px 8px 2px 6px; border-radius:999px;
        border:1px solid rgba(148,163,184,0.28);
        background:rgba(148,163,184,0.08);
        color:inherit; font-size:0.72rem; line-height:1;
        cursor:pointer; white-space:nowrap; font-variant-numeric:tabular-nums;
        transition:border-color 0.15s, background 0.15s;
      }
      .mzo-tp-pill:hover { border-color:#3b82f6; background:rgba(59,130,246,0.14); }
      .mzo-tp-spark { display:block; width:50px; height:17px; overflow:visible; }
      .mzo-tp-delta { font-weight:600; font-size:0.7rem; }
      .mzo-tp-good { color:#10b981; }
      .mzo-tp-bad { color:#ef4444; }
      .mzo-tp-flat { color:#94a3b8; }
      .mzo-tp-backdrop {
        position:fixed; inset:0; z-index:10050;
        background:rgba(2,6,23,0.68); backdrop-filter:blur(4px);
        display:none; align-items:center; justify-content:center; padding:14px;
      }
      .mzo-tp-backdrop.open { display:flex; }
      .mzo-tp-dialog {
        width:100%; max-width:660px; max-height:90vh; overflow:auto;
        border-radius:14px; padding:16px 18px;
        background:var(--mzo-surface, #0f172a);
        color:var(--mzo-text, #f1f5f9);
        border:1px solid var(--mzo-border, rgba(148,163,184,0.22));
        box-shadow:0 24px 60px rgba(0,0,0,0.45);
        font-family:Inter,system-ui,-apple-system,sans-serif;
      }
      html[data-mzo-theme="light"] .mzo-tp-dialog,
      html[data-bs-theme="light"] .mzo-tp-dialog {
        background:#ffffff; color:#0f172a; border-color:#e2e8f0;
      }
      .mzo-tp-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
      .mzo-tp-title-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .mzo-tp-title { margin:0; font-size:1.05rem; font-weight:700; }
      .mzo-tp-lvl {
        font-size:0.65rem; font-weight:700; text-transform:uppercase; letter-spacing:0.05em;
        padding:2px 7px; border-radius:999px; background:rgba(148,163,184,0.18); color:inherit;
      }
      .mzo-tp-close {
        border:0; background:transparent; color:inherit; opacity:0.7;
        font-size:1.35rem; line-height:1; cursor:pointer; padding:2px 6px;
      }
      .mzo-tp-close:hover { opacity:1; }
      .mzo-tp-ticker { display:flex; align-items:baseline; gap:10px; flex-wrap:wrap; margin-top:6px; }
      .mzo-tp-big { font-size:1.55rem; font-weight:800; font-variant-numeric:tabular-nums; }
      .mzo-tp-badge {
        display:inline-flex; align-items:center; padding:2px 9px; border-radius:999px;
        font-size:0.76rem; font-weight:600; font-variant-numeric:tabular-nums;
      }
      .mzo-tp-badge.mzo-tp-good { background:rgba(16,185,129,0.15); color:#10b981; }
      .mzo-tp-badge.mzo-tp-bad { background:rgba(239,68,68,0.15); color:#ef4444; }
      .mzo-tp-badge.mzo-tp-flat { background:rgba(148,163,184,0.16); color:#94a3b8; }
      .mzo-tp-sub { font-size:0.76rem; opacity:0.75; }
      .mzo-tp-controls {
        display:flex; align-items:center; justify-content:space-between;
        gap:8px; flex-wrap:wrap; margin:12px 0 8px;
      }
      .mzo-tp-ranges { display:inline-flex; border:1px solid rgba(148,163,184,0.28); border-radius:8px; overflow:hidden; }
      .mzo-tp-ranges button {
        border:0; background:transparent; color:inherit; padding:4px 10px;
        font-size:0.74rem; font-weight:600; cursor:pointer;
      }
      .mzo-tp-ranges button.active { background:#2563eb; color:#fff; }
      .mzo-tp-sec-toggle { display:inline-flex; align-items:center; gap:5px; font-size:0.75rem; opacity:0.85; cursor:pointer; }
      .mzo-tp-chart-wrap { position:relative; height:240px; width:100%; }
      .mzo-tp-stats {
        display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:8px; margin-top:12px;
      }
      @media (max-width:560px) {
        .mzo-tp-stats { grid-template-columns:repeat(2,minmax(0,1fr)); }
        .mzo-tp-spark { width:38px; height:15px; }
      }
      .mzo-tp-stat {
        border:1px solid rgba(148,163,184,0.22); border-radius:8px;
        padding:6px 8px; background:rgba(148,163,184,0.06);
      }
      .mzo-tp-stat-k { font-size:0.65rem; opacity:0.7; text-transform:uppercase; letter-spacing:0.04em; }
      .mzo-tp-stat-v { font-size:0.9rem; font-weight:700; font-variant-numeric:tabular-nums; }
      .mzo-tp-stat-s { font-size:0.65rem; opacity:0.7; }
      .mzo-tp-admin {
        margin-top:12px; padding-top:10px; border-top:1px solid rgba(148,163,184,0.2);
        display:none; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;
        font-size:0.76rem;
      }
      .mzo-tp-admin.show { display:flex; }
      .mzo-tp-admin select, .mzo-tp-admin button {
        font-size:0.74rem; padding:4px 8px; border-radius:6px;
        border:1px solid rgba(148,163,184,0.35); background:transparent; color:inherit;
      }
      .mzo-tp-admin button { border-color:#ef4444; color:#ef4444; cursor:pointer; }
      .mzo-tp-note { font-size:0.75rem; opacity:0.75; margin-top:8px; }
    `;
    document.head.appendChild(style);

    const wrap = document.createElement('div');
    wrap.className = 'mzo-tp-backdrop';
    wrap.id = 'mzoTrendBackdrop';
    wrap.innerHTML = `
      <div class="mzo-tp-dialog" role="dialog" aria-modal="true" aria-labelledby="mzoTpTitle">
        <div class="mzo-tp-head">
          <div>
            <div class="mzo-tp-title-row">
              <h5 class="mzo-tp-title" id="mzoTpTitle">Trend</h5>
              <span class="mzo-tp-lvl" id="mzoTpLvl"></span>
            </div>
            <div class="mzo-tp-ticker">
              <span class="mzo-tp-big" id="mzoTpCur">—</span>
              <span class="mzo-tp-badge mzo-tp-flat" id="mzoTpDelta"></span>
              <span class="mzo-tp-sub" id="mzoTpAvg"></span>
            </div>
          </div>
          <button type="button" class="mzo-tp-close" id="mzoTpClose" aria-label="Close">&times;</button>
        </div>
        <div class="mzo-tp-controls">
          <div class="mzo-tp-ranges" id="mzoTpRanges">
            <button type="button" data-r="14">14D</button>
            <button type="button" data-r="30">30D</button>
            <button type="button" data-r="90" class="active">90D</button>
            <button type="button" data-r="all">ALL</button>
          </div>
          <label class="mzo-tp-sec-toggle" id="mzoTpSecWrap">
            <input type="checkbox" id="mzoTpSecChk" />
            <span id="mzoTpSecLbl">Show aged</span>
          </label>
        </div>
        <div class="mzo-tp-chart-wrap"><canvas id="mzoTpCanvas"></canvas></div>
        <div class="mzo-tp-note" id="mzoTpNote"></div>
        <div class="mzo-tp-stats" id="mzoTpStats"></div>
        <div class="mzo-tp-admin" id="mzoTpAdmin">
          <span>Admin: drop a bad snapshot day</span>
          <div style="display:flex;gap:6px;align-items:center;">
            <select id="mzoTpDelSel"></select>
            <button type="button" id="mzoTpDelBtn">Delete day</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);

    const close = () => { wrap.classList.remove('open'); };
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    wrap.querySelector('#mzoTpClose').addEventListener('click', close);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && wrap.classList.contains('open')) close(); });

    wrap.querySelector('#mzoTpRanges').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-r]');
      if (!btn) return;
      activeRange = btn.getAttribute('data-r') || '90';
      wrap.querySelectorAll('#mzoTpRanges button').forEach((b) => b.classList.toggle('active', b === btn));
      renderModal();
    });

    wrap.querySelector('#mzoTpSecChk').addEventListener('change', (e) => {
      showSecondary = !!e.target.checked;
      renderModal();
    });

    wrap.querySelector('#mzoTpDelBtn').addEventListener('click', async () => {
      if (!activeModal) return;
      const sel = wrap.querySelector('#mzoTpDelSel');
      const d = sel ? sel.value : '';
      if (!d || !global.confirm('Remove snapshot day ' + d + ' from trend?')) return;
      const btn = wrap.querySelector('#mzoTpDelBtn');
      btn.disabled = true;
      try {
        const res = await fetch('/api/trend/' + encodeURIComponent(activeModal.dataset) + '/' + encodeURIComponent(d), {
          method: 'DELETE',
          credentials: 'same-origin'
        });
        if (res.ok) {
          await load(activeModal.dataset, { force: true });
          renderModal();
        }
      } finally {
        btn.disabled = false;
      }
    });
  }

  function ensureChartJs() {
    if (typeof global.Chart !== 'undefined') return Promise.resolve();
    return new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/chart.js';
      s.onload = () => resolve();
      s.onerror = () => resolve();
      document.head.appendChild(s);
    });
  }

  function lookupSeries(payload, level, officeName) {
    if (!payload || !Array.isArray(payload.days) || !payload.days.length) return null;
    if (level === 'zone') return payload.zone || null;
    const bucket = payload[level];
    if (!bucket) return null;
    if (bucket[officeName]) return bucket[officeName];
    const nk = normName(officeName);
    if (level === 'region' && REGION_ALIASES[nk] && bucket[REGION_ALIASES[nk]]) {
      return bucket[REGION_ALIASES[nk]];
    }
    const keys = Object.keys(bucket);
    for (let i = 0; i < keys.length; i++) {
      if (normName(keys[i]) === nk) return bucket[keys[i]];
    }
    return null;
  }

  function buildPoints(payload, level, officeName, liveCount) {
    const ser = lookupSeries(payload, level, officeName);
    if (!ser || !Array.isArray(ser.total)) return [];
    const pts = [];
    for (let i = 0; i < payload.days.length; i++) {
      const v = ser.total[i];
      if (v == null || isNaN(v)) continue;
      pts.push({
        date: payload.days[i],
        total: Number(v),
        over30: ser.over30 && ser.over30[i] != null ? Number(ser.over30[i]) : null
      });
    }
    if (typeof liveCount === 'number' && !isNaN(liveCount) && liveCount > 0 && pts.length) {
      const last = pts[pts.length - 1];
      const todayIso = new Date().toISOString().slice(0, 10);
      if (last.date < todayIso && last.total !== liveCount) {
        pts.push({ date: 'Live', total: liveCount, over30: null, isLive: true });
      }
    }
    return pts;
  }

  function deltaInfo(pts) {
    if (!pts || pts.length < 2) {
      const cur = pts && pts.length ? pts[0].total : null;
      return {
        cls: 'mzo-tp-flat',
        color: '#3b82f6',
        shortText: cur != null ? 'Day 1' : '—',
        fullText: pts && pts.length === 1 ? 'Day 1 baseline (' + fmtDateShort(pts[0].date) + ')' : 'No snapshots yet'
      };
    }
    const cur = pts[pts.length - 1].total;
    const prev = pts[pts.length - 2].total;
    const diff = cur - prev;
    const pct = prev ? ((diff / prev) * 100).toFixed(1) : '0.0';
    if (diff < 0) {
      return { cls: 'mzo-tp-good', color: '#10b981', shortText: '▼ ' + Math.abs(diff), fullText: '▼ ' + Math.abs(diff) + ' (' + pct + '%) vs prev' };
    }
    if (diff > 0) {
      return { cls: 'mzo-tp-bad', color: '#ef4444', shortText: '▲ +' + diff, fullText: '▲ +' + diff + ' (+' + pct + '%) vs prev' };
    }
    return { cls: 'mzo-tp-flat', color: '#94a3b8', shortText: '— 0', fullText: 'Unchanged vs prev' };
  }

  function sparklineSvg(values, color) {
    const w = 50, h = 17, pad = 2;
    if (!values || !values.length) return '';
    if (values.length === 1) {
      return '<svg class="mzo-tp-spark" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
        '<line x1="4" y1="8.5" x2="42" y2="8.5" stroke="' + color + '" stroke-width="1.3" stroke-dasharray="3 3" stroke-opacity="0.55"></line>' +
        '<circle cx="44" cy="8.5" r="2.6" fill="' + color + '"></circle></svg>';
    }
    const slice = values.slice(-18);
    const min = Math.min.apply(null, slice);
    const max = Math.max.apply(null, slice);
    const span = max - min || 1;
    const coords = slice.map((v, idx) => {
      const x = pad + (idx / (slice.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return [x.toFixed(1), y.toFixed(1)];
    });
    const linePath = 'M' + coords.map((p) => p[0] + ',' + p[1]).join(' L');
    const areaPath = linePath + ' L' + (w - pad).toFixed(1) + ',' + (h - pad).toFixed(1) + ' L' + pad.toFixed(1) + ',' + (h - pad).toFixed(1) + ' Z';
    return '<svg class="mzo-tp-spark" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
      '<path d="' + areaPath + '" fill="' + color + '" fill-opacity="0.14"></path>' +
      '<path d="' + linePath + '" fill="none" stroke="' + color + '" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></path>' +
      '<circle cx="' + coords[coords.length - 1][0] + '" cy="' + coords[coords.length - 1][1] + '" r="2" fill="' + color + '"></circle>' +
      '</svg>';
  }

  function pillHtml(dataset, level, officeName, liveCount, prefix) {
    const st = stateByDataset[dataset];
    if (!st || !st.data || !st.data.days || !st.data.days.length) return '';
    const pts = buildPoints(st.data, level, officeName, liveCount);
    if (!pts.length) return '';
    const d = deltaInfo(pts);
    const svg = sparklineSvg(pts.map((p) => p.total), d.color);
    const sDs = String(dataset).replace(/'/g, "\\'");
    const sLvl = String(level).replace(/'/g, "\\'");
    const sName = String(officeName).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
    const sCnt = typeof liveCount === 'number' && !isNaN(liveCount) ? liveCount : 'null';
    return '<button type="button" class="mzo-tp-pill" title="' +
      esc((prefix ? prefix + ' · ' : '') + d.fullText + ' · Click for trend') +
      '" onclick="event.stopPropagation();window.MzoTrendSpark.open(\'' + sDs + '\',\'' + sLvl + '\',\'' + sName + '\',' + sCnt + ')">' +
      (prefix ? '<span style="font-weight:600;font-size:0.7rem;">' + esc(prefix) + '</span>' : '') +
      svg +
      '<span class="mzo-tp-delta ' + d.cls + '">' + esc(d.shortText) + '</span>' +
      '</button>';
  }

  async function renderModal() {
    if (!activeModal) return;
    const st = stateByDataset[activeModal.dataset];
    const payload = st && st.data;
    if (!payload) return;
    const wrap = document.getElementById('mzoTrendBackdrop');
    if (!wrap) return;

    const allPts = buildPoints(payload, activeModal.level, activeModal.name, activeModal.liveCount);
    if (!allPts.length) return;

    let pts = allPts;
    if (activeRange !== 'all' && allPts.length > 1) {
      const daysBack = Number(activeRange) || 90;
      const cut = new Date();
      cut.setDate(cut.getDate() - daysBack);
      const cutIso = cut.toISOString().slice(0, 10);
      const flt = allPts.filter((p) => p.isLive || p.date >= cutIso);
      if (flt.length >= 2) pts = flt;
    }

    const latest = pts[pts.length - 1];
    const d = deltaInfo(pts);
    const avg = Math.round(pts.reduce((s, p) => s + p.total, 0) / pts.length);
    let hi = pts[0], lo = pts[0];
    pts.forEach((p) => { if (p.total > hi.total) hi = p; if (p.total < lo.total) lo = p; });

    wrap.querySelector('#mzoTpTitle').textContent = activeModal.name || payload.label || 'Trend';
    wrap.querySelector('#mzoTpLvl').textContent = String(activeModal.level || '').toUpperCase();
    wrap.querySelector('#mzoTpCur').textContent = latest.total.toLocaleString('en-IN');
    const deltaEl = wrap.querySelector('#mzoTpDelta');
    deltaEl.className = 'mzo-tp-badge ' + d.cls;
    deltaEl.textContent = d.fullText;

    const vsAvg = latest.total - avg;
    wrap.querySelector('#mzoTpAvg').textContent = pts.length > 1
      ? ('Avg ' + avg.toLocaleString('en-IN') + ' (' + (vsAvg > 0 ? '+' : '') + vsAvg.toLocaleString('en-IN') + ' vs avg)')
      : (payload.label || '');

    wrap.querySelector('#mzoTpSecLbl').textContent = 'Show ' + (payload.secondaryLabel || 'Aged');
    wrap.querySelector('#mzoTpNote').textContent = pts.length < 2
      ? 'Day 1 baseline recorded on ' + fmtDateShort(pts[0].date) + '. Next daily update will automatically draw the trend curve.'
      : '';

    wrap.querySelector('#mzoTpStats').innerHTML =
      '<div class="mzo-tp-stat"><div class="mzo-tp-stat-k">Period High</div><div class="mzo-tp-stat-v">' + hi.total.toLocaleString('en-IN') + '</div><div class="mzo-tp-stat-s">' + esc(fmtDateShort(hi.date)) + '</div></div>' +
      '<div class="mzo-tp-stat"><div class="mzo-tp-stat-k">Period Low</div><div class="mzo-tp-stat-v">' + lo.total.toLocaleString('en-IN') + '</div><div class="mzo-tp-stat-s">' + esc(fmtDateShort(lo.date)) + '</div></div>' +
      '<div class="mzo-tp-stat"><div class="mzo-tp-stat-k">Average</div><div class="mzo-tp-stat-v">' + avg.toLocaleString('en-IN') + '</div><div class="mzo-tp-stat-s">' + activeRange.toUpperCase() + ' window</div></div>' +
      '<div class="mzo-tp-stat"><div class="mzo-tp-stat-k">Snapshots</div><div class="mzo-tp-stat-v">' + pts.length + '</div><div class="mzo-tp-stat-s">' + esc(fmtDateShort(pts[0].date)) + (pts.length > 1 ? ' → ' + esc(fmtDateShort(latest.date)) : '') + '</div></div>';

    const adminEl = wrap.querySelector('#mzoTpAdmin');
    if (payload.canDelete && payload.days.length) {
      adminEl.classList.add('show');
      wrap.querySelector('#mzoTpDelSel').innerHTML = payload.days.slice().reverse().map((day) =>
        '<option value="' + esc(day) + '">' + esc(day) + '</option>'
      ).join('');
    } else {
      adminEl.classList.remove('show');
    }

    await ensureChartJs();
    const canvas = wrap.querySelector('#mzoTpCanvas');
    if (!canvas || typeof global.Chart === 'undefined') return;
    const ctx = canvas.getContext('2d');
    if (chartInst) { chartInst.destroy(); chartInst = null; }

    const lineColor = d.color === '#94a3b8' ? '#3b82f6' : d.color;
    const grad = ctx.createLinearGradient(0, 0, 0, 230);
    grad.addColorStop(0, lineColor + '38');
    grad.addColorStop(1, lineColor + '00');

    const datasets = [
      {
        label: payload.label || 'Total',
        data: pts.map((p) => p.total),
        borderColor: lineColor,
        backgroundColor: grad,
        borderWidth: 2.2,
        fill: true,
        tension: 0.25,
        pointRadius: pts.length > 25 ? 2 : 4,
        pointHoverRadius: 5,
        pointBackgroundColor: lineColor
      }
    ];
    if (pts.length > 1) {
      datasets.push({
        label: 'Average (' + avg.toLocaleString('en-IN') + ')',
        data: pts.map(() => avg),
        borderColor: 'rgba(148,163,184,0.75)',
        borderDash: [5, 5],
        borderWidth: 1.4,
        fill: false,
        pointRadius: 0,
        pointHoverRadius: 0
      });
    }
    if (showSecondary && pts.some((p) => p.over30 != null)) {
      datasets.push({
        label: payload.secondaryLabel || 'Aged',
        data: pts.map((p) => p.over30),
        borderColor: '#f59e0b',
        backgroundColor: 'transparent',
        borderWidth: 1.8,
        tension: 0.25,
        spanGaps: true,
        pointRadius: 3
      });
    }

    chartInst = new global.Chart(ctx, {
      type: 'line',
      data: { labels: pts.map((p) => fmtDateShort(p.date)), datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: true, position: 'top', labels: { boxWidth: 12, font: { size: 11 } } },
          tooltip: {
            callbacks: {
              title: (items) => {
                const idx = items[0] ? items[0].dataIndex : 0;
                return pts[idx] ? pts[idx].date : '';
              }
            }
          }
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 8, font: { size: 10 } } },
          y: { grid: { color: 'rgba(148,163,184,0.12)' }, ticks: { font: { size: 10 } } }
        }
      }
    });
  }

  async function load(dataset, opts) {
    ensureAssets();
    const ds = String(dataset || '').trim().toLowerCase();
    if (!ds) return null;
    if (!opts || !opts.force) {
      if (stateByDataset[ds] && stateByDataset[ds].data) return stateByDataset[ds].data;
      if (stateByDataset[ds] && stateByDataset[ds].promise) return stateByDataset[ds].promise;
    }
    const p = fetch('/api/trend/' + encodeURIComponent(ds), { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.status === 'success' && Array.isArray(data.days) && data.days.length) {
          stateByDataset[ds] = { data };
          return data;
        }
        stateByDataset[ds] = { data: null };
        return null;
      })
      .catch(() => {
        stateByDataset[ds] = { data: null };
        return null;
      });
    stateByDataset[ds] = { data: stateByDataset[ds] ? stateByDataset[ds].data : null, promise: p };
    return p;
  }

  function isReady(dataset) {
    const st = stateByDataset[String(dataset || '').toLowerCase()];
    return !!(st && st.data && Array.isArray(st.data.days) && st.data.days.length);
  }

  function open(dataset, level, officeName, liveCount) {
    ensureAssets();
    activeModal = {
      dataset: String(dataset || '').toLowerCase(),
      level: level || 'zone',
      name: officeName || '',
      liveCount: typeof liveCount === 'number' ? liveCount : null
    };
    const wrap = document.getElementById('mzoTrendBackdrop');
    if (wrap) wrap.classList.add('open');
    renderModal();
  }

  global.MzoTrendSpark = {
    load,
    isReady,
    pillHtml,
    open,
    getData: (ds) => (stateByDataset[String(ds || '').toLowerCase()] || {}).data || null
  };
})(window);
