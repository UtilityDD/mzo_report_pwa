/**
 * Material Allotment / Diversion — simple professional row table
 * Each row: From | To | Material (inline search) | Source stock | Dest stock | Qty | Unit
 */
(function (window) {
    'use strict';

    /** Drag allotment panels by their header (create + view). */
    function enableAllotPanelDrag(overlay) {
        if (!overlay) return;
        const panel = overlay.querySelector('.allot-panel');
        const header = panel && panel.querySelector('.allot-panel-header');
        if (!panel || !header || header.dataset.dragBound === '1') return;
        header.dataset.dragBound = '1';
        header.classList.add('allot-panel-draggable');

        let dragging = false;
        let startX = 0;
        let startY = 0;
        let origL = 0;
        let origT = 0;

        header.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            if (e.target.closest('button, a, input, select, textarea, .allot-close')) return;
            const rect = panel.getBoundingClientRect();
            panel.style.position = 'absolute';
            panel.style.margin = '0';
            panel.style.left = `${rect.left}px`;
            panel.style.top = `${rect.top}px`;
            panel.style.width = `${rect.width}px`;
            panel.style.maxWidth = 'none';
            dragging = true;
            startX = e.clientX;
            startY = e.clientY;
            origL = rect.left;
            origT = rect.top;
            try {
                header.setPointerCapture(e.pointerId);
            } catch (_) { /* ignore */ }
            e.preventDefault();
        });

        header.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            const pw = panel.offsetWidth;
            const ph = panel.offsetHeight;
            let left = origL + dx;
            let top = origT + dy;
            left = Math.min(Math.max(8, left), window.innerWidth - Math.min(pw, window.innerWidth) - 8);
            top = Math.min(Math.max(8, top), window.innerHeight - Math.min(80, ph) - 8);
            panel.style.left = `${left}px`;
            panel.style.top = `${top}px`;
        });

        const endDrag = () => {
            dragging = false;
        };
        header.addEventListener('pointerup', endDrag);
        header.addEventListener('pointercancel', endDrag);
    }

    function resetAllotPanelPosition(overlay) {
        const panel = overlay && overlay.querySelector('.allot-panel');
        if (!panel) return;
        panel.style.position = '';
        panel.style.margin = '';
        panel.style.left = '';
        panel.style.top = '';
        panel.style.width = '';
        panel.style.maxWidth = '';
    }

    window.MzoAllotPanelDrag = { enable: enableAllotPanelDrag, reset: resetAllotPanelPosition };

    const ZONE = {
        name: 'Malda (D) Zone',
        short: 'Zone',
        isZone: true,
        match: ['malda (d) zone', 'zone', 'malda & zone'],
        plantPrefer: '7201'
    };

    const DIVISIONS = [
        { name: 'Malda (D) Division', short: 'Malda', isZone: false, match: ['malda (d) division', 'malda'], plantPrefer: '6611' },
        { name: 'Chanchal (D) Division', short: 'Chanchal', isZone: false, match: ['chanchal (d) division', 'chanchal'], plantPrefer: '6612' },
        { name: 'Gazole (D) Division', short: 'Gazole', isZone: false, match: ['gazole (d) division', 'gazole'], plantPrefer: '6613' },
        { name: 'Raiganj (D) Division', short: 'Raiganj', isZone: false, match: ['raiganj (d) division', 'raiganj'], plantPrefer: '6621' },
        { name: 'Islampur (D) Division', short: 'Islampur', isZone: false, match: ['islampur (d) division', 'islampur'], plantPrefer: '6622' },
        { name: 'Balurghat (D) Division', short: 'Balurghat', isZone: false, match: ['balurghat (d) division', 'balurghat'], plantPrefer: '6631' },
        { name: 'Buniadpur (D) Division', short: 'Buniadpur', isZone: false, match: ['buniadpur (d) division', 'buniadpur'], plantPrefer: '6632' }
    ];

    const ALL_STORES = [ZONE, ...DIVISIONS];

    const ALLOT_ALLOWED_USERS = ['zm', 'aritra', 'dm1'];

    let bound = false;
    let isSaved = false;
    let isUploading = false;
    let allotmentNo = 'DRAFT';
    let lines = [];
    let sharedResultsEl = null;
    let activeSearch = null;
    let searchTimers = {};

    function getPortalProfile() {
        try {
            return JSON.parse(localStorage.getItem('mzo_user_profile') || '{}') || {};
        } catch (e) {
            return {};
        }
    }

    function canUseAllotment() {
        // Local testing: always allow on localhost
        const host = String(location.hostname || '').toLowerCase();
        if (host === 'localhost' || host === '127.0.0.1') return true;
        const profile = getPortalProfile();
        if (String(profile.role || '').trim().toLowerCase() === 'admin') return true;
        const flag = String(profile['stock-allot-autho'] || profile.stock_allot_autho || '').trim().toLowerCase();
        if (['y', 'yes', '1', 'true', 'allot', 'upload'].includes(flag)) return true;
        const username = String(profile.Username || profile.username || '').trim().toLowerCase();
        return ALLOT_ALLOWED_USERS.includes(username);
    }

    /** Soft-cancel — separate flag from create (admin always allowed). */
    function canCancelAllotment() {
        const host = String(location.hostname || '').toLowerCase();
        if (host === 'localhost' || host === '127.0.0.1') return true;
        const profile = getPortalProfile();
        const role = String(profile.role || '').trim().toLowerCase();
        if (role === 'admin') return true;
        const flag = String(profile['stock-cancel-autho'] || profile.stock_cancel_autho || '')
            .trim()
            .toLowerCase();
        return ['y', 'yes', '1', 'true', 'cancel'].includes(flag);
    }

    function canUploadStock() {
        const profile = getPortalProfile();
        const flag = String(profile['stock-upload-autho'] || profile.stock_upload_autho || '').trim().toLowerCase();
        if (['y', 'yes', '1', 'true', 'upload'].includes(flag)) return true;
        const role = String(profile.role || '').trim().toLowerCase();
        if (role === 'admin') return true;
        const username = String(profile.Username || profile.username || '').trim().toLowerCase();
        return username === 'dm1';
    }

    /** View Allotments is available to every portal user. */
    function canViewAllotment() {
        return true;
    }

    async function refreshPortalProfile() {
        try {
            const res = await fetch('/api/session-check', { credentials: 'same-origin' });
            if (!res.ok) return getPortalProfile();
            const data = await res.json();
            if (data && data.profile) {
                localStorage.setItem('mzo_user_profile', JSON.stringify(data.profile));
                return data.profile;
            }
        } catch (_) {}
        return getPortalProfile();
    }

    function applyAllotmentVisibility() {
        const group = document.getElementById('allot-btn-group');
        const materialBtn = document.getElementById('allot-material-btn');
        const viewBtn = document.getElementById('allot-view-btn');
        const uploadLink = document.getElementById('stock-upload-link');
        const canCreate = canUseAllotment();
        const canUpload = canUploadStock();

        if (group) {
            group.hidden = false;
            group.style.display = 'flex';
        }
        if (uploadLink) {
            uploadLink.style.display = canUpload ? 'inline-flex' : 'none';
            uploadLink.classList.toggle('is-hidden', !canUpload);
        }
        if (viewBtn) {
            viewBtn.hidden = false;
            viewBtn.style.removeProperty('display');
        }
        if (materialBtn) {
            materialBtn.hidden = !canCreate;
            materialBtn.style.display = canCreate ? '' : 'none';
        }

        // Only close the create panel for users who cannot allot
        if (!canCreate) {
            const allotOverlay = document.getElementById('allotment-overlay');
            if (allotOverlay) {
                allotOverlay.classList.remove('active');
                allotOverlay.style.removeProperty('display');
            }
        }
        return canCreate;
    }

    window.MzoAllotmentAccess = {
        allowedUsers: ALLOT_ALLOWED_USERS,
        canUseAllotment,
        canCancelAllotment,
        canUploadStock,
        canViewAllotment,
        applyAllotmentVisibility,
        refreshPortalProfile,
        getPortalProfile
    };

    function updateFlowControls() {
        const previewBtn = document.getElementById('allot-preview-btn');
        const pdfBtn = document.getElementById('allot-pdf-btn');
        const confirmBtn = document.getElementById('allot-confirm-btn');
        const addRowBtn = document.getElementById('allot-add-row-btn');
        const remarks = document.getElementById('allot-global-remarks');
        const panel = document.querySelector('#allotment-overlay .allot-panel');
        const locked = isSaved || isUploading;

        if (previewBtn) previewBtn.disabled = locked;
        if (addRowBtn) {
            addRowBtn.disabled = locked;
            addRowBtn.hidden = isSaved;
        }
        if (remarks) remarks.disabled = locked;
        panel?.classList.toggle('allot-locked', isSaved);

        if (pdfBtn) {
            pdfBtn.hidden = !isSaved;
            pdfBtn.disabled = isUploading || !isSaved;
            pdfBtn.title = isSaved
                ? 'Download PDF with final allotment number'
                : 'Available after Confirm & Upload';
        }

        if (confirmBtn) {
            if (isSaved) {
                confirmBtn.disabled = true;
                confirmBtn.textContent = 'Saved';
                confirmBtn.title = 'Allotment number already issued — close and open again for a new allotment';
            } else if (isUploading) {
                confirmBtn.disabled = true;
                confirmBtn.textContent = 'Uploading…';
                confirmBtn.title = '';
            } else {
                confirmBtn.disabled = false;
                confirmBtn.textContent = 'Confirm & Upload';
                confirmBtn.title = 'Issues the next allotment number and saves the order';
            }
        }

        if (locked) {
            document
                .querySelectorAll('#allot-lines-table select, #allot-lines-table input, #allot-lines-table button')
                .forEach((el) => {
                    el.disabled = true;
                });
        } else {
            document.querySelectorAll('#allot-lines-body tr[data-id]').forEach((tr) => {
                const id = tr.getAttribute('data-id');
                const line = lines.find((l) => l.id === id);
                const qty = tr.querySelector('input[data-field="qty"]');
                if (qty) qty.disabled = !(line && line.code);
            });
        }
    }

    function getSharedResults() {
        if (!sharedResultsEl) {
            sharedResultsEl = document.createElement('div');
            sharedResultsEl.className = 'allot-row-search-results';
            sharedResultsEl.hidden = true;
            document.body.appendChild(sharedResultsEl);
        }
        // Keep above the allotment overlay (z-index 2147483000)
        sharedResultsEl.style.zIndex = '2147483646';
        if (sharedResultsEl.parentElement !== document.body) {
            document.body.appendChild(sharedResultsEl);
        }
        return sharedResultsEl;
    }

    function parseNum(v) {
        if (typeof window.parseStockNumber === 'function') return window.parseStockNumber(v);
        if (typeof v === 'number') return v;
        return parseFloat(String(v || '').replace(/,/g, '')) || 0;
    }

    function getData() {
        return Array.isArray(window.allData) ? window.allData : [];
    }

    function norm(s) {
        return String(s || '').toLowerCase().trim();
    }

    function findStore(name) {
        return ALL_STORES.find((s) => s.name === name) || null;
    }

    function matchesStore(storeName, store) {
        if (!store) return false;
        const n = norm(storeName);
        if (store.isZone) return store.match.some((m) => n === m || n.includes('zone'));
        if (n.includes('zone')) return false;
        return store.match.some((m) => n === m || n.includes(m.replace(' (d) division', '')));
    }

    function stockAt(materialCode, store) {
        if (!store || !materialCode) return { stock: 0, unit: '' };
        const code = String(materialCode).trim();
        let total = 0;
        let unit = '';
        getData().forEach((item) => {
            if (String(item.Material || '').trim() !== code) return;
            if (!matchesStore(item.StoreName, store)) return;
            total += parseNum(item.Unrestricted);
            if (!unit) unit = item['Base Unit of Measure'] || '';
        });
        return { stock: total, unit };
    }

    function plantCodeFor(store) {
        if (!store) return '';
        if (store.plantPrefer) return store.plantPrefer;
        const map = window.PLANT_MAP || {};
        for (const [code, name] of Object.entries(map)) {
            if (matchesStore(name, store) && String(code).startsWith('6')) return code;
        }
        for (const [code, name] of Object.entries(map)) {
            if (matchesStore(name, store)) return code;
        }
        return '';
    }

    function uniqueMaterials() {
        const map = new Map();
        getData().forEach((item) => {
            const code = String(item.Material || '').trim();
            if (!code || map.has(code)) return;
            map.set(code, {
                code,
                description: item['Material Description'] || '',
                unit: item['Base Unit of Measure'] || ''
            });
        });
        return Array.from(map.values());
    }

    function showAlertModal(message, title) {
        const modal = document.getElementById('allot-alert-modal');
        const msg = document.getElementById('allot-alert-message');
        const titleEl = document.getElementById('allot-alert-title');
        const isWait = title === 'Please wait';
        if (titleEl) {
            titleEl.textContent = title || 'Cannot allot';
            titleEl.style.color = isWait ? '#92400e' : '';
        }
        if (msg) {
            msg.textContent = message;
            msg.style.whiteSpace = 'pre-line';
            msg.style.textAlign = isWait ? 'left' : '';
        }
        if (modal) {
            modal.hidden = false;
            modal.classList.add('active');
            modal.style.display = 'flex';
            modal.style.zIndex = '2147483001';
            if (modal.parentElement !== document.body) document.body.appendChild(modal);
        }
    }

    function hideAlertModal() {
        const modal = document.getElementById('allot-alert-modal');
        if (modal) {
            modal.classList.remove('active');
            modal.hidden = true;
            modal.style.display = 'none';
        }
    }

    function showStatus(msg, type) {
        const el = document.getElementById('allot-status');
        if (!el) return;
        if (!msg) {
            el.hidden = true;
            el.textContent = '';
            return;
        }
        el.hidden = false;
        el.className = 'allot-status ' + (type || 'info');
        el.textContent = msg;
    }

    function escapeHtml(t) {
        const d = document.createElement('div');
        d.textContent = t == null ? '' : String(t);
        return d.innerHTML;
    }

    function escapeAttr(t) {
        return String(t == null ? '' : t).replace(/"/g, '&quot;');
    }

    function formatQty(n) {
        if (n == null || isNaN(n)) return '0';
        return Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });
    }

    function formatStockQty(materialCode, n) {
        if (window.MzoStockPoleCount && typeof MzoStockPoleCount.formatStockWithNo === 'function') {
            return MzoStockPoleCount.formatStockWithNo(materialCode, n, { maximumFractionDigits: 3 });
        }
        return formatQty(n);
    }

    function formatDateDisplay(d) {
        const dt = d || new Date();
        const pad = (x) => String(x).padStart(2, '0');
        return `${pad(dt.getDate())}/${pad(dt.getMonth() + 1)}/${dt.getFullYear()}`;
    }

    function formatDateIso(d) {
        const dt = d || new Date();
        const pad = (x) => String(x).padStart(2, '0');
        return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
    }

    function makeId() {
        return 'R' + Date.now() + Math.random().toString(36).slice(2, 6);
    }

    function storeOptionsHtml(selected, excludeName) {
        return ALL_STORES.filter((s) => !excludeName || s.name !== excludeName)
            .map(
                (s) =>
                    `<option value="${escapeAttr(s.name)}"${s.name === selected ? ' selected' : ''}>${escapeHtml(
                        s.short
                    )}</option>`
            )
            .join('');
    }

    function newBlankRow() {
        return {
            id: makeId(),
            fromName: ZONE.name,
            toName: DIVISIONS[0].name,
            code: '',
            description: '',
            unit: '',
            qty: '',
            searchText: ''
        };
    }

    function refreshRowStocks(line) {
        const from = findStore(line.fromName);
        const to = findStore(line.toName);
        const src = stockAt(line.code, from);
        const dst = stockAt(line.code, to);
        if (line.code && src.unit && !line.unit) line.unit = src.unit;
        return { src, dst };
    }

    function sourceUsedElsewhere(code, fromName, exceptId) {
        return lines
            .filter((l) => l.id !== exceptId && l.code === code && l.fromName === fromName)
            .reduce((sum, l) => sum + (Number(l.qty) > 0 ? Number(l.qty) : 0), 0);
    }

    function shortName(name) {
        const s = findStore(name);
        return s ? s.short : String(name || '');
    }

    function updateStockHeaders() {
        const thFrom = document.getElementById('allot-th-from-stock');
        const thTo = document.getElementById('allot-th-to-stock');
        if (!thFrom || !thTo) return;
        const fromNames = [...new Set(lines.map((l) => l.fromName).filter(Boolean))];
        const toNames = [...new Set(lines.map((l) => l.toName).filter(Boolean))];
        thFrom.textContent = fromNames.length === 1 ? shortName(fromNames[0]) : 'From stock';
        thTo.textContent = toNames.length === 1 ? shortName(toNames[0]) : 'To stock';
    }

    function renderLines() {
        closeAllRowSearches();
        const tbody = document.getElementById('allot-lines-body');
        if (!tbody) return;

        if (!lines.length) lines.push(newBlankRow());
        updateStockHeaders();

        tbody.innerHTML = lines
            .map((line) => {
                const { src, dst } = refreshRowStocks(line);
                const used = sourceUsedElsewhere(line.code, line.fromName, line.id);
                const remaining = src.stock - used;
                const over = line.code && Number(line.qty) > remaining + 1e-9;
                const matLabel = line.code
                    ? `<div class="allot-mat-selected"><span class="code">${escapeHtml(line.code)}</span> — ${escapeHtml(
                          line.description
                      )}</div>`
                    : '';
                const fromLabel = shortName(line.fromName);
                const toLabel = shortName(line.toName);

                return `<tr data-id="${line.id}">
                    <td>
                        <select data-field="from">${storeOptionsHtml(line.fromName)}</select>
                    </td>
                    <td>
                        <select data-field="to">${storeOptionsHtml(line.toName, line.fromName)}</select>
                    </td>
                    <td>
                        <div class="allot-mat-cell-wrap">
                            <input type="text" class="allot-mat-search" data-field="search"
                                placeholder="Search code / name…"
                                value="${escapeAttr(line.searchText || (line.code ? line.code + ' ' + line.description : ''))}"
                                autocomplete="off">
                            ${matLabel}
                        </div>
                    </td>
                    <td>
                        <span class="allot-stock-store">${escapeHtml(fromLabel)}</span>
                        <span class="allot-stock-val" data-role="src">${line.code ? formatStockQty(line.code, src.stock) : '—'}</span>
                    </td>
                    <td>
                        <span class="allot-stock-store">${escapeHtml(toLabel)}</span>
                        <span class="allot-stock-val" data-role="dst">${line.code ? formatStockQty(line.code, dst.stock) : '—'}</span>
                    </td>
                    <td>
                        <input type="number" min="0" step="any" data-field="qty"
                            class="allot-qty-input${over ? ' over-zone' : ''}"
                            value="${line.qty || ''}" ${line.code ? '' : 'disabled'}>
                    </td>
                    <td><span class="allot-stock-val" data-role="unit">${escapeHtml(line.unit || '')}</span></td>
                    <td><button type="button" class="allot-remove-btn" title="Remove row">&times;</button></td>
                </tr>`;
            })
            .join('');

        bindRowEvents(tbody);
        updateFlowControls();
    }

    function bindRowEvents(tbody) {
        tbody.querySelectorAll('tr[data-id]').forEach((tr) => {
            const id = tr.getAttribute('data-id');
            const line = lines.find((l) => l.id === id);
            if (!line) return;

            tr.querySelector('.allot-remove-btn')?.addEventListener('click', () => {
                if (isSaved || isUploading) return;
                lines = lines.filter((l) => l.id !== id);
                if (!lines.length) lines.push(newBlankRow());
                renderLines();
            });

            tr.querySelector('select[data-field="from"]')?.addEventListener('change', (e) => {
                if (isSaved || isUploading) return;
                const nextFrom = e.target.value;
                if (line.code) {
                    const src = stockAt(line.code, findStore(nextFrom));
                    if (!(src.stock > 0)) {
                        showAlertModal(`No stock at ${shortName(nextFrom)} for ${line.code}.`);
                        e.target.value = line.fromName;
                        return;
                    }
                }
                line.fromName = nextFrom;
                if (line.toName === line.fromName) {
                    const alt = DIVISIONS.find((d) => d.name !== line.fromName);
                    if (alt) line.toName = alt.name;
                }
                document.getElementById('allot-preview-section').hidden = true;
                renderLines();
            });

            tr.querySelector('select[data-field="to"]')?.addEventListener('change', (e) => {
                line.toName = e.target.value;
                document.getElementById('allot-preview-section').hidden = true;
                renderLines();
            });

            const qtyInp = tr.querySelector('input[data-field="qty"]');
            qtyInp?.addEventListener('input', () => {
                line.qty = qtyInp.value === '' ? '' : Number(qtyInp.value);
                const from = findStore(line.fromName);
                const src = stockAt(line.code, from);
                const used = sourceUsedElsewhere(line.code, line.fromName, line.id);
                qtyInp.classList.toggle('over-zone', Number(line.qty) > src.stock - used + 1e-9);
                document.getElementById('allot-preview-section').hidden = true;
            });

            const searchInp = tr.querySelector('input[data-field="search"]');
            searchInp?.addEventListener('input', () => {
                line.searchText = searchInp.value;
                clearTimeout(searchTimers[id]);
                searchTimers[id] = setTimeout(() => runRowSearch(line, searchInp), 160);
            });
            searchInp?.addEventListener('focus', () => {
                if ((searchInp.value || '').trim().length >= 2) runRowSearch(line, searchInp);
            });
        });
    }

    function positionSearchResults(searchInp, resultsBox) {
        if (!searchInp || !resultsBox || resultsBox.hidden) return;
        const rect = searchInp.getBoundingClientRect();
        const width = Math.max(rect.width, 280);
        const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
        const spaceBelow = window.innerHeight - rect.bottom - 12;
        const maxH = Math.min(220, Math.max(120, spaceBelow));
        resultsBox.style.position = 'fixed';
        resultsBox.style.zIndex = '2147483646';
        resultsBox.style.left = `${left}px`;
        resultsBox.style.width = `${width}px`;
        if (spaceBelow < 140 && rect.top > 160) {
            resultsBox.style.top = 'auto';
            resultsBox.style.bottom = `${window.innerHeight - rect.top + 4}px`;
            resultsBox.style.maxHeight = `${Math.min(220, rect.top - 16)}px`;
        } else {
            resultsBox.style.bottom = 'auto';
            resultsBox.style.top = `${rect.bottom + 4}px`;
            resultsBox.style.maxHeight = `${maxH}px`;
        }
    }

    function closeAllRowSearches() {
        const box = sharedResultsEl || document.querySelector('.allot-row-search-results');
        if (box) {
            box.hidden = true;
            box.innerHTML = '';
            box.style.display = 'none';
        }
        document.querySelectorAll('.allot-mat-cell-wrap.is-open').forEach((el) => {
            el.classList.remove('is-open');
        });
        activeSearch = null;
    }

    function runRowSearch(line, searchInp) {
        const wrap = searchInp.closest('.allot-mat-cell-wrap');
        const resultsBox = getSharedResults();
        const q = norm(searchInp.value);
        if (q.length < 2) {
            closeAllRowSearches();
            return;
        }
        const materials = uniqueMaterials();
        const hits = materials
            .filter((m) => norm(m.code).includes(q) || norm(m.description).includes(q))
            .slice(0, 20);

        document.querySelectorAll('.allot-mat-cell-wrap.is-open').forEach((el) => {
            if (el !== wrap) el.classList.remove('is-open');
        });
        wrap?.classList.add('is-open');
        activeSearch = { line, searchInp, resultsBox, wrap };

        resultsBox.hidden = false;
        resultsBox.style.display = 'block';
        resultsBox.style.zIndex = '2147483646';

        if (!materials.length) {
            resultsBox.innerHTML =
                '<div class="allot-search-item"><span>Stock data not loaded yet. Close and reopen after the table loads.</span></div>';
            positionSearchResults(searchInp, resultsBox);
            return;
        }

        if (!hits.length) {
            resultsBox.innerHTML = '<div class="allot-search-item"><span>No match</span></div>';
            positionSearchResults(searchInp, resultsBox);
            return;
        }

        resultsBox.innerHTML = hits
            .map(
                (m) =>
                    `<button type="button" class="allot-search-item" data-code="${escapeAttr(m.code)}">
                        <strong>${escapeHtml(m.code)}</strong>
                        <span>${escapeHtml(m.description)}</span>
                    </button>`
            )
            .join('');
        positionSearchResults(searchInp, resultsBox);

        resultsBox.querySelectorAll('.allot-search-item[data-code]').forEach((btn) => {
            btn.addEventListener('mousedown', (e) => e.preventDefault());
            btn.addEventListener('click', () => {
                const mat = uniqueMaterials().find((m) => m.code === btn.getAttribute('data-code'));
                if (!mat) return;
                const from = findStore(line.fromName);
                const src = stockAt(mat.code, from);
                if (!(src.stock > 0)) {
                    closeAllRowSearches();
                    showAlertModal(`No stock at ${shortName(line.fromName)} for ${mat.code}.`);
                    return;
                }
                line.code = mat.code;
                line.description = mat.description;
                line.unit = mat.unit || src.unit || '';
                line.searchText = mat.code + ' ' + mat.description;
                line.qty = line.qty || '';
                closeAllRowSearches();
                document.getElementById('allot-preview-section').hidden = true;
                renderLines();
            });
        });
    }

    function validateDraft() {
        const usable = lines.filter((l) => l.code);
        if (!usable.length) return 'Add at least one material row.';
        for (const line of usable) {
            if (!line.fromName || !line.toName) return 'Select From and To on every row.';
            if (line.fromName === line.toName) return `From and To cannot be the same (${line.code}).`;
            const src = stockAt(line.code, findStore(line.fromName));
            if (!(src.stock > 0)) {
                return `No stock at ${shortName(line.fromName)} for ${line.code}.`;
            }
            if (!(Number(line.qty) > 0)) return `Enter qty for ${line.code}.`;
            const used = sourceUsedElsewhere(line.code, line.fromName, line.id);
            if (Number(line.qty) + used > src.stock + 1e-9) {
                return `${line.code}: qty exceeds available stock at ${shortName(line.fromName)} (${formatStockQty(line.code, src.stock)}).`;
            }
        }
        return null;
    }

    function movementLabel(fromName) {
        const s = findStore(fromName);
        return s && s.isZone ? 'Allotment' : 'Diversion';
    }

    function activeLines() {
        return lines.filter((l) => l.code && Number(l.qty) > 0);
    }

    function buildLetterHtml(number) {
        const rows = activeLines();
        const remarks = (document.getElementById('allot-global-remarks')?.value || '').trim();
        const dateStr = formatDateDisplay();

        // Group by From → To for clean letter sections
        const groups = {};
        rows.forEach((l) => {
            const key = l.fromName + '||' + l.toName;
            if (!groups[key]) groups[key] = { from: l.fromName, to: l.toName, lines: [] };
            groups[key].lines.push(l);
        });

        const toNames = [...new Set(rows.map((r) => r.toName))];
        const toBlock = toNames.length
            ? 'The Divisional Manager,<br>' + toNames.map((n) => escapeHtml(n)).join(' / ')
            : '';

        const tables = Object.values(groups)
            .map((g) => {
                const kind = movementLabel(g.from);
                const body = g.lines
                    .map((line) => {
                        const dest = stockAt(line.code, findStore(line.toName));
                        return `<tr>
                            <td>${escapeHtml(line.code)}</td>
                            <td>${escapeHtml(line.description)}</td>
                            <td>${formatStockQty(line.code, dest.stock)}</td>
                            <td>${formatQty(Number(line.qty))}</td>
                            <td>${escapeHtml(line.unit || '')}</td>
                        </tr>`;
                    })
                    .join('');
                return `<p class="letter-move"><strong>${kind}:</strong> ${escapeHtml(g.from)} → ${escapeHtml(
                    g.to
                )}</p>
                <table class="letter-table">
                    <thead>
                        <tr>
                            <th>Material Code</th>
                            <th>Description</th>
                            <th>Present Stock (To)</th>
                            <th>Qty</th>
                            <th>Unit</th>
                        </tr>
                    </thead>
                    <tbody>${body}</tbody>
                </table>`;
            })
            .join('');

        return `
            <div class="letter-sheet">
            <header class="letter-pad">
                <div class="letter-pad-row">
                    <img class="letter-pad-logo" src="/icons/logo.png" alt="WBSEDCL" width="72" height="90" />
                    <div class="letter-pad-text">
                        <div class="letter-pad-org">West Bengal State Electricity Distribution Company Limited</div>
                        <div class="letter-pad-sub">(A Govt. of W.B. Enterprise)</div>
                        <div class="letter-pad-office">Zonal Office, Malda</div>
                        <div class="letter-pad-addr">Administrative Building, 2nd Floor, Rabindra Avenue, Malda, WB-732101</div>
                        <div class="letter-pad-contact">Ph: 03522-255035, e-mail: zm.malda@wbsedcl.in</div>
                    </div>
                </div>
            </header>
            <div class="letter-meta">
                <div><strong>Allotment No:</strong> ${escapeHtml(number)}</div>
                <div><strong>Date:</strong> ${escapeHtml(dateStr)}</div>
            </div>
            <p class="letter-to"><strong>To</strong><br>${toBlock}</p>
            <p><strong>Sub:</strong> Allotment / diversion of materials.</p>
            <p>The following materials are hereby allotted / diverted as detailed below.</p>
            ${remarks ? `<p>For the following purpose: <em>${escapeHtml(remarks)}</em></p>` : ''}
            ${tables}
            <p>${
                remarks
                    ? 'This is issued for the purpose stated above. '
                    : ''
            }Kindly arrange to take delivery / update records accordingly and ensure timely utilization of the allotted materials.</p>
            <div class="sign-block">
                <div>Zonal Manager</div>
                <div>${escapeHtml((window.MzoScope && window.MzoScope.getZoneLabel) ? window.MzoScope.getZoneLabel() : 'Malda Zone')}</div>
            </div>
            </div>
        `;
    }

    function showPreview() {
        const err = validateDraft();
        if (err) {
            if (/^No stock at /i.test(err)) showAlertModal(err);
            else showStatus(err, 'error');
            return false;
        }
        showStatus('');
        const section = document.getElementById('allot-preview-section');
        const box = document.getElementById('allot-letter-preview');
        section.hidden = false;
        box.innerHTML = buildLetterHtml(allotmentNo);
        return true;
    }

    async function generatePdfFromElement(el, filename) {
        const jspdf = window.jspdf;
        if (!jspdf || !jspdf.jsPDF) {
            throw new Error('PDF library not loaded.');
        }
        if (typeof window.html2canvas !== 'function') {
            throw new Error('PDF capture library not loaded.');
        }

        const prev = {
            width: el.style.width,
            maxWidth: el.style.maxWidth,
            minHeight: el.style.minHeight,
            boxShadow: el.style.boxShadow
        };

        el.classList.add('allot-letter-capture');
        el.style.width = '640px';
        el.style.maxWidth = '640px';
        if (prev.boxShadow !== undefined) el.style.boxShadow = 'none';

        try {
            const imgs = Array.from(el.querySelectorAll('img'));
            await Promise.all(
                imgs.map(
                    (img) =>
                        img.complete
                            ? Promise.resolve()
                            : new Promise((resolve) => {
                                  img.onload = () => resolve();
                                  img.onerror = () => resolve();
                              })
                )
            );

            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

            const canvas = await window.html2canvas(el, {
                scale: 2.5,
                backgroundColor: '#ffffff',
                useCORS: true,
                allowTaint: true,
                logging: false,
                scrollX: 0,
                scrollY: 0
            });

            const doc = new jspdf.jsPDF({ unit: 'pt', format: 'a4' });
            const pageW = doc.internal.pageSize.getWidth();
            const pageH = doc.internal.pageSize.getHeight();
            const margin = 28;
            const contentW = pageW - margin * 2;
            const pageContentH = pageH - margin * 2;

            const domW = el.offsetWidth || 640;
            const canvasScale = canvas.width / domW;
            const pxToPt = contentW / domW;
            const maxDomPageH = pageContentH / pxToPt;

            const elRect = el.getBoundingClientRect();
            const breakCandidates = Array.from(
                el.querySelectorAll('.letter-move, .letter-table tbody tr, .sign-block, .letter-pad, .letter-meta')
            );

            const totalDomH = el.offsetHeight || Math.round(canvas.height / canvasScale);

            let currentDomY = 0;
            let isFirstPage = true;

            while (currentDomY < totalDomH - 2) {
                let targetDomY = currentDomY + maxDomPageH;
                let sliceDomY = targetDomY;

                if (targetDomY < totalDomH) {
                    let bestBreakY = 0;
                    const minThreshold = currentDomY + maxDomPageH * 0.4;

                    for (let i = 0; i < breakCandidates.length; i++) {
                        const elem = breakCandidates[i];
                        const elemRect = elem.getBoundingClientRect();
                        const topPx = elemRect.top - elRect.top;

                        if (topPx > minThreshold && topPx <= targetDomY) {
                            if (elem.classList.contains('letter-move')) {
                                if (topPx > bestBreakY) bestBreakY = topPx;
                            } else if (elem.tagName === 'TR') {
                                const table = elem.closest('table');
                                const tableTop = table ? table.getBoundingClientRect().top - elRect.top : topPx;
                                if (topPx - tableTop < 45) {
                                    const prevMove = table ? table.previousElementSibling : null;
                                    if (prevMove && prevMove.classList.contains('letter-move')) {
                                        const moveTop = prevMove.getBoundingClientRect().top - elRect.top;
                                        if (moveTop > minThreshold && moveTop > bestBreakY) {
                                            bestBreakY = moveTop;
                                            continue;
                                        }
                                    }
                                    if (tableTop > minThreshold && tableTop > bestBreakY) {
                                        bestBreakY = tableTop;
                                        continue;
                                    }
                                }
                                if (topPx > bestBreakY) bestBreakY = topPx;
                            } else {
                                if (topPx > bestBreakY) bestBreakY = topPx;
                            }
                        }
                    }

                    if (bestBreakY > currentDomY) {
                        sliceDomY = bestBreakY;
                    }
                } else {
                    sliceDomY = totalDomH;
                }

                const sliceDomH = Math.min(sliceDomY - currentDomY, totalDomH - currentDomY);
                if (sliceDomH <= 0) break;

                const sy = Math.round(currentDomY * canvasScale);
                const sh = Math.min(Math.round(sliceDomH * canvasScale), canvas.height - sy);
                if (sh <= 0) break;

                const sliceCanvas = document.createElement('canvas');
                sliceCanvas.width = canvas.width;
                sliceCanvas.height = sh;
                const ctx = sliceCanvas.getContext('2d');
                ctx.drawImage(canvas, 0, sy, canvas.width, sh, 0, 0, canvas.width, sh);

                if (!isFirstPage) {
                    doc.addPage();
                }
                isFirstPage = false;

                const slicePdfH = sliceDomH * pxToPt;
                doc.addImage(sliceCanvas.toDataURL('image/png'), 'PNG', margin, margin, contentW, slicePdfH);

                currentDomY += sliceDomH;
            }

            doc.save(filename);
        } finally {
            el.classList.remove('allot-letter-capture');
            el.style.width = prev.width;
            if (prev.maxWidth !== undefined) el.style.maxWidth = prev.maxWidth;
            if (prev.minHeight !== undefined) el.style.minHeight = prev.minHeight;
            if (prev.boxShadow !== undefined) el.style.boxShadow = prev.boxShadow;
        }
    }
    window.generateAllotmentPdf = generatePdfFromElement;

    async function downloadPdf() {
        if (!isSaved || allotmentNo === 'DRAFT') {
            showStatus('Confirm & Upload first — PDF uses the final allotment number.', 'error');
            return;
        }
        if (!showPreview()) return;

        const el = document.getElementById('allot-letter-preview');
        if (!el) {
            showStatus('Letter preview not found.', 'error');
            return;
        }

        showStatus('Preparing PDF…', 'info');
        try {
            const filename = `Allotment_${String(allotmentNo).replace(/[^\w-]+/g, '_')}.pdf`;
            await generatePdfFromElement(el, filename);
            showStatus(`Saved as ${allotmentNo}. PDF downloaded.`, 'ok');
        } catch (err) {
            console.error(err);
            showStatus(err.message || 'PDF generation failed.', 'error');
        }
    }

    function buildPayload() {
        const globalRemarks = (document.getElementById('allot-global-remarks')?.value || '').trim();
        let createdBy = 'portal';
        try {
            const profile = JSON.parse(localStorage.getItem('mzo_user_profile') || '{}');
            createdBy = profile.Name || profile.Username || profile.username || createdBy;
        } catch (e) {}

        const rows = activeLines().map((line) => {
            const from = findStore(line.fromName);
            const to = findStore(line.toName);
            const src = stockAt(line.code, from);
            const dst = stockAt(line.code, to);
            return {
                FromStore: line.fromName,
                FromPlantCode: plantCodeFor(from),
                Division: line.toName,
                PlantCode: plantCodeFor(to),
                MaterialCode: line.code,
                MaterialDescription: line.description,
                Unit: line.unit || '',
                PresentStockDiv: dst.stock,
                SourceStockAtAllot: src.stock,
                ZoneStockAtAllot: src.stock,
                AllottedQty: Number(line.qty),
                Remarks: globalRemarks,
                MovementType: movementLabel(line.fromName),
                Date: formatDateIso()
            };
        });

        return { action: 'createAllotment', createdBy, rows };
    }

    async function confirmUpload() {
        if (window.MzoAllotmentAccess && !window.MzoAllotmentAccess.canUseAllotment()) {
            showStatus('Allotment is restricted to authorised users only.', 'error');
            return;
        }
        if (isSaved || isUploading) return;
        if (!showPreview()) return;
        if (localStorage.getItem('mzo_authenticated') !== 'true') {
            showStatus('Please log in to the portal before uploading.', 'error');
            return;
        }
        if (!window.confirm('Save this allotment and issue the next allotment number?')) return;

        isUploading = true;
        updateFlowControls();
        showStatus(
            'Please wait…\nSaving allotment. Do not click Confirm again or close this window.',
            'info'
        );

        try {
            const res = await fetch('/api/stock/allotment', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify(buildPayload())
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.error || data.status === 'error') {
                if (data.maybeSucceeded) {
                    isUploading = false;
                    updateFlowControls();
                    const waitMsg =
                        'Please wait — and check View Allotments first.\n\n' +
                        'The save may have completed even though the reply timed out. ' +
                        'Open View Allotments and look for your number before clicking Confirm again. ' +
                        'Retrying Confirm can issue a duplicate allotment.';
                    showStatus(waitMsg, 'warn');
                    showAlertModal(waitMsg, 'Please wait');
                    return;
                }
                throw new Error(data.error || data.message || `Upload failed (${res.status})`);
            }
            allotmentNo = data.allotmentNo || data.AllotmentNo || allotmentNo;
            isSaved = true;
            isUploading = false;
            updateFlowControls();
            showPreview();
            showStatus(`Saved as ${allotmentNo}. PDF is ready — Confirm is locked to protect the sequence.`, 'ok');
            try {
                window.__allotViewNeedsRefresh = true;
                await downloadPdf();
            } catch (pdfErr) {
                console.warn('[allotment] PDF after save failed:', pdfErr);
                showStatus(
                    `Saved as ${allotmentNo}. PDF failed — use the PDF button. Do not Confirm again.`,
                    'ok'
                );
            }
        } catch (err) {
            console.error(err);
            isUploading = false;
            updateFlowControls();
            const msg = String(err && err.message ? err.message : err || '');
            const looksLikeTimeout =
                /timeout|timed out|network|failed to fetch|abort/i.test(msg);
            if (looksLikeTimeout) {
                const waitMsg =
                    'Please wait — and check View Allotments first.\n\n' +
                    'The connection timed out, but the allotment may already be saved. ' +
                    'Open View Allotments and confirm your entry before clicking Confirm again.';
                showStatus(waitMsg, 'warn');
                showAlertModal(waitMsg, 'Please wait');
            } else {
                showStatus(msg || 'Upload failed.', 'error');
            }
        }
    }

    function openPanel() {
        if (window.MzoAllotmentAccess && !window.MzoAllotmentAccess.canUseAllotment()) {
            showAlertModal('Allotment is restricted to authorised users only.');
            return;
        }

        const overlay = document.getElementById('allotment-overlay');
        if (!overlay) {
            console.error('[allotment] #allotment-overlay missing');
            return;
        }

        if (isSaved) resetForm();
        isSaved = false;
        isUploading = false;
        allotmentNo = 'DRAFT';
        if (!lines.length) lines = [newBlankRow()];

        // Ensure overlay is a direct body child above page content / iframe stacking
        document.body.appendChild(overlay);
        if (window.MzoAllotPanelDrag) window.MzoAllotPanelDrag.reset(overlay);
        overlay.classList.add('active');
        overlay.setAttribute('aria-hidden', 'false');
        overlay.style.setProperty('display', 'flex', 'important');
        overlay.style.setProperty('position', 'fixed', 'important');
        overlay.style.setProperty('inset', '0', 'important');
        overlay.style.setProperty('z-index', '2147483000', 'important');
        overlay.style.setProperty('background', 'rgba(15,23,42,0.55)', 'important');
        if (window.MzoAllotPanelDrag) window.MzoAllotPanelDrag.enable(overlay);

        try {
            renderLines();
        } catch (err) {
            console.error('[allotment] renderLines failed:', err);
        }
        showStatus(
            getData().length ? '' : 'Stock data is still loading — wait a moment before searching materials.',
            getData().length ? '' : 'info'
        );
        const previewSection = document.getElementById('allot-preview-section');
        if (previewSection) previewSection.hidden = true;
        updateFlowControls();
    }

    function closePanel() {
        closeAllRowSearches();
        const overlay = document.getElementById('allotment-overlay');
        if (overlay) {
            overlay.classList.remove('active');
            overlay.setAttribute('aria-hidden', 'true');
            overlay.style.removeProperty('display');
            overlay.style.removeProperty('position');
            overlay.style.removeProperty('inset');
            overlay.style.removeProperty('z-index');
            overlay.style.removeProperty('background');
        }
        if (isSaved) resetForm();
    }

    function resetForm() {
        lines = [newBlankRow()];
        allotmentNo = 'DRAFT';
        isSaved = false;
        isUploading = false;
        const remarks = document.getElementById('allot-global-remarks');
        if (remarks) {
            remarks.value = '';
            remarks.disabled = false;
        }
        renderLines();
        document.getElementById('allot-preview-section').hidden = true;
        showStatus('');
        updateFlowControls();
    }

    function bind() {
        if (bound) return;
        bound = true;
        if (window.MzoAllotmentAccess) window.MzoAllotmentAccess.applyAllotmentVisibility();

        document.getElementById('allot-material-btn')?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openPanel();
        });
        document.getElementById('allot-close-btn')?.addEventListener('click', closePanel);
        document.getElementById('allot-cancel-btn')?.addEventListener('click', closePanel);
        document.getElementById('allot-preview-btn')?.addEventListener('click', () => {
            if (isSaved || isUploading) return;
            showPreview();
        });
        document.getElementById('allot-pdf-btn')?.addEventListener('click', downloadPdf);
        document.getElementById('allot-confirm-btn')?.addEventListener('click', confirmUpload);
        document.getElementById('allot-add-row-btn')?.addEventListener('click', () => {
            if (isSaved || isUploading) return;
            lines.push(newBlankRow());
            renderLines();
        });
        document.getElementById('allot-alert-ok')?.addEventListener('click', hideAlertModal);
        document.getElementById('allot-alert-modal')?.addEventListener('click', (e) => {
            if (e.target.id === 'allot-alert-modal') hideAlertModal();
        });

        // Do not close create panel on backdrop click (conflicts with left-side Allot Material button)

        document.addEventListener('click', (e) => {
            if (e.target.closest('.allot-mat-cell-wrap') || e.target.closest('.allot-row-search-results')) return;
            closeAllRowSearches();
        });

        const repositionOpenSearch = () => {
            if (!activeSearch || activeSearch.resultsBox.hidden) return;
            positionSearchResults(activeSearch.searchInp, activeSearch.resultsBox);
        };
        document.querySelector('#allotment-overlay .allot-panel-body')?.addEventListener(
            'scroll',
            repositionOpenSearch,
            { passive: true }
        );
        window.addEventListener('resize', repositionOpenSearch);
        window.addEventListener('scroll', repositionOpenSearch, true);
    }

    function init() {
        bind();
        const apply = () => {
            if (window.MzoAllotmentAccess) window.MzoAllotmentAccess.applyAllotmentVisibility();
        };
        apply();
        if (window.MzoAllotmentAccess && typeof window.MzoAllotmentAccess.refreshPortalProfile === 'function') {
            window.MzoAllotmentAccess.refreshPortalProfile().then(apply).catch(apply);
        }
        if (!lines.length) lines = [newBlankRow()];
        updateFlowControls();
    }

    window.MzoStockAllotment = { init, resetForm, openPanel, closePanel };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }
})(window);
