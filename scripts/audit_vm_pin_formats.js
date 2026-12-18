'use strict';

// Read-only, count-only audit of the VM portal PIN formats. Never prints user
// records, usernames, or PIN strings.
const fs = require('node:fs');
const path = require('node:path');

function loadEnv(file) {
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
        if (!match || process.env[match[1]]) continue;
        let value = match[2];
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        process.env[match[1]] = value;
    }
}

async function main() {
    loadEnv(path.join(__dirname, '..', 'data', 'stock_vm.env'));
    const base = String(process.env.LOGIN_VM_URL || process.env.STOCK_ALLOTMENT_VM_URL || '')
        .trim().replace(/\/+$/, '')
        .replace(/\/api\/(?:login|stock)-vm$/, '');
    const secret = String(process.env.LOGIN_VM_SECRET || process.env.STOCK_ALLOTMENT_VM_SECRET || '').trim();
    if (!base || secret.length < 32) throw new Error('VM endpoint is not configured.');

    const response = await fetch(base + '/api/login-vm/users', {
        headers: { Accept: 'application/json', 'X-MZO-VM-SECRET': secret },
        signal: AbortSignal.timeout(20000),
        redirect: 'error'
    });
    if (!response.ok) throw new Error('VM returned HTTP ' + response.status + '.');
    const data = await response.json();
    if (!Array.isArray(data.users)) throw new Error('VM returned an unexpected user list.');

    const counts = { total: data.users.length, scrypt: 0, malformedScrypt: 0, plaintext: 0, blank: 0, other: 0 };
    const otherFormatCheck = {
        currentVerifierUsesLiteralEquality: 0,
        recognizedEncodedHash: { bcrypt: 0, argon2: 0, pbkdf2: 0, shaOrMd5: 0 }
    };
    for (const user of data.users) {
        const pin = typeof user.pin === 'string' ? user.pin.trim() : '';
        if (!pin) {
            counts.blank++;
        } else if (pin.startsWith('scrypt$')) {
            counts.scrypt++;
            const match = /^scrypt\$([A-Za-z0-9+/]+={0,2})\$([A-Za-z0-9+/]+={0,2})$/.exec(pin);
            if (!match || Buffer.from(match[1], 'base64').length !== 16 ||
                Buffer.from(match[2], 'base64').length !== 32) counts.malformedScrypt++;
        } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(pin)) {
            counts.plaintext++;
        } else {
            counts.other++;
            otherFormatCheck.currentVerifierUsesLiteralEquality++;
            if (/^\$2[aby]\$/i.test(pin)) otherFormatCheck.recognizedEncodedHash.bcrypt++;
            else if (/^\$argon2(?:id|i|d)\$/i.test(pin)) otherFormatCheck.recognizedEncodedHash.argon2++;
            else if (/^pbkdf2(?:[-_$:]|$)/i.test(pin)) otherFormatCheck.recognizedEncodedHash.pbkdf2++;
            else if (/^(?:sha(?:1|256|384|512)|md5)(?:[-_$:]|$)/i.test(pin)) otherFormatCheck.recognizedEncodedHash.shaOrMd5++;
        }
    }
    console.log('VM portal PIN format counts only');
    console.log(JSON.stringify(counts));
    console.log('Unusual format verifier compatibility only');
    console.log(JSON.stringify(otherFormatCheck));
}

main().catch(error => {
    console.error('VM PIN audit unavailable: ' + error.message);
    process.exitCode = 1;
});
