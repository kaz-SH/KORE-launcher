// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { saveConfig, parseImportedConfig, shredAndDeleteFile } = require('../security');
const shsp = require('../sftp/ShspManager');
const { state } = require('./state');

/**
 * Demande un code d'activation dans une fenêtre modale isolée lorsqu'un fichier .kore est protégé par code.
 */
function promptActivationCode(parentWindow = null, errorMessage = '') {
    return new Promise((resolve) => {
        let settled = false;
        const promptWin = new BrowserWindow({
            width: 420,
            height: 255,
            parent: parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
            modal: Boolean(parentWindow && !parentWindow.isDestroyed()),
            frame: false,
            transparent: true,
            resizable: false,
            minimizable: false,
            maximizable: false,
            alwaysOnTop: !parentWindow,
            webPreferences: {
                preload: path.join(__dirname, '..', 'preload', 'prompt.js'),
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
                devTools: false
            }
        });

        const finish = (result) => {
            if (settled) return;
            settled = true;
            ipcMain.removeListener('kore-activation-code-response', onResponse);
            if (!promptWin.isDestroyed()) promptWin.close();
            resolve(result);
        };

        const onResponse = (event, payload) => {
            if (event.sender !== promptWin.webContents) return;
            finish(payload || { cancelled: true, code: '' });
        };

        ipcMain.on('kore-activation-code-response', onResponse);
        promptWin.on('closed', () => finish({ cancelled: true, code: '' }));

        promptWin.webContents.once('did-finish-load', () => {
            if (errorMessage && !promptWin.isDestroyed()) {
                promptWin.webContents.send('kore-activation-code-error', errorMessage);
            }
        });

        promptWin.loadFile(path.join(__dirname, '..', 'renderer', 'prompt-code.html'));
    });
}

/**
 * Importe un fichier de configuration (.kore scellé ou config.json brut),
 * valide la clé SSH / connexion SFTP en mémoire, chiffre localement via DPAPI,
 * puis détruit de manière sécurisée le fichier source.
 */
async function importConfigFromFile(selectedPath, parentWindow = null) {
    const raw = fs.readFileSync(selectedPath, 'utf8');
    let parsedResult = null;
    let activationCode = '';
    let lastCodeError = '';

    while (!parsedResult) {
        try {
            parsedResult = parseImportedConfig(raw, activationCode);
        } catch (err) {
            if (err.code === 'ACTIVATION_CODE_REQUIRED' || err.code === 'INVALID_ACTIVATION_CODE') {
                const promptRes = await promptActivationCode(
                    parentWindow,
                    err.code === 'INVALID_ACTIVATION_CODE' ? 'Code d\'activation incorrect. Réessayez.' : lastCodeError
                );
                if (!promptRes || promptRes.cancelled) {
                    return { success: false, cancelled: true };
                }
                activationCode = promptRes.code;
                lastCodeError = '';
                continue;
            }
            throw err;
        }
    }

    const importedConfig = parsedResult.config;

    await shsp.testConnection(importedConfig);

    const saved = saveConfig(importedConfig);
    if (!saved) {
        throw new Error('Impossible d\'enregistrer la configuration chiffrée localement.');
    }
    state.wasLegacyPasswordConfigPurged = false;
    shsp.reloadConfig();

    const deleted = shredAndDeleteFile(selectedPath);

    return {
        success: true,
        config: importedConfig,
        deletedSource: deleted,
        wasSealed: parsedResult.wasSealed,
        authMethod: importedConfig.privateKey ? 'ssh-key' : 'password'
    };
}

/**
 * Nettoie les anciens fichiers temporaires WinSCP / scripts en clair éventuellement hérités.
 */
function cleanupLegacyArtifacts() {
    try {
        const userData = app.getPath('userData');
        const entries = fs.readdirSync(userData);
        for (const name of entries) {
            if (
                name === 'winscp.log' ||
                /^script_.*\.txt$/i.test(name) ||
                /^winscp_progress_.*\.xml$/i.test(name)
            ) {
                shredAndDeleteFile(path.join(userData, name));
            }
        }
        const winscpDir = path.join(userData, 'winscp');
        if (fs.existsSync(winscpDir)) {
            fs.rmSync(winscpDir, { recursive: true, force: true });
        }
    } catch (_) {}
}

module.exports = {
    promptActivationCode,
    importConfigFromFile,
    cleanupLegacyArtifacts
};
