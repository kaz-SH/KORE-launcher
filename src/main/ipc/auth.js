// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const { ipcMain } = require('electron');
const { Authenticator } = require('minecraft-launcher-core');

function registerAuthHandlers({ state }) {
    ipcMain.handle('login-ms', async () => {
        try {
            const xboxManager = await state.authManager.launch('electron');
            const token = await xboxManager.getMinecraft();
            state.userProfile = {
                name: token.mclc().name,
                uuid: token.mclc().uuid,
                access_token: token.mclc().access_token,
                user_properties: token.mclc().user_properties,
                meta: token.mclc().meta,
                raw: token
            };
            return { success: true, profile: state.userProfile };
        } catch (e) {
            console.error(e);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('login-offline', async (_event, pseudo) => {
        try {
            state.userProfile = {
                name: pseudo,
                uuid: Authenticator.getAuth(pseudo).uuid,
                access_token: 'access_token',
                user_properties: {},
                meta: { type: 'offline', demo: false },
                isOffline: true
            };
            return { success: true, profile: state.userProfile };
        } catch (e) {
            console.error(e);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('logout', () => {
        state.userProfile = null;
        state.isAdminUnlocked = false;
        return { success: true };
    });
}

module.exports = { registerAuthHandlers };
