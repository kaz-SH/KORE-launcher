// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const { app, ipcMain, dialog } = require('electron');
const {
    loadConfig,
    saveConfig,
    getPublicConfig,
    sealConfigBundle
} = require('../../security');
const { importConfigFromFile } = require('../configImport');
const { writeServerCommand, log, serverLog } = require('../state');
const i18n = require('../../i18n');

function registerAdminHandlers({ state, shsp }) {
    ipcMain.on('admin-session-lock', () => {
        state.isAdminUnlocked = false;
    });

    ipcMain.handle('import-new-config', async () => {
        try {
            const filePaths = dialog.showOpenDialogSync(state.mainWindow, {
                title: i18n.t('dialog.importTitle'),
                filters: [{ name: i18n.t('dialog.importFilter'), extensions: ['kore', 'json'] }],
                properties: ['openFile']
            });

            if (!filePaths || filePaths.length === 0) {
                return { success: false, cancelled: true };
            }

            const selectedPath = filePaths[0];
            const res = await importConfigFromFile(selectedPath, state.mainWindow);
            if (res.cancelled) return { success: false, cancelled: true };

            log(`Configuration SSH importée (${res.authMethod === 'ssh-key' ? 'Clé SSH' : 'Mot de passe'}, coffre DPAPI).`);
            return { success: true, authMethod: res.authMethod, wasSealed: res.wasSealed };
        } catch (e) {
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('get-config', () => {
        return getPublicConfig(loadConfig());
    });

    ipcMain.handle('get-i18n', () => {
        return i18n.getBundle();
    });

    ipcMain.handle('set-language', (_event, lang) => {
        return { success: true, lang: i18n.setLanguage(lang) };
    });

    ipcMain.handle('get-app-version', () => {
        return app.getVersion();
    });

    ipcMain.handle('verify-admin-pass', async (_event, payload) => {
        const isObj = payload && typeof payload === 'object';
        const inputPass = isObj ? String(payload.pass || '') : String(payload || '');
        const localOnly = isObj ? Boolean(payload.localOnly) : false;

        let remotePass = null;
        if (!localOnly && loadConfig()) {
            try {
                await shsp.ensureConnection();
                remotePass = await shsp.getRemoteAdminPassword();
            } catch (e) {
                console.error('Failed to check remote admin password:', e);
            }
        }

        let isValid = false;
        if (remotePass) {
            isValid = inputPass === remotePass;
        } else {
            const conf = loadConfig();
            const pass = (conf && conf.adminPassword) ? conf.adminPassword : 'admin';
            isValid = inputPass === pass;
        }

        if (isValid) state.isAdminUnlocked = true;
        return isValid;
    });

    ipcMain.handle('save-config', async (_event, partialConfig) => {
        if (!state.isAdminUnlocked) {
            throw new Error(i18n.t('admin.accessRequiredConfig'));
        }
        const existing = loadConfig();
        if (!existing) {
            throw new Error(i18n.t('errors.noExistingConfig'));
        }

        const updated = { ...existing };
        if (partialConfig && typeof partialConfig.adminPassword === 'string') {
            updated.adminPassword = partialConfig.adminPassword;
        }
        if (partialConfig && typeof partialConfig.javaPath === 'string') {
            updated.javaPath = partialConfig.javaPath;
        }

        saveConfig(updated);
        log('Configuration mise à jour via Admin Panel.');
        shsp.reloadConfig();
        return { success: true };
    });

    ipcMain.handle('export-sealed-config', async (_event, { activationCode = '' } = {}) => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: i18n.t('admin.accessRequired') };
        }
        try {
            const current = loadConfig();
            if (!current) {
                return { success: false, message: i18n.t('errors.noConfigLoaded') };
            }
            if (!current.privateKey) {
                return {
                    success: false,
                    message: i18n.t('ssh.importLegacyBlocked')
                };
            }

            const sealed = sealConfigBundle(current, activationCode, { requireKeyOnly: true });
            const saveRes = await dialog.showSaveDialog(state.mainWindow, {
                title: i18n.t('dialog.exportTitle'),
                defaultPath: 'kore-config.kore',
                filters: [
                    { name: i18n.t('dialog.exportFilterSealed'), extensions: ['kore'] },
                    { name: i18n.t('dialog.exportFilterJson'), extensions: ['json'] }
                ]
            });

            if (saveRes.canceled || !saveRes.filePath) {
                return { success: false, cancelled: true };
            }

            fs.writeFileSync(saveRes.filePath, JSON.stringify(sealed, null, 2), 'utf8');
            log(`ADMIN: Configuration SSH scellée exportée (${path.basename(saveRes.filePath)}).`);
            return {
                success: true,
                filePath: saveRes.filePath,
                requiresCode: sealed.requiresCode
            };
        } catch (e) {
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('save-remote-admin-pass', async (_event, newPass) => {
        try {
            log('Mise à jour du mot de passe admin distant...');
            await shsp.ensureConnection();
            await shsp.updateRemoteAdminPassword(newPass);
            return { success: true };
        } catch (e) {
            log('Erreur MAJ mot de passe distant: ' + e.message);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('upload-custom-save', async (_event, sourcePath) => {
        if (!shsp.currentModpack) throw new Error(i18n.t('modpack.noneSelectedCreate'));
        if (state.isProcessing) return { success: false, message: 'Occupé.' };
        state.isProcessing = true;
        try {
            log(`ADMIN: Upload Sauvegarde Manuelle depuis ${sourcePath}...`);
            await shsp.ensureConnection();
            await shsp.uploadCustomSave(sourcePath);
            state.isProcessing = false;
            return { success: true };
        } catch (e) {
            state.isProcessing = false;
            throw e;
        }
    });

    ipcMain.handle('list-remote-mods', async () => {
        if (!shsp.currentModpack) return [];
        await shsp.ensureConnection();
        return await shsp.listRemoteMods();
    });

    ipcMain.handle('delete-remote-mod', async (_event, filename) => {
        if (!shsp.currentModpack) throw new Error(i18n.t('modpack.noneSelectedCreate'));
        log(`ADMIN: Suppression mod ${filename}...`);
        await shsp.ensureConnection();
        await shsp.deleteRemoteMod(filename);
        return { success: true };
    });

    ipcMain.handle('update-modpack-info', async (_event, { mc, forge, modpack, loader }) => {
        if (!shsp.currentModpack) throw new Error(i18n.t('modpack.noneSelectedCreate'));
        try {
            log('ADMIN: Mise à jour versions...');
            await shsp.ensureConnection();
            await shsp.updateVersions(mc, forge, modpack, loader || null);
        } catch (e) {
            log('Erreur update versions: ' + e.message);
            throw e;
        }
        return { success: true };
    });

    ipcMain.handle('delete-remote-modpack', async (_event, modpackName) => {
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
            return { success: false, message: i18n.t('server.stopBeforeAction') };
        }
        try {
            const res = await shsp.deleteRemoteModpack(target);
            log(`ADMIN: Modpack supprimé sur le serveur : "${res.name}".`);
            return { success: true, name: res.name };
        } catch (e) {
            log(`ADMIN: Erreur suppression modpack "${target}": ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('get-remote-disk-space', async () => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: i18n.t('admin.accessRequired') };
        }
        try {
            const res = await shsp.getRemoteDiskSpace();
            return { success: true, ...res };
        } catch (e) {
            log(`ADMIN: Erreur lecture espace disque VM: ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('list-remote-saves', async () => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: i18n.t('admin.accessRequired') };
        }
        if (!shsp.currentModpack) {
            return { success: true, activeVersion: 0, saves: [] };
        }
        try {
            const res = await shsp.listRemoteSaves();
            return { success: true, ...res };
        } catch (e) {
            log(`ADMIN: Erreur lecture sauvegardes: ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('rollback-remote-save', async (_event, saveId) => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: i18n.t('admin.accessRequired') };
        }
        if (!shsp.currentModpack) {
            return { success: false, message: i18n.t('modpack.noneSelected') };
        }
        if (state.isServerProcessing && state.activeServerModpack === shsp.currentModpack) {
            return { success: false, message: i18n.t('errors.stopBeforeRollback') };
        }
        try {
            const res = await shsp.rollbackRemoteSave(saveId);
            log(`ADMIN: Rollback effectué sur "${shsp.currentModpack}" -> sauvegarde${res.activeVersion}.`);
            return res;
        } catch (e) {
            log(`ADMIN: Erreur rollback sauvegarde${saveId}: ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('delete-remote-save', async (_event, saveId) => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: i18n.t('admin.accessRequired') };
        }
        if (!shsp.currentModpack) {
            return { success: false, message: i18n.t('modpack.noneSelected') };
        }
        if (state.isServerProcessing && state.activeServerModpack === shsp.currentModpack) {
            return { success: false, message: i18n.t('errors.stopBeforeDeleteSave') };
        }
        try {
            const res = await shsp.deleteRemoteSave(saveId);
            log(`ADMIN: Sauvegarde supprimée sur "${shsp.currentModpack}" : sauvegarde${res.deletedId}.`);
            return res;
        } catch (e) {
            log(`ADMIN: Erreur suppression sauvegarde${saveId}: ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('read-server-properties', async () => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: i18n.t('admin.accessRequired') };
        }
        if (!shsp.currentModpack) {
            return { success: true, saveVersion: 0, exists: false, content: '' };
        }
        try {
            const res = await shsp.readServerProperties();
            return { success: true, ...res };
        } catch (e) {
            log(`ADMIN: Erreur lecture server.properties: ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('save-server-properties', async (_event, content) => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: i18n.t('admin.accessRequired') };
        }
        if (!shsp.currentModpack) {
            return { success: false, message: i18n.t('modpack.noneSelected') };
        }
        if (state.isServerProcessing && state.activeServerModpack === shsp.currentModpack) {
            return { success: false, message: i18n.t('errors.stopBeforeProps') };
        }
        try {
            const res = await shsp.saveServerProperties(content);
            log(`ADMIN: server.properties enregistré sur "${shsp.currentModpack}" (sauvegarde${res.saveVersion}).`);
            return res;
        } catch (e) {
            log(`ADMIN: Erreur sauvegarde server.properties: ${e.message}`);
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('upload-mods', async (_event, filePaths) => {
        if (!shsp.currentModpack) throw new Error(i18n.t('modpack.noneSelectedCreate'));
        if (state.isProcessing) return { success: false, message: 'Occupé.' };
        state.isProcessing = true;
        try {
            log(`ADMIN: Upload de ${filePaths.length} mods client...`);
            await shsp.ensureConnection();
            await shsp.uploadMods(filePaths);
            state.isProcessing = false;
            return { success: true };
        } catch (e) {
            state.isProcessing = false;
            throw e;
        }
    });

    ipcMain.handle('list-remote-server-mods', async () => {
        if (!shsp.currentModpack) return { mods: [], saveVersion: 0 };
        await shsp.ensureConnection();
        return await shsp.listRemoteServerMods();
    });

    ipcMain.handle('delete-remote-server-mod', async (_event, filename) => {
        if (!shsp.currentModpack) throw new Error('Aucun modpack sélectionné. Créez d\'abord un modpack.');
        log(`ADMIN: Suppression mod serveur ${filename}...`);
        await shsp.ensureConnection();
        await shsp.deleteRemoteServerMod(filename);
        return { success: true };
    });

    ipcMain.handle('upload-server-mods', async (_event, filePaths) => {
        if (!shsp.currentModpack) throw new Error(i18n.t('modpack.noneSelectedCreate'));
        if (state.isProcessing) return { success: false, message: i18n.t('server.busy') };
        state.isProcessing = true;
        try {
            log(`ADMIN: Upload de ${filePaths.length} mods serveur...`);
            await shsp.ensureConnection();
            await shsp.uploadServerMods(filePaths);
            state.isProcessing = false;
            return { success: true };
        } catch (e) {
            state.isProcessing = false;
            throw e;
        }
    });

    ipcMain.handle('get-remote-console-logs', async () => {
        if (!state.isAdminUnlocked) {
            return { success: false, message: i18n.t('admin.accessRequired') };
        }
        if (!shsp.currentModpack) {
            return { success: true, status: 'no-modpack', modpack: null, content: '' };
        }
        if (state.isServerProcessing && state.activeServerModpack === shsp.currentModpack) {
            return {
                success: true,
                status: 'local-host',
                modpack: shsp.currentModpack,
                content: state.localServerLogLines.join('\n')
            };
        }
        try {
            const res = await shsp.readLiveServerLog(shsp.currentModpack);
            return { success: true, modpack: shsp.currentModpack, ...res };
        } catch (e) {
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('send-remote-command', async (_event, cmd) => {
        if (!shsp.currentModpack) throw new Error('Aucun modpack sélectionné. Créez d\'abord un modpack.');
        if (state.isServerProcessing && state.activeServerModpack === shsp.currentModpack && state.serverProcess) {
            if (!writeServerCommand(cmd)) {
                throw new Error(i18n.t('errors.localConsoleUnavailable'));
            }
            serverLog(`> ${cmd}`);
            return { success: true, mode: 'local' };
        }
        log(`ADMIN: Envoi commande distante "${cmd}"...`);
        await shsp.ensureConnection();
        await shsp.sendRemoteCommand(cmd);
        return { success: true, mode: 'remote' };
    });
}

module.exports = { registerAdminHandlers };
