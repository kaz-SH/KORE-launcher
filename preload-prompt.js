// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('korePrompt', {
    submit(code) {
        ipcRenderer.send('kore-activation-code-response', { cancelled: false, code: String(code || '') });
    },
    cancel() {
        ipcRenderer.send('kore-activation-code-response', { cancelled: true, code: '' });
    },
    getI18n() {
        return ipcRenderer.invoke('get-i18n');
    },
    onError(callback) {
        ipcRenderer.on('kore-activation-code-error', (_e, msg) => callback(msg));
    }
});
