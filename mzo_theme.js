/**
 * mzo_theme.js: one theme for every page. Load it in <head>, before page CSS
 * paints (no defer), together with /mzo_ui.css.
 *
 * - Reads localStorage "theme" ('dark' default, or 'light'), the value the home
 *   toggle writes, and sets <html data-mzo-theme="dark|light">.
 * - Follows a change made elsewhere (home toggle while this report is open in
 *   the frame) through the storage event.
 * - Sets Chart.js defaults (text, grid, font) for the theme and tells pages
 *   through MzoTheme.onChange(fn) so they can redraw charts.
 */
(function () {
  'use strict';
  if (window.MzoTheme) return; // loaded twice (page tag + mzo_errors.js switch)
  var root = document.documentElement;
  var listeners = [];

  function read() {
    try { return localStorage.getItem('theme') === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; }
  }

  function css(name) {
    return getComputedStyle(root).getPropertyValue(name).trim();
  }

  function chartDefaults() {
    var C = window.Chart;
    if (!C || !C.defaults) return;
    var text = css('--mzo-text-2') || (current === 'dark' ? '#a3aec2' : '#475569');
    var line = css('--mzo-chart-grid') || (current === 'dark' ? 'rgba(148,163,184,0.16)' : 'rgba(15,23,42,0.08)');
    C.defaults.color = text;
    C.defaults.borderColor = line;
    if (C.defaults.font) C.defaults.font.family = "Inter, 'Segoe UI', Roboto, sans-serif";
    if (C.defaults.plugins && C.defaults.plugins.tooltip) {
      C.defaults.plugins.tooltip.backgroundColor = current === 'dark' ? '#0b1220' : '#0f172a';
    }
  }

  var current = read();
  function apply(theme) {
    current = theme === 'light' ? 'light' : 'dark';
    root.setAttribute('data-mzo-theme', current);
    root.setAttribute('data-bs-theme', current); // Bootstrap 5.3 colour mode
    root.style.colorScheme = current;
    if (document.body) {
      document.body.classList.toggle('mzo-dark', current === 'dark');
      document.body.classList.toggle('mzo-light', current === 'light');
    }
    chartDefaults();
  }
  apply(current);

  // Shared stylesheet: link it early (no flash), then move it after the page's own CSS.
  var uiLink = document.querySelector('link[href*="mzo_ui.css"]');
  if (!uiLink) {
    if (document.readyState === 'loading') {
      document.write('<link rel="stylesheet" href="/mzo_ui.css?v=3" data-mzo-ui-css>');
    } else {
      uiLink = document.createElement('link');
      uiLink.rel = 'stylesheet';
      uiLink.href = '/mzo_ui.css?v=3';
      uiLink.setAttribute('data-mzo-ui-css', '');
      document.head.appendChild(uiLink);
    }
  }
  document.addEventListener('DOMContentLoaded', function () {
    var l = document.querySelector('link[data-mzo-ui-css]');
    if (l && document.head) document.head.appendChild(l); // last, so shared rules win ties
  });

  // One font everywhere.
  if (!document.querySelector('link[data-mzo-font]')) {
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap';
    l.setAttribute('data-mzo-font', '1');
    document.head.appendChild(l);
  }

  document.addEventListener('DOMContentLoaded', function () { apply(current); });
  window.addEventListener('load', chartDefaults);

  window.addEventListener('storage', function (e) {
    if (e.key !== 'theme') return;
    var next = read();
    if (next === current) return;
    apply(next);
    listeners.forEach(function (fn) { try { fn(current); } catch (err) { console.warn('[MzoTheme]', err); } });
  });

  window.MzoTheme = {
    get: function () { return current; },
    isDark: function () { return current === 'dark'; },
    token: css,
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    applyChartDefaults: chartDefaults
  };
})();
