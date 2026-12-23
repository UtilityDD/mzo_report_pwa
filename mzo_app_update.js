/**
 * App version bump (desktop + installed PWA).
 * Reads /version.json network-first. When the version changes, shows
 * "New version available" and waits for Reload. force_update keeps the
 * prompt up until Reload. It does not reload on a timer.
 * Shows only in the top window, so a report inside the home frame does not
 * open a second notice.
 */
(function (root) {
  'use strict';
  try {
    if (root.top && root.top !== root) return;
  } catch (e) {
    return;
  }
  if (root.__mzoAppUpdateStarted) return;
  root.__mzoAppUpdateStarted = true;

  var STORAGE_KEY = 'mzo_app_version';
  var RELOAD_KEY = 'mzo_app_reload_once';
  var LATER_KEY = 'mzo_app_update_later';
  var CONTROLLER_RELOAD_KEY = 'mzo_app_reload_on_controller';
  var latestState = { current: '', next: '', data: null, hasUpdate: false };

  function ensureUpdateStyles() {
    if (document.getElementById('mzo-app-update-style')) return;
    var st = document.createElement('style');
    st.id = 'mzo-app-update-style';
    st.textContent =
      '@keyframes mzoUpdPulse{0%{box-shadow:0 0 0 0 rgba(16,185,129,.6)}70%{box-shadow:0 0 0 7px rgba(16,185,129,0)}100%{box-shadow:0 0 0 0 rgba(16,185,129,0)}}' +
      '@keyframes mzoUpdSpin{0%{transform:rotate(0deg)}100%{transform:rotate(360deg)}}' +
      '.mzo-ver-line{display:inline-flex;align-items:center;gap:6px;margin-top:2px;font-size:11px;line-height:1.2;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--mzo-text-2,#94a3b8);min-height:16px}' +
      '.mzo-ver-tag{opacity:.82;letter-spacing:.01em}' +
      '.mzo-upd-icon-btn{display:inline-flex;align-items:center;gap:4px;border:0;border-radius:999px;padding:2px 8px 2px 6px;background:linear-gradient(135deg,#10b981,#059669);color:#fff;font-family:system-ui,-apple-system,sans-serif;font-size:10.5px;font-weight:700;letter-spacing:.01em;cursor:pointer;line-height:1.3;animation:mzoUpdPulse 1.8s infinite;transition:transform .15s ease,filter .15s ease}' +
      '.mzo-upd-icon-btn:hover{transform:translateY(-1px);filter:brightness(1.08)}' +
      '.mzo-upd-icon-btn svg{width:12px;height:12px;flex-shrink:0}' +
      '.mzo-upd-icon-btn.is-reloading svg{animation:mzoUpdSpin .8s linear infinite}' +
      '#mzo-app-update-float{position:fixed;right:14px;bottom:14px;z-index:1000;display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border-radius:999px;background:linear-gradient(135deg,#10b981,#059669);color:#fff;border:0;font-family:system-ui,-apple-system,sans-serif;font-size:12px;font-weight:700;cursor:pointer;box-shadow:0 8px 22px rgba(5,150,105,.38);animation:mzoUpdPulse 1.8s infinite}';
    (document.head || document.documentElement).appendChild(st);
  }

  function makeUpdateButton(data, onReload, isFloat) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isFloat ? '' : 'mzo-upd-icon-btn';
    if (isFloat) btn.id = 'mzo-app-update-float';
    var nextVer = data && data.version ? 'v' + String(data.version) : 'new version';
    var msg = (data && data.message) ? String(data.message) : 'Click to reload and get the latest update.';
    btn.title = 'Update available (' + nextVer + '): ' + msg;
    btn.setAttribute('aria-label', 'Update available ' + nextVer + ', click to reload');
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>' +
      '<span>' + (isFloat ? ('Update ' + nextVer) : 'Update') + '</span>';
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      btn.classList.add('is-reloading');
      btn.disabled = true;
      onReload();
    });
    return btn;
  }

  function renderVersionSlots() {
    ensureUpdateStyles();
    var slots = document.querySelectorAll('[data-mzo-version-slot]');
    var verLabel = latestState.current || latestState.next || '';
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i];
      slot.innerHTML = '';
      if (verLabel) {
        var tag = document.createElement('span');
        tag.className = 'mzo-ver-tag';
        tag.textContent = 'v' + verLabel;
        slot.appendChild(tag);
      }
      if (latestState.hasUpdate && latestState.data) {
        slot.appendChild(makeUpdateButton(latestState.data, function () { applyUpdate(latestState.data); }, false));
      }
    }
    var existingFloat = document.getElementById('mzo-app-update-float');
    if (latestState.hasUpdate && latestState.data && !slots.length) {
      if (!existingFloat) {
        (document.body || document.documentElement).appendChild(
          makeUpdateButton(latestState.data, function () { applyUpdate(latestState.data); }, true)
        );
      }
    } else if (existingFloat && existingFloat.parentNode) {
      existingFloat.parentNode.removeChild(existingFloat);
    }
  }
  root.mzoAppUpdateRefreshSlots = renderVersionSlots;

  function fetchVersion() {
    return fetch('/version.json?t=' + Date.now(), {
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (res) {
      if (!res.ok) return null;
      return res.json();
    }).catch(function () { return null; });
  }

  function showPrompt(data, onReload) {
    if (document.getElementById('mzo-app-update-overlay')) return;
    var force = !!(data && data.force_update);
    var overlay = document.createElement('div');
    overlay.id = 'mzo-app-update-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', force ? 'true' : 'false');
    overlay.setAttribute('aria-label', 'New version available');
    overlay.setAttribute('aria-live', 'polite');
    // Optional updates: a slim bottom banner that does not dim or block the page.
    // Forced updates (force_update: true) keep the full blocking prompt.
    if (!force) overlay.className = 'mzo-update-soft';
    overlay.innerHTML =
      '<style>' +
      '#mzo-app-update-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:flex-end;justify-content:center;background:rgba(15,23,42,.45);padding:16px;font-family:system-ui,-apple-system,sans-serif}' +
      '#mzo-app-update-overlay.mzo-update-soft{inset:auto 0 0 0;background:none;pointer-events:none;padding:12px;z-index:1000}' +
      '#mzo-app-update-overlay.mzo-update-soft #mzo-app-update-card{pointer-events:auto;margin:0 auto;padding:12px 14px;max-width:420px;box-shadow:0 8px 24px rgba(0,0,0,.35)}' +
      '#mzo-app-update-overlay.mzo-update-soft #mzo-app-update-card h3{font-size:16px;margin:0 0 4px}' +
      '#mzo-app-update-overlay.mzo-update-soft #mzo-app-update-card .mzo-update-note{font-size:13px;margin:0 0 10px}' +
      '#mzo-app-update-overlay.mzo-update-soft #mzo-app-update-card button{padding:9px 12px;font-size:14px}' +
      '#mzo-app-update-card{width:100%;max-width:440px;margin-bottom:12px;padding:18px 18px 16px;border-radius:16px;background:#0f172a;color:#f8fafc;box-shadow:0 16px 40px rgba(0,0,0,.35)}' +
      '#mzo-app-update-card h3{margin:0 0 8px;font-size:20px;font-weight:700;letter-spacing:-0.03em}' +
      '#mzo-app-update-card .mzo-update-note{margin:0 0 14px;color:#e0e7ff;font-size:15px;line-height:1.45;white-space:pre-line}' +
      '#mzo-app-update-card .mzo-update-actions{display:flex;gap:8px}' +
      '#mzo-app-update-card button{flex:1;border:0;border-radius:12px;padding:12px 14px;font-size:16px;font-weight:600;cursor:pointer}' +
      '#mzo-app-update-reload{background:#4f46e5;color:#fff}' +
      '#mzo-app-update-later{background:rgba(255,255,255,.08);color:#e5e7eb}' +
      '</style>' +
      '<div id="mzo-app-update-card">' +
      '<h3>New version available</h3>' +
      '<div class="mzo-update-note"></div>' +
      '<div class="mzo-update-actions">' +
      (force ? '' : '<button type="button" id="mzo-app-update-later">Later</button>') +
      '<button type="button" id="mzo-app-update-reload">Reload</button>' +
      '</div></div>';
    var msg = (data && data.message) ? String(data.message) : 'Reload to use the latest reports.';
    overlay.querySelector('.mzo-update-note').textContent = msg;
    overlay.querySelector('#mzo-app-update-reload').addEventListener('click', onReload);
    var later = overlay.querySelector('#mzo-app-update-later');
    if (later) {
      later.addEventListener('click', function () {
        var ver = data && data.version != null ? String(data.version) : '';
        try { if (ver) sessionStorage.setItem(LATER_KEY, ver); } catch (e) {}
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      });
    }
    (document.body || document.documentElement).appendChild(overlay);
    var reloadButton = overlay.querySelector('#mzo-app-update-reload');
    if (reloadButton) reloadButton.focus();
  }

  function reloadNow() {
    try { location.reload(); } catch (e) {}
  }

  function applyUpdate(data) {
    var ver = data && data.version != null ? String(data.version) : '';
    if (!ver) return;
    try { sessionStorage.setItem(RELOAD_KEY, ver); } catch (e) {}
    try { localStorage.setItem(STORAGE_KEY, ver); } catch (e) {}
    var sw = root.navigator && root.navigator.serviceWorker;
    if (!sw || typeof sw.getRegistration !== 'function') {
      reloadNow();
      return;
    }
    sw.getRegistration().then(function (reg) {
      if (reg && reg.waiting) {
        try { sessionStorage.setItem(CONTROLLER_RELOAD_KEY, '1'); } catch (e) {}
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        root.setTimeout(reloadNow, 1500);
        return;
      }
      reloadNow();
    }).catch(function () { reloadNow(); });
  }

  function check() {
    fetchVersion().then(function (data) {
      if (!data || data.version == null) return;
      var next = String(data.version);
      var seen = '';
      try { seen = localStorage.getItem(STORAGE_KEY) || ''; } catch (e) {}
      var returning = false;
      try {
        returning = !!(localStorage.getItem('mzo_authenticated') || localStorage.getItem('mzo_last_sync_date'));
      } catch (e) {}
      if (!seen && !returning) {
        try { localStorage.setItem(STORAGE_KEY, next); } catch (e) {}
        latestState = { current: next, next: next, data: data, hasUpdate: false };
        renderVersionSlots();
        return;
      }
      if (seen === next) {
        latestState = { current: next, next: next, data: data, hasUpdate: false };
        renderVersionSlots();
        return;
      }
      latestState = { current: seen || next, next: next, data: data, hasUpdate: true };
      renderVersionSlots();
      if (data.force_update) {
        showPrompt(data, function () { applyUpdate(data); });
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', check);
  } else {
    check();
  }

  if (root.navigator && root.navigator.serviceWorker) {
    root.navigator.serviceWorker.addEventListener('message', function (ev) {
      var data = ev && ev.data;
      if (!data || data.type !== 'MZO_APP_UPDATED') return;
      check();
    });
    var refreshing = false;
    root.navigator.serviceWorker.addEventListener('controllerchange', function () {
      var follow = '';
      var once = '';
      try { follow = sessionStorage.getItem(CONTROLLER_RELOAD_KEY) || ''; } catch (e) {}
      try { once = sessionStorage.getItem(RELOAD_KEY) || ''; } catch (e) {}
      if (follow) {
        try { sessionStorage.removeItem(CONTROLLER_RELOAD_KEY); } catch (e) {}
        if (refreshing) return;
        refreshing = true;
        reloadNow();
        return;
      }
      if (refreshing) return;
      if (once) {
        try { sessionStorage.removeItem(RELOAD_KEY); } catch (e) {}
        return;
      }
      refreshing = true;
      check();
    });
  }
})(typeof window !== 'undefined' ? window : this);
