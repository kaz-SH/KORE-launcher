// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, dialog } = require('electron');

// Isoler les données en mode développement (`npm start`) pour ne jamais écraser le launcher installé
const hasCustomUserDataArg = process.argv.some((arg) => arg.startsWith('--user-data-dir'));
if (!app.isPackaged && !hasCustomUserDataArg) {
    app.setPath('userData', path.join(app.getPath('appData'), 'kore-launcher-dev'));
}

const shsp = require('../sftp/ShspManager');
const i18n = require('../i18n');
const { loadConfig, purgeLegacyPasswordConfig } = require('../security');
const { state, safeSend } = require('./state');
const { isRecoverableNetworkError } = require('./sshErrors');
const { resolveJavaPath } = require('./java');
const { cleanupLegacyArtifacts } = require('./configImport');

const { registerWindowHandlers } = require('./ipc/window');
const { registerStatusHandlers } = require('./ipc/status');
const { registerModpackHandlers } = require('./ipc/modpacks');
const { registerAuthHandlers } = require('./ipc/auth');
const { registerGameHandlers } = require('./ipc/game');
const { registerNetworkHandlers } = require('./ipc/network');
const { registerUpdateHandlers } = require('./ipc/updates');
const { registerAdminHandlers } = require('./ipc/admin');

// Relayer les événements de progression SFTP vers le renderer
shsp.on('progress', (data) => {
    safeSend('upload-progress', data);
});

process.on('unhandledRejection', (reason) => {
    console.error('[Main] Unhandled Rejection:', reason);
    const msg = reason && reason.message ? reason.message : String(reason);
    safeSend('log', i18n.t('errors.sysWarning', { message: msg }));
});

process.on('uncaughtException', (err) => {
    console.error('[Main] Uncaught Exception:', err);
    if (isRecoverableNetworkError(err)) {
        const msg = err && err.message ? err.message : String(err);
        safeSend('log', i18n.t('errors.internal', { message: msg }));
        return;
    }

    const message = err && err.stack ? err.stack : String(err);
    if (app.isReady()) {
        try {
            dialog.showErrorBox('Erreur critique — KORE Launcher', message);
        } catch (_) {}
    }
    app.exit(1);
});

function createWindow() {
    state.mainWindow = new BrowserWindow({
        width: 900,
        height: 600,
        frame: false,
        transparent: true,
        titleBarStyle: 'hidden',
        useContentSize: true,
        resizable: false,
        webPreferences: {
            preload: path.join(__dirname, '..', 'preload', 'main.js'),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            devTools: !app.isPackaged
        }
    });

    if (app.isPackaged) {
        state.mainWindow.webContents.on('before-input-event', (event, input) => {
            const key = (input.key || '').toLowerCase();
            if (key === 'f12' || ((input.control || input.meta) && input.shift && (key === 'i' || key === 'j' || key === 'c'))) {
                event.preventDefault();
            }
        });
    }

    state.mainWindow.webContents.on('did-start-navigation', () => {
        state.isAdminUnlocked = false;
    });

    state.mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

    state.mainWindow.on('closed', () => {
        state.mainWindow = null;
    });
}

// Enregistrement de tous les handlers IPC
const ctx = { state, shsp };
registerWindowHandlers(ctx);
registerStatusHandlers(ctx);
registerModpackHandlers(ctx);
registerAuthHandlers(ctx);
registerGameHandlers(ctx);
registerNetworkHandlers(ctx);
registerUpdateHandlers(ctx);
registerAdminHandlers(ctx);

app.disableHardwareAcceleration();

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
    if (state.clientNetworkClient) {
        state.clientNetworkClient.stop().catch(() => {});
        state.clientNetworkClient = null;
    }
    if (state.hostNetworkClient) {
        state.hostNetworkClient.stop().catch(() => {});
        state.hostNetworkClient = null;
    }
});

app.on('activate', () => {
    if (state.mainWindow === null) createWindow();
});

app.whenReady().then(async () => {
    i18n.init(app.getPath('userData'), app.getLocale());
    cleanupLegacyArtifacts();

    const purgeRes = purgeLegacyPasswordConfig();
    state.wasLegacyPasswordConfigPurged = Boolean(purgeRes && purgeRes.purged);
    if (state.wasLegacyPasswordConfigPurged) {
        console.log('[Sécurité] Anciens identifiants par mot de passe supprimés automatiquement.');
    }

    const config = loadConfig();
    if (config) {
        shsp.reloadConfig();
    }

    createWindow();

    const modpacksRoot = path.join(app.getPath('userData'), 'modpacks');
    if (!fs.existsSync(modpacksRoot)) {
        fs.mkdirSync(modpacksRoot, { recursive: true });
    }

    resolveJavaPath();

    setTimeout(async () => {
        if (!loadConfig()) return;
        try {
            await shsp.checkMigrationNeeded();
        } catch (e) {
            console.error('Migration Failed:', e);
        }
    }, 5000);
});
