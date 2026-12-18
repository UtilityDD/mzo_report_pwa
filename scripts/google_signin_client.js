'use strict';
const message = document.getElementById('status');
const host = document.getElementById('googleButton');
const retry = document.querySelector('a');

function finish(text, verified = false) {
    host.hidden = true;
    message.textContent = text;
    message.classList.toggle('verified', verified);
    retry.textContent = verified ? 'Test again' : 'Try again';
    retry.hidden = false;
}

async function verify({ credential }) {
    host.hidden = true;
    message.textContent = 'Verifying your account…';
    try {
        const response = await fetch('/verify', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ credential }), signal: AbortSignal.timeout(20000)
        });
        if (response.status === 409) return finish('This test expired. Start a new check.');
        if (response.status === 403) return finish('Use the Google account invited to this pilot.');
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!result.verified) throw new Error();
        location.reload();
    } catch {
        finish('Could not verify your account. Check your connection and try again.');
    }
}

const script = document.createElement('script');
script.src = 'https://accounts.google.com/gsi/client';
let timer;
script.onerror = () => {
    clearTimeout(timer);
    finish('Google sign-in is unavailable. Check your connection and try again.');
};
script.onload = async () => {
    try {
        const response = await fetch('/challenge');
        if (!response.ok) throw new Error();
        const { clientId, nonce } = await response.json();
        if (host.hidden) return;
        google.accounts.id.initialize({ client_id: clientId, nonce, callback: verify, auto_select: false });
        google.accounts.id.renderButton(host, { size: 'large', text: 'continue_with', width: host.clientWidth });
        message.textContent = '';
    } catch {
        finish('Could not start the sign-in test. Try again.');
    } finally {
        clearTimeout(timer);
    }
};
const workspace = document.getElementById('workspace');
let state, tab = 'queue', busy = false;

async function api(path, body) {
    const response = await fetch('/access' + path, body ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    } : { headers: { 'X-Pilot-View': 'initial' }, signal: AbortSignal.timeout(15000) });
    if (response.status === 401) {
        if (body) location.reload();
        return null;
    }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Request failed. Refresh and try again.');
    return result;
}

async function act(path, body, nextTab = tab) {
    if (busy) return;
    busy = true;
    message.textContent = 'Saving…';
    try {
        const result = await api(path, body);
        if (!result) return;
        if (result.signedOut) return location.reload();
        state = result;
        tab = nextTab;
        render();
    } catch (err) {
        message.textContent = err.message;
        message.scrollIntoView({ block: 'center' });
    } finally { busy = false; }
}

