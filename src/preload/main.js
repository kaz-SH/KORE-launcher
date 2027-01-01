// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const ALLOWED_SEND_CHANNELS = new Set([
    'window-min',
    'window-max',
    'window-close',
    'server-command',
    'open-logs-folder',
    'admin-session-lock'
]);

const ALLOWED_INVOKE_CHANNELS = new Set([
    'check-maintenance-status',
    'toggle-maintenance',
    'check-force-ssh-relay',
    'toggle-force-ssh-relay',
    'check-lock-status',
    'check-ssh-status',
    'list-modpacks',
    'check-modpack-installed',
    'open-modpack-folder',
    'delete-local-modpack',
    'set-modpack',
    'create-modpack',
    'delete-remote-modpack',
    'force-unlock-modpack',
    'list-remote-saves',
    'rollback-remote-save',
    'delete-remote-save',
    'read-server-properties',
    'save-server-properties',
    'get-modpack-version',
    'get-all-versions',
    'kill-client',
    'login-ms',
    'login-offline',
    'logout',
    'start-local-server',
    'launch-client',
    'stop-and-sync',
    'import-new-config',
    'get-config',
    'get-i18n',
    'set-language',
    'get-app-version',
    'verify-admin-pass',
    'save-config',
    'save-remote-admin-pass',
    'upload-custom-save',
    'check-p2p-status',
    'start-p2p-join',
    'check-update',
    'perform-update',
    'list-launcher-updates',
    'upload-launcher-update',
    'delete-launcher-update',
    'list-remote-mods',
    'delete-remote-mod',
    'update-modpack-info',
    'upload-mods',
    'list-remote-server-mods',
    'delete-remote-server-mod',
    'upload-server-mods',
    'send-remote-command',
    'export-sealed-config',
    'get-remote-disk-space',
    'get-remote-console-logs'
]);

const ALLOWED_ON_CHANNELS = new Set([
    'log',
    'server-log',
    'client-progress',
    'client-download-details',
    'update-progress',
    'launcher-update-upload-progress',
    'upload-progress',
    'server-syncing',
    'client-launched',
    'client-closed',
    'server-stopped',
    'p2p-host-ready'
]);

contextBridge.exposeInMainWorld('koreApi', {
    send(channel, ...args) {
        if (!ALLOWED_SEND_CHANNELS.has(channel)) {
            throw new Error(`Canal IPC send non autorisé : ${channel}`);
        }
        ipcRenderer.send(channel, ...args);
    },
    invoke(channel, ...args) {
        if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
            return Promise.reject(new Error(`Canal IPC invoke non autorisé : ${channel}`));
        }
        return ipcRenderer.invoke(channel, ...args);
    },
    on(channel, listener) {
        if (!ALLOWED_ON_CHANNELS.has(channel)) {
            throw new Error(`Canal IPC on non autorisé : ${channel}`);
        }
        const wrapped = (_event, ...args) => listener({}, ...args);
        ipcRenderer.on(channel, wrapped);
        return () => ipcRenderer.removeListener(channel, wrapped);
    },
    getPathForFile(file) {
        if (!file) return '';
        if (webUtils && typeof webUtils.getPathForFile === 'function') {
            return webUtils.getPathForFile(file);
        }
        return file.path || '';
    },
    dirname(filePath) {
        if (!filePath || typeof filePath !== 'string') return '';
        const cleaned = filePath.replace(/[\\/]+$/, '');
        const idx = Math.max(cleaned.lastIndexOf('\\'), cleaned.lastIndexOf('/'));
        return idx > 0 ? cleaned.slice(0, idx) : cleaned;
    }
});
