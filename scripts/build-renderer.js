// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const RENDERER_DIR = path.join(ROOT, 'src', 'renderer');
const TEMPLATE_PATH = path.join(RENDERER_DIR, 'index.template.html');
const OUTPUT_HTML_PATH = path.join(RENDERER_DIR, 'index.html');
const DIST_DIR = path.join(RENDERER_DIR, 'dist');

const INCLUDE_RE = /^([ \t]*)<!--\s*@include\s+([^\s]+)\s*-->[ \t]*$/gm;

function resolveIncludes(filePath, seen = new Set()) {
    const absPath = path.resolve(filePath);
    if (seen.has(absPath)) {
        throw new Error(`Cycle d'inclusion HTML détecté : ${path.relative(ROOT, absPath)}`);
    }
    if (!fs.existsSync(absPath)) {
        throw new Error(`Partial HTML introuvable : ${path.relative(ROOT, absPath)}`);
    }

    const nextSeen = new Set(seen);
    nextSeen.add(absPath);

    const raw = fs.readFileSync(absPath, 'utf8');
    return raw.replace(INCLUDE_RE, (_match, _indent, relTarget) => {
        const targetPath = path.resolve(RENDERER_DIR, relTarget);
        if (!targetPath.startsWith(RENDERER_DIR + path.sep)) {
            throw new Error(`Inclusion HTML hors de src/renderer refusée : ${relTarget}`);
        }
        return resolveIncludes(targetPath, nextSeen).trimEnd();
    });
}

function buildHtml() {
    const assembled = resolveIncludes(TEMPLATE_PATH);
    const banner = '<!-- GENERATED FILE - edit src/renderer/index.template.html & src/renderer/views/ -->\n';
    fs.writeFileSync(OUTPUT_HTML_PATH, banner + assembled, 'utf8');
}

async function buildJs() {
    fs.mkdirSync(DIST_DIR, { recursive: true });
    const banner = {
        js: '// Copyright (C) 2026 kaz-SH\n// SPDX-License-Identifier: AGPL-3.0-or-later'
    };
    await Promise.all([
        esbuild.build({
            entryPoints: [path.join(RENDERER_DIR, 'js', 'main.js')],
            outfile: path.join(DIST_DIR, 'app.js'),
            bundle: true,
            format: 'iife',
            platform: 'browser',
            target: ['chrome130'],
            banner,
            logLevel: 'silent'
        }),
        esbuild.build({
            entryPoints: [path.join(RENDERER_DIR, 'js', 'prompt.js')],
            outfile: path.join(DIST_DIR, 'prompt.js'),
            bundle: true,
            format: 'iife',
            platform: 'browser',
            target: ['chrome130'],
            banner,
            logLevel: 'silent'
        })
    ]);
}

async function main() {
    const startedAt = Date.now();
    buildHtml();
    await buildJs();
    console.log(`[build-renderer] HTML + ES modules compilés en ${Date.now() - startedAt} ms.`);
}

if (require.main === module) {
    main().catch((err) => {
        console.error('[build-renderer] Erreur:', err.message);
        process.exit(1);
    });
}

module.exports = { resolveIncludes, buildHtml, buildJs };
