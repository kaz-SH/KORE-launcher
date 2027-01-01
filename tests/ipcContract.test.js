// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const preloadPath = path.join(repoRoot, 'src', 'preload', 'main.js');
const ipcDir = path.join(repoRoot, 'src', 'main', 'ipc');
const mainDir = path.join(repoRoot, 'src', 'main');
const rendererJsDir = path.join(repoRoot, 'src', 'renderer', 'js');

function walkJs(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walkJs(full);
        return entry.name.endsWith('.js') ? [full] : [];
    });
}

function extractSetChannels(source, constName) {
    const regex = new RegExp(`const\\s+${constName}\\s*=\\s*new\\s+Set\\(\\[([\\s\\S]*?)\\]\\);`);
    const match = source.match(regex);
    assert.ok(match, `Set ${constName} introuvable dans preload/main.js`);
    return [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

function loadContract() {
    const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
    const sendChannels = new Set(extractSetChannels(preloadSrc, 'ALLOWED_SEND_CHANNELS'));
    const invokeChannels = new Set(extractSetChannels(preloadSrc, 'ALLOWED_INVOKE_CHANNELS'));
    const onChannels = new Set(extractSetChannels(preloadSrc, 'ALLOWED_ON_CHANNELS'));

    const registeredOn = new Set();
    const registeredHandle = new Set();
    for (const file of fs.readdirSync(ipcDir).filter((f) => f.endsWith('.js'))) {
        const content = fs.readFileSync(path.join(ipcDir, file), 'utf8');
        for (const m of content.matchAll(/ipcMain\.on\(\s*['"]([^'"]+)['"]/g)) registeredOn.add(m[1]);
        for (const m of content.matchAll(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)) registeredHandle.add(m[1]);
    }

    return { sendChannels, invokeChannels, onChannels, registeredOn, registeredHandle };
}

test('every preload IPC channel has a matching ipcMain handler in src/main/ipc/*.js', () => {
    const { sendChannels, invokeChannels, registeredOn, registeredHandle } = loadContract();
    assert.ok(sendChannels.size > 0);
    assert.ok(invokeChannels.size > 0);

    const missingSend = [...sendChannels].filter((ch) => !registeredOn.has(ch));
    const missingInvoke = [...invokeChannels].filter((ch) => !registeredHandle.has(ch));

    assert.deepEqual(missingSend, [], `Canaux send sans ipcMain.on : ${missingSend.join(', ')}`);
    assert.deepEqual(missingInvoke, [], `Canaux invoke sans ipcMain.handle : ${missingInvoke.join(', ')}`);
});

test('every ipcMain handler in src/main/ipc/*.js is allowlisted in preload/main.js', () => {
    const { sendChannels, invokeChannels, registeredOn, registeredHandle } = loadContract();

    const orphanOn = [...registeredOn].filter((ch) => !sendChannels.has(ch));
    const orphanHandle = [...registeredHandle].filter((ch) => !invokeChannels.has(ch));

    assert.deepEqual(orphanOn, [], `Handlers ipcMain.on non whitelistés : ${orphanOn.join(', ')}`);
    assert.deepEqual(orphanHandle, [], `Handlers ipcMain.handle non whitelistés : ${orphanHandle.join(', ')}`);
});

test('every safeSend event emitted in src/main/ is allowlisted in ALLOWED_ON_CHANNELS', () => {
    const { onChannels } = loadContract();
    const emitted = new Set();

    for (const file of walkJs(mainDir)) {
        const content = fs.readFileSync(file, 'utf8');
        for (const m of content.matchAll(/safeSend\(\s*['"]([^'"]+)['"]/g)) {
            emitted.add(m[1]);
        }
    }

    const missing = [...emitted].filter((ch) => !onChannels.has(ch));
    assert.deepEqual(missing, [], `Événements safeSend non whitelistés : ${missing.join(', ')}`);
});

test('every ipc.invoke/send/on call in src/renderer/js/ is allowlisted in preload/main.js', () => {
    const { sendChannels, invokeChannels, onChannels } = loadContract();
    const bad = [];

    for (const file of walkJs(rendererJsDir)) {
        const content = fs.readFileSync(file, 'utf8');
        const rel = path.relative(repoRoot, file);
        for (const m of content.matchAll(/\bipc\.invoke\(\s*['"]([^'"]+)['"]/g)) {
            if (!invokeChannels.has(m[1])) bad.push(`${rel}: invoke('${m[1]}')`);
        }
        for (const m of content.matchAll(/\bipc\.send\(\s*['"]([^'"]+)['"]/g)) {
            if (!sendChannels.has(m[1])) bad.push(`${rel}: send('${m[1]}')`);
        }
        for (const m of content.matchAll(/\bipc\.on\(\s*['"]([^'"]+)['"]/g)) {
            if (!onChannels.has(m[1])) bad.push(`${rel}: on('${m[1]}')`);
        }
    }

    assert.deepEqual(bad, [], `Appels IPC renderer non whitelistés : ${bad.join(', ')}`);
});
