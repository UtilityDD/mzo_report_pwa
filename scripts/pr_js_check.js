'use strict';

/**
 * Pull-request syntax check and a small lint.
 * Covers the Express server, lib/, and api/ (when that folder exists).
 * Does not style-check the HTML pages.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');

function walk(dir, out) {
    if (!fs.existsSync(dir)) return out;
    for (const name of fs.readdirSync(dir)) {
        if (name === 'node_modules' || name === '.git') continue;
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) walk(full, out);
        else if (name.endsWith('.js')) out.push(full);
    }
    return out;
}

function filesToCheck() {
    const files = [path.join(root, 'server.js')];
    walk(path.join(root, 'lib'), files);
    walk(path.join(root, 'api'), files);
    files.push(path.join(root, 'scripts', 'pr_js_check.js'));
    files.push(path.join(root, 'scripts', 'test_phase1_security.js'));
    files.push(path.join(root, 'scripts', 'check_precache.js'));
    files.push(path.join(root, 'scripts', 'check_cache_version.js'));
    files.push(path.join(root, 'scripts', 'smoke_pages.js'));
    files.push(path.join(root, 'scripts', 'test_workbook_parse.js'));
    files.push(path.join(root, 'scripts', 'test_data_hub_fingerprint.js'));
    files.push(path.join(root, 'sw.js'));
    files.push(path.join(root, 'mzo_app_update.js'));
    return files.filter((file) => fs.existsSync(file));
}

function lintText(file, text) {
    const problems = [];
    const lines = text.split(/\n/);
    lines.forEach((line, index) => {
        const conflictStart = '<<<<' + '<<<';
        const conflictEnd = '>>>>' + '>>>';
        if (line.includes(conflictStart) || line.includes(conflictEnd)) {
            problems.push(file + ':' + (index + 1) + ' merge conflict marker');
        }
    });
    const rel = path.relative(root, file);
    const lintEval = rel === 'server.js' || rel.startsWith('lib' + path.sep) || rel.startsWith('api' + path.sep);
    if (lintEval && /\beval\s*\(/.test(text)) {
        problems.push(rel + ' uses eval()');
    }
    return problems;
}

function main() {
    const files = filesToCheck();
    if (!files.length) {
        console.error('No JavaScript files to check.');
        process.exit(1);
    }
    const problems = [];
    files.forEach((file) => {
        const text = fs.readFileSync(file, 'utf8');
        problems.push(...lintText(file, text));
        const checked = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
        if (checked.status !== 0) {
            const detail = (checked.stderr || checked.stdout || '').trim();
            problems.push(path.relative(root, file) + ' failed node --check' + (detail ? '\n' + detail : ''));
        }
    });
    if (problems.length) {
        console.error(problems.join('\n'));
        process.exit(1);
    }
    console.log('Checked ' + files.length + ' JavaScript files (syntax, conflict markers, eval).');
}

main();
