// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const preloadPath = path.resolve(__dirname, '..', 'src', 'preload', 'main.js');
const ipcDir = path.resolve(__dirname, '..', 'src', 'main', 'ipc');

function extractSetChannels(source, constName) {
    const regex = new RegExp(`const\\s+${constName}\\s*=\\s*new\\s+Set\\(\\[([\\s\\S]*?)\\]\\);`);
    const match = source.match(regex);
    assert.ok(match, `Set ${constName} introuvable dans preload/main.js`);
    return [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

test('every preload IPC channel has a matching ipcMain handler in src/main/ipc/*.js', () => {
    const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
    const sendChannels = extractSetChannels(preloadSrc, 'ALLOWED_SEND_CHANNELS');
    const invokeChannels = extractSetChannels(preloadSrc, 'ALLOWED_INVOKE_CHANNELS');

    assert.ok(sendChannels.length > 0, 'ALLOWED_SEND_CHANNELS ne doit pas être vide');
    assert.ok(invokeChannels.length > 0, 'ALLOWED_INVOKE_CHANNELS ne doit pas être vide');

    const ipcFiles = fs.readdirSync(ipcDir).filter((f) => f.endsWith('.js'));
    assert.ok(ipcFiles.length > 0, 'Aucun module dans src/main/ipc/');

    const registeredOn = new Set();
    const registeredHandle = new Set();

    for (const file of ipcFiles) {
        const content = fs.readFileSync(path.join(ipcDir, file), 'utf8');
        for (const m of content.matchAll(/ipcMain\.on\(\s*['"]([^'"]+)['"]/g)) {
            registeredOn.add(m[1]);
        }
        for (const m of content.matchAll(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)) {
            registeredHandle.add(m[1]);
        }
    }

    const missingSend = sendChannels.filter((ch) => !registeredOn.has(ch));
    const missingInvoke = invokeChannels.filter((ch) => !registeredHandle.has(ch));

    assert.deepEqual(missingSend, [], `Canaux send sans ipcMain.on : ${missingSend.join(', ')}`);
    assert.deepEqual(missingInvoke, [], `Canaux invoke sans ipcMain.handle : ${missingInvoke.join(', ')}`);
});
