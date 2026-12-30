// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const { ipcMain } = require('electron');
const { loadConfig } = require('../../security');
const { classifySshError } = require('../sshErrors');
const { log } = require('../state');

function registerStatusHandlers({ state, shsp }) {
    ipcMain.handle('check-maintenance-status', async () => {
        try {
            return await shsp.checkMaintenanceMode();
        } catch (e) {
            return { active: false };
        }
    });

    ipcMain.handle('toggle-maintenance', async (_event, { active, time }) => {
        try {
            await shsp.setMaintenanceMode(active, time);
            return { success: true };
        } catch (e) {
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('check-force-ssh-relay', async () => {
        try {
            const active = await shsp.checkForceSshRelay();
            return { active };
        } catch (e) {
            return { active: false };
        }
    });

    ipcMain.handle('toggle-force-ssh-relay', async (_event, { active }) => {
        try {
            await shsp.setForceSshRelay(Boolean(active));
            log(`ADMIN: Forçage du relais Reverse SSH ${active ? 'activé' : 'désactivé'}.`);
            return { success: true };
        } catch (e) {
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('check-ssh-status', async () => {
        const cfg = loadConfig();
        if (!cfg) {
            if (state.wasLegacyPasswordConfigPurged) {
                return {
                    connected: false,
                    reason: 'legacy-purged',
                    badge: 'Mise à jour de sécurité',
                    message: 'Vos anciens identifiants par mot de passe ont été supprimés automatiquement. Chargez le nouveau fichier de configuration (.kore) avec clé SSH fourni par votre administrateur.',
                    detail: ''
                };
            }
            return {
                connected: false,
                reason: 'no-config',
                badge: 'Aucune configuration',
                message: 'Aucun fichier de configuration SSH n\'est enregistré. Chargez votre fichier .kore ou config.json.',
                detail: ''
            };
        }

        try {
            await shsp.testConnection(cfg, 7000);
            return { connected: true };
        } catch (err) {
            const info = classifySshError(err);
            return {
                connected: false,
                ...info
            };
        }
    });

    ipcMain.handle('check-lock-status', async () => {
        if (!loadConfig()) {
            return { locked: true, isHost: false, sshError: true };
        }
        if (state.isServerProcessing) {
            return { locked: true, isHost: true, isSyncing: state.isFinalizingServer || state.isStoppingServer };
        }
        if (state.isClientProcessing) {
            return { locked: state.lastLockState, isHost: false };
        }
        try {
            const locked = await shsp.checkLock();
            state.lastLockState = locked;
            return { locked, isHost: false };
        } catch (e) {
            return { locked: true, isHost: false, sshError: true };
        }
    });
}

module.exports = { registerStatusHandlers };
