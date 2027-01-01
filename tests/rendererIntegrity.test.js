// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { resolveIncludes } = require('../scripts/build-renderer');

const repoRoot = path.resolve(__dirname, '..');
const rendererDir = path.join(repoRoot, 'src', 'renderer');
const rendererJsDir = path.join(rendererDir, 'js');
const rendererViewsDir = path.join(rendererDir, 'views');
const indexTemplatePath = path.join(rendererDir, 'index.template.html');
const promptHtmlPath = path.join(rendererDir, 'prompt-code.html');

const GENERATED_ASSETS = new Set([
    'styles/tailwind.css',
    'dist/app.js',
    'dist/prompt.js'
]);

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
    });
}

test('HTML views reference only existing local assets and never load Tailwind Play CDN', () => {
    const assembledHtml = resolveIncludes(indexTemplatePath);
    const htmlSources = [
        { label: path.relative(repoRoot, indexTemplatePath), baseDir: rendererDir, html: assembledHtml },
        { label: path.relative(repoRoot, promptHtmlPath), baseDir: rendererDir, html: fs.readFileSync(promptHtmlPath, 'utf8') }
    ];

    const allHtmlFiles = [
        indexTemplatePath,
        promptHtmlPath,
        ...walk(rendererViewsDir).filter((f) => f.endsWith('.html'))
    ];
    for (const htmlFile of allHtmlFiles) {
        const content = fs.readFileSync(htmlFile, 'utf8');
        assert.equal(
            content.includes('cdn.tailwindcss.com'),
            false,
            `${path.relative(repoRoot, htmlFile)} ne doit jamais charger cdn.tailwindcss.com`
        );
    }

    const missing = [];
    for (const { label, baseDir, html } of htmlSources) {
        for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
            const ref = m[1];
            if (/^(https?:|#|data:)/.test(ref)) continue;
            if (GENERATED_ASSETS.has(ref)) continue;
            const target = path.resolve(baseDir, ref);
            if (!fs.existsSync(target)) {
                missing.push(`${label} -> ${ref}`);
            }
        }
    }

    assert.deepEqual(missing, [], `Assets locaux manquants : ${missing.join(', ')}`);
});

test('index.template.html assembles all view partials cleanly and loads bundled scripts', () => {
    const assembledHtml = resolveIncludes(indexTemplatePath);
    assert.equal(
        /<!--\s*@include\b/.test(assembledHtml),
        false,
        'Toutes les directives @include doivent être résolues'
    );

    const mainScripts = [...assembledHtml.matchAll(/<script\s+src="([^"]+)"><\/script>/g)].map((m) => m[1]);
    assert.deepEqual(mainScripts, ['dist/app.js']);

    const promptHtml = fs.readFileSync(promptHtmlPath, 'utf8');
    const promptScripts = [...promptHtml.matchAll(/<script\s+src="([^"]+)"><\/script>/g)].map((m) => m[1]);
    assert.deepEqual(promptScripts, ['dist/prompt.js']);

    const includedFiles = new Set();
    const scanSources = [indexTemplatePath, ...walk(rendererViewsDir).filter((f) => f.endsWith('.html'))];
    for (const srcFile of scanSources) {
        const content = fs.readFileSync(srcFile, 'utf8');
        for (const m of content.matchAll(/<!--\s*@include\s+([^\s]+)\s*-->/g)) {
            includedFiles.add(path.resolve(rendererDir, m[1]));
        }
    }

    const orphans = walk(rendererViewsDir)
        .filter((f) => f.endsWith('.html') && !includedFiles.has(path.resolve(f)))
        .map((f) => path.relative(repoRoot, f));

    assert.deepEqual(orphans, [], `Partials HTML orphelins : ${orphans.join(', ')}`);
});

test('renderer JS modules use native ES modules without window.KoreUI or window.KoreI18n globals', () => {
    const jsPkg = JSON.parse(fs.readFileSync(path.join(rendererJsDir, 'package.json'), 'utf8'));
    assert.equal(jsPkg.type, 'module', 'src/renderer/js/package.json doit déclarer "type": "module"');

    const files = walk(rendererJsDir).filter((f) => f.endsWith('.js'));
    const badGlobals = [];

    for (const f of files) {
        const src = fs.readFileSync(f, 'utf8');
        if (/window\.Kore(?:UI|I18n)\b/.test(src)) {
            badGlobals.push(path.relative(repoRoot, f));
        }
    }

    assert.deepEqual(badGlobals, [], `Globales window.KoreUI/KoreI18n encore présentes : ${badGlobals.join(', ')}`);
});

test('every document.getElementById(...) in renderer JS exists in its HTML view', () => {
    const assembledHtml = resolveIncludes(indexTemplatePath);
    const indexIds = new Set([...assembledHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const promptHtml = fs.readFileSync(promptHtmlPath, 'utf8');
    const promptIds = new Set([...promptHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const files = walk(rendererJsDir).filter((f) => f.endsWith('.js'));
    const missing = [];

    for (const f of files) {
        const isPrompt = path.resolve(f) === path.join(rendererJsDir, 'prompt.js');
        const targetIds = isPrompt ? promptIds : indexIds;
        const targetLabel = isPrompt ? 'prompt-code.html' : 'index.html';
        const src = fs.readFileSync(f, 'utf8');
        for (const m of src.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
            if (!targetIds.has(m[1])) {
                missing.push(`${path.relative(repoRoot, f)}: #${m[1]} (${targetLabel})`);
            }
        }
    }

    assert.deepEqual(missing, [], `IDs DOM introuvables : ${missing.join(', ')}`);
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

test('package.json entry/build files exist and all JS files in src/, scripts/ and tests/ keep SPDX headers', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    assert.ok(fs.existsSync(path.join(repoRoot, pkg.main)), `Entrée main introuvable : ${pkg.main}`);

    for (const required of ['LICENSE', 'NOTICE', 'kore_icon.ico']) {
        assert.ok(fs.existsSync(path.join(repoRoot, required)), `Fichier requis manquant : ${required}`);
        assert.ok(pkg.build.files.includes(required), `${required} doit figurer dans build.files`);
    }

    const jsFiles = [
        ...walk(path.join(repoRoot, 'src')),
        ...walk(path.join(repoRoot, 'scripts')),
        ...walk(path.join(repoRoot, 'tests'))
    ].filter((f) => f.endsWith('.js'));

    const missingSpdx = jsFiles
        .filter((f) => !fs.readFileSync(f, 'utf8').includes('SPDX-License-Identifier: AGPL-3.0-or-later'))
        .map((f) => path.relative(repoRoot, f));

    assert.deepEqual(missingSpdx, [], `En-tête SPDX AGPL-3.0 manquant : ${missingSpdx.join(', ')}`);
});
