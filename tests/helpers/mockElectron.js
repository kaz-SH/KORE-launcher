// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

let currentUserDataDir = path.join(os.tmpdir(), 'kore-unit-test-userdata');
let installed = false;
const originalLoad = Module._load;

const fakeElectron = {
    app: {
        getPath(name) {
            if (name === 'userData' || name === 'appData' || name === 'temp') {
                return currentUserDataDir;
            }
            return currentUserDataDir;
        },
        getVersion() {
            return '10.6.2';
        },
        getLocale() {
            return 'fr-FR';
        },
        isReady() {
            return true;
        },
        isPackaged: false
    },
    safeStorage: {
        isEncryptionAvailable() {
            return false;
        },
        encryptString(str) {
            return Buffer.from(String(str), 'utf8');
        },
        decryptString(buf) {
            return Buffer.from(buf).toString('utf8');
        }
    },
    ipcMain: {
        on() {},
        handle() {},
        removeListener() {}
    },
    BrowserWindow: class {},
    dialog: {
        showErrorBox() {},
        showOpenDialogSync() { return []; },
        async showSaveDialog() { return { canceled: true }; }
    },
    shell: {
        openPath() {}
    }
};

function installMockElectron(userDataDir) {
    if (userDataDir) currentUserDataDir = userDataDir;
    if (!installed) {
        installed = true;
        Module._load = function (request, parent, isMain) {
            if (request === 'electron') {
                return fakeElectron;
            }
            return originalLoad.call(this, request, parent, isMain);
        };
    }
    return fakeElectron;
}

function setUserDataDir(dir) {
    currentUserDataDir = dir;
}

module.exports = {
    installMockElectron,
    setUserDataDir,
    fakeElectron
};
