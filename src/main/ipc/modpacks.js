// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const { ipcMain, shell } = require('electron');
const { log } = require('../state');
const i18n = require('../../i18n');

function registerModpackHandlers({ state, shsp }) {
    ipcMain.handle('list-modpacks', async () => {
        try {
            await shsp.ensureConnection();
            return await shsp.listModpacks();
        } catch (e) {
            console.error(e);
            return [];
        }
    });

    ipcMain.handle('check-modpack-installed', async (_event, name) => {
        if (!name) return false;
        try {
            const packPath = shsp.getLocalModpackPath(name);
            const markerPath = path.join(packPath, 'installed_pack.txt');
            return fs.existsSync(packPath) && fs.existsSync(markerPath);
        } catch (e) {}
        return false;
    });

    ipcMain.handle('open-modpack-folder', async (_event, name) => {
        if (!name) return { success: false, message: i18n.t('modpack.noneSelected') };
        try {
            const minecraftPath = shsp.getLocalMinecraftPath(name);
            if (!fs.existsSync(minecraftPath)) {
                fs.mkdirSync(minecraftPath, { recursive: true });
            }
            shell.openPath(minecraftPath);
            return { success: true };
        } catch (e) {
            log('Erreur ouverture dossier: ' + e.message);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('delete-local-modpack', async (_event, name) => {
        if (!name) return { success: false, message: i18n.t('modpack.noneSelected') };
        log(`Tentative de suppression locale du modpack: ${name}`);

        const packPath = shsp.getLocalModpackPath(name);
        if (!fs.existsSync(packPath)) {
            log(`Modpack "${name}" introuvable localement. Rien à faire.`);
            return { success: true, message: i18n.t('modpack.alreadyUninstalled') };
        }

        try {
            fs.rmSync(packPath, { recursive: true, force: true });
            log(`Modpack "${name}" supprimé localement.`);
            return { success: true };
        } catch (e) {
            log(`Erreur suppression modpack: ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('set-modpack', (_event, name) => {
        shsp.setModpack(name);
        log(`Modpack actif: ${shsp.currentModpack || 'Aucun'}`);
        return { success: true };
    });

    ipcMain.handle('create-modpack', async (_event, { name, loader }) => {
        try {
            await shsp.createModpack(name, loader);
            return { success: true };
        } catch (e) {
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('force-unlock-modpack', async (_event, modpackName) => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: i18n.t('admin.accessRequired') };
        }
        const target = (typeof modpackName === 'string' && modpackName.trim())
            ? modpackName.trim()
            : shsp.currentModpack;
        if (!target) {
            return { success: false, message: i18n.t('modpack.noneSelected') };
        }
        if (state.isServerProcessing && state.activeServerModpack === target) {
            return { success: false, message: i18n.t('server.localHostingLock') };
        }
        try {
            const res = await shsp.forceUnlockModpack(target);
            log(`ADMIN: Déblocage session "${target}" (${res.removedFiles.length > 0 ? res.removedFiles.join(', ') : 'aucun verrou trouvé'}).`);
            return { success: true, modpack: target, hadLock: res.hadLock, removedFiles: res.removedFiles };
        } catch (e) {
            log(`ADMIN: Erreur suppression verrou "${target}": ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('get-modpack-version', async () => {
        if (!shsp.currentModpack) return '—';
        try {
            await shsp.ensureConnection();
            return await shsp.getModpackVersion();
        } catch (e) {
            console.error('Failed to get modpack version:', e);
            return 'Inconnu';
        }
    });

    ipcMain.handle('get-all-versions', async () => {
        if (!shsp.currentModpack) return { mc: '', forge: '', modpack: '', loader: 'forge' };
        try {
            await shsp.ensureConnection();
            const mc = await shsp.getRemoteMcVersion();
            const forge = await shsp.getRemoteForgeFilename();
            const modpack = await shsp.getModpackVersion();
            const loader = await shsp.getRemoteLoaderType();
            return { mc, forge, modpack, loader };
        } catch (e) {
            return { mc: '', forge: '', modpack: '', loader: 'forge' };
        }
    });
}

module.exports = { registerModpackHandlers };
