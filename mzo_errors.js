// Shared theme switch: a report page opts in with <html data-mzo-ui>.
// Its first script (this file) then loads /mzo_theme.js, which links /mzo_ui.css.
// Pages without the attribute are not touched.
(function () {
    try {
        var root = document.documentElement;
        if (!root || !root.hasAttribute('data-mzo-ui') || window.MzoTheme) return;
        if (document.querySelector('script[src*="mzo_theme.js"]')) return;
        if (document.readyState === 'loading') document.write('<script src="/mzo_theme.js?v=2"><\/script>');
    } catch (err) {}
})();

/**
 * Shared error handling for report pages.
 * Session loss, no-access, failed fetches, bad sheets, and uncaught errors.
 * Nothing here sends telemetry.
 */
(function (window) {
    'use strict';

    if (window.MzoErrors) return;

    var failedKeys = [];
    var savedStamp = '';
    var lastBarAt = 0;
    var loginLeaving = false;
    var FETCH_TIMEOUT_MS = 25000;

    function hostWindow() {
        try {
            if (window.top && window.top.document) return window.top;
        } catch (e) {}
        return window;
    }

    function displayDocument() {
        try { return window.document || document; }
        catch (e) { return document; }
    }

    function pagePath() {
        try { return window.location.pathname || ''; } catch (e) { return ''; }
    }

    function onLoginPage() {
        return pagePath() === '/login.html';
    }

    function isQuietPage() {
        var path = pagePath();
        return path === '/login.html' || path === '/offline.html' || path === '/404.html' || path === '/500.html' || path === '/403.html';
    }

    function pad(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function formatSaved(value) {
        if (!value) return '';
        var date = new Date(value);
        if (isNaN(date.getTime())) return '';
        return pad(date.getDate()) + '/' + pad(date.getMonth() + 1) + '/' + date.getFullYear();
    }

    function failureTitle() {
        try {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'Offline';
        } catch (e) {}
        return 'Something went wrong';
    }

    function safeNext(value) {
        var text = String(value || '').trim();
        if (!text || text.length > 512) return '';
        if (text.indexOf('\\') !== -1) return '';
        if (text.indexOf('//') === 0) return '';
        if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return '';
        if (text.charAt(0) !== '/') return '';
        try {
            var url = new URL(text, window.location.origin);
            if (url.origin !== window.location.origin) return '';
            if (url.pathname.indexOf('//') !== -1) return '';
            var path = url.pathname + url.search + url.hash;
            if (path.indexOf('/login.html') === 0) return '';
            return path;
        } catch (e) {
            return '';
        }
    }

    function currentNext() {
        var loc;
        try { loc = hostWindow().location; } catch (e) { loc = window.location; }
        var path = (loc.pathname || '/') + (loc.search || '') + (loc.hash || '');
        var safe = safeNext(path);
        return safe || '/index.html';
    }

    function redirectToLogin() {
        if (loginLeaving || onLoginPage()) return;
        loginLeaving = true;
        var url = '/login.html?next=' + encodeURIComponent(currentNext());
        try { hostWindow().location.href = url; }
        catch (e) { window.location.href = url; }
    }

    function ensureStyle(doc) {
        if (!doc || doc.getElementById('mzo-error-style')) return;
        var style = doc.createElement('style');
        style.id = 'mzo-error-style';
        style.textContent = [
            '#mzo-screen{position:fixed;inset:0;z-index:2147483100;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:#131b2e;color:#f8fafc;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}',
            '#mzo-screen h1{margin:0 0 18px;font-size:26px;font-weight:650;letter-spacing:-0.03em}',
            '.mzo-screen-card{width:100%;max-width:360px}',
            '#mzo-error-card{position:fixed;z-index:2147482600;top:calc(10px + env(safe-area-inset-top,0px));left:12px;right:12px;max-width:420px;margin:0 auto;padding:14px;border-radius:14px;background:#131b2e;color:#f8fafc;box-shadow:0 12px 32px rgba(0,0,0,.35);font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}',
            '#mzo-error-card h2{margin:0 0 8px;font-size:18px;font-weight:650;letter-spacing:-0.02em}',
            '#mzo-error-card .mzo-saved{margin:0 0 12px;color:#e5e7eb;font-size:14px}',
            '#mzo-error-bar{position:fixed;z-index:2147482800;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));max-width:520px;margin:0 auto;display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:14px;background:#131b2e;color:#f8fafc;box-shadow:0 12px 32px rgba(0,0,0,.35);font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}',
            '#mzo-error-bar p{margin:0;flex:1;font-size:15px;font-weight:650}',
            '#mzo-connection-bar{position:fixed;z-index:2147482900;left:12px;right:12px;top:calc(10px + env(safe-area-inset-top,0px));max-width:420px;margin:0 auto;padding:10px 12px;border-radius:12px;color:#f8fafc;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:14px;font-weight:650;text-align:center;box-shadow:0 10px 28px rgba(0,0,0,.30)}',
            '#mzo-connection-bar.is-offline{background:#9a3412}',
            '#mzo-connection-bar.is-online{background:#047857}',
            '.mzo-actions{display:flex;gap:10px;flex-wrap:wrap}',
            '.mzo-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 16px;border:0;border-radius:12px;background:rgba(255,255,255,.08);color:#e5e7eb;font:inherit;font-size:16px;font-weight:600;text-decoration:none;cursor:pointer}',
            '.mzo-btn-primary{background:#4f46e5;color:#fff}',
            '@media (max-width:420px){.mzo-actions{flex-direction:column}.mzo-actions .mzo-btn{width:100%}}'
        ].join('');
        (doc.head || doc.documentElement).appendChild(style);
    }

    function whenReady(doc, fn) {
        if (doc.body) fn();
        else doc.addEventListener('DOMContentLoaded', fn);
    }

    function addAction(doc, parent, action) {
        var el;
        if (action.href && !action.onClick) {
            el = doc.createElement('a');
            el.href = action.href;
        } else {
            el = doc.createElement('button');
            el.type = 'button';
            el.addEventListener('click', function () {
                if (action.onClick) action.onClick();
                else if (action.href) {
                    try { hostWindow().location.href = action.href; }
                    catch (e) { window.location.href = action.href; }
                }
            });
        }
        el.className = action.primary ? 'mzo-btn mzo-btn-primary' : 'mzo-btn';
        el.textContent = action.label;
        parent.appendChild(el);
    }

    function paintScreen(title, actions) {
        var doc;
        try { doc = hostWindow().document; } catch (e) { doc = document; }
        if (!doc || doc.getElementById('mzo-screen')) return;
        ensureStyle(doc);
        try { doc.documentElement.style.display = ''; } catch (e) {}
        whenReady(doc, function () {
            if (doc.getElementById('mzo-screen')) return;
            var overlay = doc.createElement('div');
            overlay.id = 'mzo-screen';
            overlay.setAttribute('role', 'alert');
            var card = doc.createElement('div');
            card.className = 'mzo-screen-card';
            var heading = doc.createElement('h1');
            heading.textContent = title;
            card.appendChild(heading);
            var row = doc.createElement('div');
            row.className = 'mzo-actions';
            (actions || []).forEach(function (action) { addAction(doc, row, action); });
            card.appendChild(row);
            overlay.appendChild(card);
            (doc.body || doc.documentElement).appendChild(overlay);
        });
    }

    function showSessionExpired() {
        if (onLoginPage()) return;
        try {
            localStorage.removeItem('mzo_authenticated');
            localStorage.removeItem('mzo_user_profile');
        } catch (e) {}
        paintScreen('Session expired', [{ label: 'Login', primary: true, onClick: redirectToLogin }]);
    }

    function showNoAccess() {
        paintScreen('No access', [{ label: 'Home', href: '/index.html', primary: true }]);
    }

    function showErrorCard(opts) {
        var options = opts || {};
        var doc;
        try { doc = displayDocument(); } catch (e) { doc = document; }
        if (!doc) return;
        ensureStyle(doc);
        var title = options.title || failureTitle();
        var saved = formatSaved(options.savedOn);
        whenReady(doc, function () {
            var card = doc.getElementById('mzo-error-card');
            if (!card) {
                card = doc.createElement('div');
                card.id = 'mzo-error-card';
                card.setAttribute('role', 'alert');
                (doc.body || doc.documentElement).appendChild(card);
            }
            card.textContent = '';
            var heading = doc.createElement('h2');
            heading.textContent = title;
            card.appendChild(heading);
            if (saved) {
                var when = doc.createElement('p');
                when.className = 'mzo-saved';
                when.textContent = 'Saved ' + saved;
                card.appendChild(when);
            }
            var row = doc.createElement('div');
            row.className = 'mzo-actions';
            addAction(doc, row, {
                label: 'Retry',
                primary: true,
                onClick: function () {
                    if (card.parentNode) card.parentNode.removeChild(card);
                    if (options.onRetry) options.onRetry();
                    else {
                        try { hostWindow().location.reload(); }
                        catch (e) { window.location.reload(); }
                    }
                }
            });
            if (options.home) {
                addAction(doc, row, { label: 'Home', href: '/index.html' });
            }
            card.appendChild(row);
        });
    }

    function showErrorBar() {
        var now = Date.now();
        var doc;
        try { doc = displayDocument(); } catch (e) { doc = document; }
        if (!doc || doc.getElementById('mzo-error-bar')) return;
        if (now - lastBarAt < 8000) return;
        lastBarAt = now;
        ensureStyle(doc);
        whenReady(doc, function () {
            if (doc.getElementById('mzo-error-bar')) return;
            var bar = doc.createElement('div');
            bar.id = 'mzo-error-bar';
            bar.setAttribute('role', 'alert');
            var text = doc.createElement('p');
            text.textContent = 'Something went wrong';
            bar.appendChild(text);
            addAction(doc, bar, {
                label: 'Reload',
                primary: true,
                onClick: function () {
                    try { hostWindow().location.reload(); }
                    catch (e) { window.location.reload(); }
                }
            });
            addAction(doc, bar, {
                label: 'Close',
                onClick: function () {
                    if (bar.parentNode) bar.parentNode.removeChild(bar);
                }
            });
            (doc.body || doc.documentElement).appendChild(bar);
        });
    }

    function connectionBar() {
        var doc;
        try { doc = displayDocument(); } catch (e) { doc = document; }
        if (!doc) return null;
        ensureStyle(doc);
        var bar = doc.getElementById('mzo-connection-bar');
        if (!bar) {
            bar = doc.createElement('div');
            bar.id = 'mzo-connection-bar';
            bar.setAttribute('role', 'status');
            bar.setAttribute('aria-live', 'polite');
            (doc.body || doc.documentElement).appendChild(bar);
        }
        return bar;
    }

    function showConnectionState(online) {
        var doc;
        try { doc = displayDocument(); } catch (e) { doc = document; }
        if (!doc) return;
        ensureStyle(doc);
        whenReady(doc, function () {
            var bar = connectionBar();
            if (!bar) return;
            bar.className = online ? 'is-online' : 'is-offline';
            bar.textContent = online ? 'Back online' : 'Offline — showing saved data';
            if (online) {
                window.setTimeout(function () {
                    if (bar.className === 'is-online' && bar.parentNode) bar.parentNode.removeChild(bar);
                }, 2600);
            }
        });
    }

    function sheetProblem(text) {
        var sample = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim();
        if (!sample) return 'empty';
        var head = sample.slice(0, 400).toLowerCase();
        if (head.indexOf('<!doctype') === 0 || head.indexOf('<html') === 0 || head.indexOf('<head') === 0 || head.indexOf('<body') === 0) return 'html';
        if (head.charAt(0) === '<' && /<html[\s>]/.test(head)) return 'html';
        return '';
    }

    function requestUrl(input) {
        if (typeof input === 'string') return input;
        if (input && input.url) return input.url;
        return '';
    }

    function toUrl(input) {
        try { return new URL(requestUrl(input), window.location.origin); }
        catch (e) { return null; }
    }

    function sameOriginApi(input) {
        var url = toUrl(input);
        if (!url) return false;
        return url.origin === window.location.origin && url.pathname.indexOf('/api/') === 0;
    }

    function skipAuthRedirect(input) {
        var url = toUrl(input);
        if (!url) return false;
        return url.pathname === '/api/login' || url.pathname === '/api/auth/pin-grant';
    }

    function isSessionCheck(input) {
        var url = toUrl(input);
        return !!(url && url.pathname === '/api/session-check');
    }

    // Background version check. A 401 here must not cover a report that
    // still has its sheet. Session-check and other /api calls still do.
    function isBackgroundApi(input) {
        var url = toUrl(input);
        return !!(url && url.pathname === '/api/hub/versions');
    }

    function isNoise(message, source) {
        var text = String(message || '');
        var src = String(source || '');
        if (src.indexOf('chrome-extension://') !== -1 || src.indexOf('moz-extension://') !== -1) return true;
        if (/ResizeObserver loop/i.test(text)) return true;
        return false;
    }

    function retryFailedDatasets() {
        var keys = failedKeys.slice();
        failedKeys = [];
        var hub = window.mzoDataHub;
        if (!hub || !keys.length || typeof hub.retryDataset !== 'function') {
            try { hostWindow().location.reload(); }
            catch (e) { window.location.reload(); }
            return;
        }
        keys.forEach(function (key) {
            Promise.resolve(hub.retryDataset(key, { force: true, forceCheck: true })).catch(function (err) {
                console.error('[MZO]', err);
            });
        });
    }

    function onDataError(event) {
        var detail = (event && event.detail) || {};
        if (detail.key && failedKeys.indexOf(detail.key) === -1) failedKeys.push(detail.key);
        if (detail.cached && detail.fetched) savedStamp = detail.fetched;
        // A usable cached dataset is a successful offline/view state, not an app error.
        if (detail.cached) return;
        showErrorCard({
            savedOn: savedStamp,
            home: !savedStamp,
            onRetry: retryFailedDatasets
        });
    }

    function handleResponse(input, res) {
        if (!res) return res;
        if (onLoginPage() && res.status === 401) return res;
        if (res.status === 401 && sameOriginApi(input) && !skipAuthRedirect(input) && !isBackgroundApi(input)) {
            showSessionExpired();
        } else if (res.status >= 500 && sameOriginApi(input) && !isSessionCheck(input) && !isBackgroundApi(input)) {
            showErrorCard({
                home: true,
                onRetry: function () {
                    try { hostWindow().location.reload(); }
                    catch (e) { window.location.reload(); }
                }
            });
        }
        return res;
    }

    function installFetch() {
        if (typeof window.fetch !== 'function' || window.fetch.__mzoErrors) return;
        var orig = window.fetch.bind(window);
        function wrapped(input, init) {
            var options = init ? Object.assign({}, init) : {};
            var method = String(options.method || (input && input.method) || 'GET').toUpperCase();
            var report = !!options.mzoReport;
            var ms = Number(options.timeoutMs || 0);
            if (!ms && method === 'GET' && !options.signal) ms = FETCH_TIMEOUT_MS;
            delete options.timeoutMs;
            delete options.mzoReport;
            if (ms && typeof AbortController !== 'undefined') {
                var ctrl = new AbortController();
                var timer = setTimeout(function () { ctrl.abort(); }, ms);
                if (options.signal) {
                    if (options.signal.aborted) ctrl.abort();
                    else options.signal.addEventListener('abort', function () { ctrl.abort(); });
                }
                options.signal = ctrl.signal;
                return orig(input, options).then(function (res) {
                    clearTimeout(timer);
                    return handleResponse(input, res);
                }, function (err) {
                    clearTimeout(timer);
                    if ((sameOriginApi(input) || report) && !isSessionCheck(input) && !isBackgroundApi(input)) {
                        showErrorCard({ home: true, onRetry: retryFailedDatasets });
                    }
                    throw err;
                });
            }
            return orig(input, options).then(function (res) {
                return handleResponse(input, res);
            }, function (err) {
                if ((sameOriginApi(input) || report) && !isSessionCheck(input) && !isBackgroundApi(input)) {
                    showErrorCard({ home: true, onRetry: retryFailedDatasets });
                }
                throw err;
            });
        }
        wrapped.__mzoErrors = true;
        window.fetch = wrapped;
    }

    function fetchText(url, opts) {
        var options = Object.assign({ cache: 'no-store', timeoutMs: FETCH_TIMEOUT_MS }, opts || {});
        return window.fetch(url, options).then(function (res) {
            if (!res.ok) {
                var error = new Error('HTTP ' + res.status);
                error.status = res.status;
                throw error;
            }
            var type = String(res.headers.get('content-type') || '').toLowerCase();
            return res.text().then(function (text) {
                if (type.indexOf('text/html') !== -1 || type.indexOf('application/xhtml') !== -1 || sheetProblem(text)) {
                    var bad = new Error('bad sheet');
                    bad.sheet = true;
                    throw bad;
                }
                return text;
            });
        });
    }

    function watchSession() {
        if (isQuietPage() || !window.navigator || window.navigator.onLine === false) return;
        var authed = false;
        try { authed = localStorage.getItem('mzo_authenticated') === 'true'; } catch (e) {}
        if (!authed) return;
        window.fetch('/api/session-check', {
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { Accept: 'application/json' },
            timeoutMs: 12000
        }).then(function (res) {
            if (res && res.status === 401) showSessionExpired();
        }).catch(function () {});
    }

    function install() {
        installFetch();
        window.addEventListener('error', function (event) {
            var message = event && event.message;
            var source = event && event.filename;
            if (isNoise(message, source)) return;
            console.error('[MZO]', message, source, event && event.error);
            showErrorBar();
        });
        window.addEventListener('unhandledrejection', function (event) {
            var reason = event && event.reason;
            var message = reason && reason.message ? reason.message : reason;
            if (isNoise(message, '')) return;
            console.error('[MZO]', reason);
            showErrorBar();
        });
        window.addEventListener('mzo-data-error', onDataError);
        window.addEventListener('offline', function () { showConnectionState(false); });
        window.addEventListener('online', function () { showConnectionState(true); });
        if (navigator.onLine === false) showConnectionState(false);
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchSession);
        else watchSession();
    }

    window.MzoErrors = {
        safeNext: safeNext,
        redirectToLogin: redirectToLogin,
        showSessionExpired: showSessionExpired,
        showNoAccess: showNoAccess,
        showErrorCard: showErrorCard,
        showErrorBar: showErrorBar,
        sheetProblem: sheetProblem,
        fetchText: fetchText
    };

    install();
})(window);