function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
}
function row(...children) {
    const node = el('div', '', 'row');
    node.append(...children);
    return node;
}
function button(text, action, cls) {
    const node = el('button', text, cls);
    node.type = 'button';
    node.onclick = action;
    return node;
}
function field(form, label, key, value = '', options) {
    const wrap = el('label', label);
    const input = el(options ? 'select' : 'input');
    input.name = key;
    input.required = true;
    if (options) {
        for (const [id, name] of options) input.add(new Option(name, id));
    } else input.maxLength = 90;
    input.value = value;
    wrap.append(input);
    form.append(wrap);
    return input;
}
const office = id => state.offices.find(o => o.id === id);
const officeText = id => office(id) ? office(id).level + ' · ' + office(id).label : 'Select an office';
const when = date => new Date(date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const labels = { pending: 'Awaiting approval', correction: 'Correction requested', rejected: 'Request declined', approved: 'Access approved' };

function profileForm(record, admin) {
    const form = el('form');
    const grid = el('div', '', 'grid');
    field(grid, 'Full name', 'name', record.name);
    field(grid, 'Designation', 'designation', record.designation);
    const level = field(grid, admin ? 'Access level' : 'Requested level', 'level', office(record.office)?.level || '',
        [['', 'Choose level'], ...['Zone', 'Region', 'Division', 'CCC'].map(l => [l, l])]);
    const select = field(grid, admin ? 'Authorized office' : 'Requested office', 'office', '', []);
    const fullOffice = el('small');
    select.onchange = () => {
        fullOffice.textContent = select.value ? officeText(select.value) : '';
    };
    function populate(id) {
        select.replaceChildren(new Option('Choose office', ''));
        for (const o of state.offices.filter(o => o.level === level.value)) select.add(new Option(o.label, o.id));
        select.value = id || '';
        select.disabled = !level.value;
        select.onchange();
    }
    level.onchange = () => populate('');
    populate(record.office);
    form.append(grid, fullOffice);
    return form;
}

function applicant() {
    const r = state.request;
    if (state.admin) {
        workspace.append(row(button('New sample applicant', () => act('/demo', {}, 'apply'), 'primary')));
        if (!state.applicant) {
            workspace.append(el('p', 'Create a sample identity to submit a request, then review it in Approval pending.'));
            return;
        }
    }
    workspace.append(el('h1', r ? labels[r.status] : 'Request portal access'),
        el('p', (state.admin ? 'Sample identity · ' : 'Verified Google email · ') + state.applicant));
    if (r) {
        const panel = el('div', '', 'panel');
        const info = state.account || r;
        panel.append(el('h2', info.name), el('p', info.designation), el('p', officeText(info.office)));
        if (r.note) panel.append(el('small', 'Administrator feedback'), el('p', r.note));
        if (state.account) {
            panel.append(el('p', 'Role · ' + info.role),
                el('p', 'Uploads · ' + (info.rights.map(k => state.uploads[k]).join(', ') || 'None')),
                el('p', 'Google sign-in only · Pilot PIN disabled', 'ok'),
                el('small', r.linked ? 'Existing sample account linked. Activity history retained.' : 'New pilot account'));
        } else if (r.status === 'pending') panel.append(el('small', 'An administrator will review your requested office and permissions.'));
        workspace.append(panel);
        if (r.status !== 'correction') return;
    }
    const form = profileForm(r || {}, false);
    form.append(el('button', r ? 'Resubmit request' : 'Submit access request', 'primary'));
    form.onsubmit = event => {
        event.preventDefault();
        act('/request', { ...Object.fromEntries(new FormData(form)), version: r?.version });
    };
    workspace.append(form);
}

function review(r, panel) {
    const form = profileForm(r, true);
    const account = field(form, 'Portal account', 'account', '', [
        ['', 'Choose how to approve'], ['new', 'Create a new pilot account'],
        ...state.accounts.map(a => [a.id, 'Link · ' + a.name + ' (' + a.id + ')'])
    ]);
    const role = field(form, 'Role', 'role', 'User', [['User', 'User'], ['Admin', 'Admin']]);
    form.append(el('h2', 'Upload permissions'));
    const checks = el('div', '', 'row checks');
    for (const [key, name] of Object.entries(state.uploads)) {
        const label = el('label');
        const input = el('input');
        input.type = 'checkbox';
        input.name = 'rights';
        input.value = key;
        label.append(input, name);
        checks.append(label);
    }
    const note = el('small', 'Approval enables Google sign-in and disables the pilot PIN for this account.');
    account.onchange = () => {
        const linked = state.accounts.find(a => a.id === account.value);
        role.value = linked?.role || 'User';
        for (const input of checks.querySelectorAll('input')) input.checked = !!linked?.rights.includes(input.value);
        const scope = linked?.office || r.office;
        form.elements.level.value = office(scope).level;
        form.elements.level.onchange();
        form.elements.office.value = scope;
        form.elements.office.onchange();
        note.textContent = linked ? 'Existing scope and permissions loaded. Review them before approval. History will be kept and the pilot PIN disabled.'
            : 'New accounts use Google sign-in only.';
    };
    form.append(checks, note);
    const feedback = field(form, 'Note for correction or rejection', 'note');
    feedback.required = false;
    feedback.maxLength = 250;
    const decide = action => {
        const values = new FormData(form);
        if (action === 'approved' && !form.reportValidity()) return;
        if (action !== 'approved' && !feedback.value.trim()) {
            feedback.required = true;
            feedback.reportValidity();
            feedback.required = false;
            return;
        }
        act('/review', { ...Object.fromEntries(values), rights: values.getAll('rights'),
            action, id: r.id, version: r.version }, 'history');
    };
    form.onsubmit = event => event.preventDefault();
    form.append(row(button('Approve', () => decide('approved'), 'primary'),
        button('Request correction', () => decide('correction')),
        button('Reject', () => decide('rejected'), 'danger')));
    panel.append(form);
}

function render() {
    document.getElementById('login').hidden = true;
    document.querySelector('main').classList.add('active');
    message.textContent = '';
    const account = row(el('span', state.email), button('Sign out', () => act('/logout', {})));
    account.classList.add('account');
    workspace.replaceChildren(account);
    if (state.admin) {
        const pending = state.requests.filter(r => r.status === 'pending');
        const nav = row();
        for (const [id, title] of [['queue', 'Approval pending (' + pending.length + ')'], ['apply', 'Sample applicant'], ['history', 'Review history']]) {
            const item = button(title, () => { tab = id; render(); });
            item.setAttribute('aria-pressed', String(tab === id));
            nav.append(item);
        }
        workspace.append(nav);
        if (tab !== 'apply') {
            const queue = tab === 'queue';
            workspace.append(el('h1', queue ? 'Requests to review' : 'Review history'));
            const rows = queue ? pending : [...state.requests].reverse();
            if (!rows.length) workspace.append(el('p', queue ? 'No pending requests. Use Sample applicant to try the approval process.' : 'No requests yet.'));
            for (const r of rows) {
                const panel = el('section', '', 'panel');
                panel.append(el('small', (r.sub.startsWith('demo:') ? 'Sample · ' : 'Verified Google account · ') + r.email),
                    el('h2', r.name + ' · ' + r.designation), el('p', 'Requested ' + officeText(r.office)),
                    el('small', labels[r.status] + ' · ' + when(r.submitted), 'tag'));
                if (queue) review(r, panel);
                else {
                    if (r.approved) panel.append(el('p', r.approved.name + ' · ' + r.approved.designation + ' · ' + officeText(r.approved.office) + ' · ' + r.approved.role, 'ok'));
                    if (r.note) panel.append(el('p', r.note));
                    for (const entry of state.audit.filter(a => a.id === r.id)) panel.append(el('small', when(entry.at) + ' · ' + entry.action + ' by ' + entry.actor));
                    if (r.sub.startsWith('demo:')) panel.append(row(button('View as applicant', () => act('/demo', { id: r.id }, 'apply'))));
                }
                workspace.append(panel);
            }
        }
    }
    if (!state.admin || tab === 'apply') applicant();
    workspace.append(row(button('Refresh status', () => location.reload())));
    window.scrollTo(0, 0);
}

api('').then(result => {
    if (result) {
        state = result;
        render();
    } else {
        timer = setTimeout(() => finish('Google sign-in took too long to load.'), 15000);
        document.head.appendChild(script);
    }
}).catch(() => finish('Could not load the pilot. Please try again.'));
