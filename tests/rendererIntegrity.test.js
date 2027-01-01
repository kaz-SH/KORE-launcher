// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const rendererDir = path.join(repoRoot, 'src', 'renderer');
const rendererJsDir = path.join(rendererDir, 'js');
const indexHtmlPath = path.join(rendererDir, 'index.html');
const promptHtmlPath = path.join(rendererDir, 'prompt-code.html');

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
    });
}

test('HTML views reference only existing local assets and never load Tailwind Play CDN', () => {
    const missing = [];
    for (const htmlPath of [indexHtmlPath, promptHtmlPath]) {
        const html = fs.readFileSync(htmlPath, 'utf8');
        const relHtml = path.relative(repoRoot, htmlPath);

        assert.equal(
            html.includes('cdn.tailwindcss.com'),
            false,
            `${relHtml} ne doit jamais charger cdn.tailwindcss.com`
        );

        for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
            const ref = m[1];
            if (/^(https?:|#|data:)/.test(ref)) continue;
            if (ref === 'styles/tailwind.css') continue; // généré par npm run build:css
            const target = path.resolve(path.dirname(htmlPath), ref);
            if (!fs.existsSync(target)) {
                missing.push(`${relHtml} -> ${ref}`);
            }
        }
    }

    assert.deepEqual(missing, [], `Assets locaux manquants : ${missing.join(', ')}`);
});

test('index.html loads every renderer JS module in the required order', () => {
    const html = fs.readFileSync(indexHtmlPath, 'utf8');
    const loadedScripts = [...html.matchAll(/<script\s+src="([^"]+)"><\/script>/g)].map((m) => m[1]);

    assert.equal(loadedScripts[0], 'js/i18n.js', 'js/i18n.js doit être chargé en premier');
    assert.equal(loadedScripts[1], 'js/state.js', 'js/state.js doit être chargé en deuxième');
    assert.equal(loadedScripts[loadedScripts.length - 1], 'js/main.js', 'js/main.js doit être chargé en dernier');

    const diskScripts = walk(rendererJsDir)
        .filter((f) => f.endsWith('.js'))
        .map((f) => path.relative(rendererDir, f).replace(/\\/g, '/'))
        .sort();

    const loadedSorted = [...loadedScripts].sort();
    assert.deepEqual(loadedSorted, diskScripts);
});

test('every window.KoreUI.* property referenced in renderer JS is defined', () => {
    const files = walk(rendererJsDir).filter((f) => f.endsWith('.js') && !f.endsWith('i18n.js'));
    const defined = new Set(['bridge', 'ipc', 't', 'getFilePath', 'dirname', 'dom', 'state']);
    const used = new Set();

    for (const f of files) {
        const src = fs.readFileSync(f, 'utf8');
        for (const m of src.matchAll(/\bui\.([a-zA-Z0-9_]+)\s*=/g)) defined.add(m[1]);
        for (const m of src.matchAll(/\bui\.([a-zA-Z0-9_]+)\b/g)) used.add(m[1]);
    }

    const missing = [...used].filter((k) => !defined.has(k));
    assert.deepEqual(missing, [], `Propriétés KoreUI manquantes : ${missing.join(', ')}`);
});

test('every document.getElementById(...) in renderer JS exists in index.html', () => {
    const html = fs.readFileSync(indexHtmlPath, 'utf8');
    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const files = walk(rendererJsDir).filter((f) => f.endsWith('.js'));
    const missing = [];

    for (const f of files) {
        const src = fs.readFileSync(f, 'utf8');
        for (const m of src.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
            if (!htmlIds.has(m[1])) {
                missing.push(`${path.relative(repoRoot, f)}: #${m[1]}`);
            }
        }
    }

    assert.deepEqual(missing, [], `IDs DOM introuvables dans index.html : ${missing.join(', ')}`);
});

test('every i18n key used in src/ exists in both fr.json and en.json', () => {
    const fr = JSON.parse(fs.readFileSync(path.join(repoRoot, 'src', 'i18n', 'locales', 'fr.json'), 'utf8'));
    const en = JSON.parse(fs.readFileSync(path.join(repoRoot, 'src', 'i18n', 'locales', 'en.json'), 'utf8'));
    const files = walk(path.join(repoRoot, 'src')).filter((f) => f.endsWith('.js') || f.endsWith('.html'));
    const missing = [];

    for (const f of files) {
        const src = fs.readFileSync(f, 'utf8');
        for (const m of src.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.]+)['"]/g)) {
            const k = m[1];
            if (!Object.prototype.hasOwnProperty.call(fr, k) || !Object.prototype.hasOwnProperty.call(en, k)) {
                missing.push(`${path.relative(repoRoot, f)}: ${k}`);
            }
        }
        for (const m of src.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) {
            const k = m[1];
            if (!Object.prototype.hasOwnProperty.call(fr, k) || !Object.prototype.hasOwnProperty.call(en, k)) {
                missing.push(`${path.relative(repoRoot, f)}: ${k}`);
            }
        }
    }

    assert.deepEqual(missing, [], `Clés i18n manquantes : ${missing.join(', ')}`);
});

test('package.json entry/build files exist and all JS files in src/ and tests/ keep SPDX headers', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    assert.ok(fs.existsSync(path.join(repoRoot, pkg.main)), `Entrée main introuvable : ${pkg.main}`);

    for (const required of ['LICENSE', 'NOTICE', 'kore_icon.ico']) {
        assert.ok(fs.existsSync(path.join(repoRoot, required)), `Fichier requis manquant : ${required}`);
        assert.ok(pkg.build.files.includes(required), `${required} doit figurer dans build.files`);
    }

    const jsFiles = [
        ...walk(path.join(repoRoot, 'src')),
        ...walk(path.join(repoRoot, 'tests'))
    ].filter((f) => f.endsWith('.js'));

    const missingSpdx = jsFiles
        .filter((f) => !fs.readFileSync(f, 'utf8').includes('SPDX-License-Identifier: AGPL-3.0-or-later'))
        .map((f) => path.relative(repoRoot, f));

    assert.deepEqual(missingSpdx, [], `En-tête SPDX AGPL-3.0 manquant : ${missingSpdx.join(', ')}`);
});
