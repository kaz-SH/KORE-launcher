// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const { ipcMain, shell } = require('electron');
const { safeSend, writeServerCommand, log } = require('../state');

function registerWindowHandlers({ state, shsp }) {
    ipcMain.on('window-min', () => {
        if (state.mainWindow && !state.mainWindow.isDestroyed()) state.mainWindow.minimize();
    });

    ipcMain.on('window-max', () => {
        if (!state.mainWindow || state.mainWindow.isDestroyed()) return;
        if (state.mainWindow.isMaximized()) state.mainWindow.unmaximize();
        else state.mainWindow.maximize();
    });

    ipcMain.on('window-close', () => {
        if (state.isServerProcessing && state.serverProcess) {
            if (!state.isStoppingServer) {
                state.isStoppingServer = true;
                safeSend('server-syncing', { phase: 'stopping' });
                log('Fermeture demandée. Arrêt du serveur et synchronisation en cours...');
                writeServerCommand('stop');
            } else {
                log('Arrêt du serveur et synchronisation déjà en cours, veuillez patienter...');
            }
        } else if (state.isFinalizingServer) {
            log('Synchronisation de la sauvegarde en cours, veuillez patienter avant de fermer...');
        } else if (state.mainWindow && !state.mainWindow.isDestroyed()) {
            state.mainWindow.close();
        }
    });

    ipcMain.on('open-logs-folder', () => {
        if (!shsp.currentModpack) return;
        const localMinecraftDir = shsp.getLocalMinecraftPath();
        const logsPath = path.join(localMinecraftDir, 'logs');
        if (!fs.existsSync(logsPath)) {
            shell.openPath(localMinecraftDir);
        } else {
            shell.openPath(logsPath);
        }
    });
}

module.exports = { registerWindowHandlers };
