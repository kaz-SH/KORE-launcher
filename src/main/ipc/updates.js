// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app, ipcMain } = require('electron');
const semver = require('semver');
const { safeSend, log } = require('../state');

function registerUpdateHandlers({ state, shsp }) {
    ipcMain.handle('check-update', async () => {
        try {
            const updateInfo = await shsp.checkUpdate();
            if (!updateInfo) return null;

            const remoteVersion = updateInfo.version;
            const targetFilename = updateInfo.filename;
            const localVersion = app.getVersion();

            log(`Update check: local=${localVersion}, remote=${remoteVersion} (file: ${targetFilename})`);

            if (semver.valid(localVersion) && semver.valid(remoteVersion)) {
                if (semver.gt(remoteVersion, localVersion)) {
                    state.pendingUpdateFilename = targetFilename;
                    return remoteVersion;
                }
            } else if (remoteVersion !== localVersion) {
                state.pendingUpdateFilename = targetFilename;
                return remoteVersion;
            }
            return null;
        } catch (e) {
            log(`Erreur check-update: ${e.message}`);
            return null;
        }
    });

    ipcMain.handle('perform-update', async () => {
        try {
            if (!state.pendingUpdateFilename) throw new Error('Aucune mise à jour en attente.');

            const updatePath = path.join(app.getPath('temp'), 'KORE-Setup.exe');
            if (fs.existsSync(updatePath)) fs.unlinkSync(updatePath);

            await shsp.downloadUpdate(updatePath, state.pendingUpdateFilename, (transferred, total) => {
                safeSend('update-progress', { transferred, total });
            });

            log('Mise à jour téléchargée. Lancement de l\'installation...');

            const installer = spawn(updatePath, [], {
                detached: true,
                stdio: 'ignore'
            });
            installer.unref();

            app.quit();
            return { success: true };
        } catch (e) {
            log(`Erreur perform-update: ${e.message}`);
            throw e;
        }
    });

    ipcMain.handle('list-launcher-updates', async () => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: 'Accès administrateur requis.' };
        }
        try {
            const res = await shsp.listLauncherUpdates();
            return { success: true, ...res };
        } catch (e) {
            log(`ADMIN: Erreur lecture launcher_update: ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('upload-launcher-update', async (_event, localPath) => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: 'Accès administrateur requis.' };
        }
        if (state.isUploadingLauncherUpdate) {
            return { success: false, message: 'Un envoi d\'exécutable est déjà en cours.' };
        }
        if (!localPath || typeof localPath !== 'string' || !fs.existsSync(localPath)) {
            return { success: false, message: 'Fichier introuvable sur cet ordinateur.' };
        }
        const filename = path.basename(localPath);
        if (!filename.toLowerCase().endsWith('.exe')) {
            return { success: false, message: 'Seuls les fichiers .exe sont acceptés.' };
        }

        state.isUploadingLauncherUpdate = true;
        const totalSize = fs.statSync(localPath).size;
        const startedAt = Date.now();
        let lastEmitAt = 0;

        try {
            log(`ADMIN: Envoi de la mise à jour launcher "${filename}"...`);
            safeSend('launcher-update-upload-progress', {
                filename,
                transferred: 0,
                total: totalSize,
                percent: 0,
                speedBytesPerSec: 0
            });

            await shsp.uploadLauncherUpdate(localPath, (transferred, total) => {
                const now = Date.now();
                if (transferred < total && now - lastEmitAt < 120) return;
                lastEmitAt = now;
                const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
                const speedBytesPerSec = transferred / elapsedSec;
                const percent = total > 0 ? Math.min(100, Math.round((transferred / total) * 100)) : 0;
                safeSend('launcher-update-upload-progress', {
                    filename,
                    transferred,
                    total,
                    percent,
                    speedBytesPerSec
                });
            });

            const totalElapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
            safeSend('launcher-update-upload-progress', {
                filename,
                transferred: totalSize,
                total: totalSize,
                percent: 100,
                speedBytesPerSec: totalSize / totalElapsedSec
            });

            log(`ADMIN: Exécutable "${filename}" envoyé dans launcher_update/.`);
            return { success: true, filename };
        } catch (e) {
            log(`ADMIN: Erreur envoi mise à jour launcher: ${e.message}`);
            return { success: false, message: e.message };
        } finally {
            state.isUploadingLauncherUpdate = false;
        }
    });

    ipcMain.handle('delete-launcher-update', async (_event, filename) => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: 'Accès administrateur requis.' };
        }
        if (!filename || typeof filename !== 'string') {
            return { success: false, message: 'Nom de fichier manquant.' };
        }
        try {
            const res = await shsp.deleteLauncherUpdate(filename);
            log(`ADMIN: Exécutable supprimé de launcher_update/: ${res.filename}`);
            return { success: true, filename: res.filename };
        } catch (e) {
            log(`ADMIN: Erreur suppression "${filename}": ${e.message}`);
            return { success: false, message: e.message };
        }
    });
}

module.exports = { registerUpdateHandlers };
