// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const { ipcMain } = require('electron');
const { loadConfig } = require('../../security');
const NetworkClient = require('../../network/NetworkClient');
const { updateServersDat } = require('../serversDat');
const { log } = require('../state');

function registerNetworkHandlers({ state, shsp }) {
    ipcMain.handle('check-p2p-status', async (_event, modpackName) => {
        if (!shsp || !modpackName) return null;
        try {
            if (state.isServerProcessing && state.activeServerModpack === modpackName) {
                const forceSshRelay = await shsp.checkForceSshRelay();
                if (!forceSshRelay) {
                    return 'localhost-bypass';
                }
            }
            const p2pCode = await shsp.checkP2PCode(modpackName);
            if (p2pCode) return p2pCode;

            const sshPort = await shsp.checkSshTunnelPort(modpackName);
            if (sshPort) return 'ssh-relay-only';

            return null;
        } catch (e) {
            return null;
        }
    });

    ipcMain.handle('start-p2p-join', async (_event, modpackName) => {
        if (!modpackName) throw new Error('Aucun modpack sélectionné.');
        try {
            const forceSshRelay = await shsp.checkForceSshRelay();

            if (state.isServerProcessing && state.activeServerModpack === modpackName && !forceSshRelay) {
                log('L\'hôte rejoint sa propre session: localhost:25565');
                const addressToInject = 'localhost:25565';
                state.currentJoinedAddress = addressToInject;
                updateServersDat(modpackName, addressToInject);
                return { host: 'localhost', port: '25565', method: 'Localhost' };
            }

            const topicCode = await shsp.checkP2PCode(modpackName);
            const sshTunnelPort = await shsp.checkSshTunnelPort(modpackName);

            if (forceSshRelay) {
                if (!sshTunnelPort) {
                    throw new Error('Mode relais Reverse SSH forcé actif, mais aucun tunnel SSH n\'est disponible sur l\'hôte.');
                }
                log('Mode relais Reverse SSH forcé par l\'administrateur : contournement du P2P direct et du bypass localhost.');
            } else if (!topicCode && !sshTunnelPort) {
                throw new Error('Aucune session active trouvée. Le serveur n\'est probablement pas lancé.');
            }

            if (!state.clientNetworkClient) {
                state.clientNetworkClient = new NetworkClient((msg) => log(msg));
            }

            const sshConfig = loadConfig();
            const effectiveTopic = forceSshRelay ? null : topicCode;
            log(`Tentative de connexion réseau (Mode: ${forceSshRelay ? 'Relais SSH forcé' : 'P2P + secours SSH'}, P2P: ${effectiveTopic || 'ignoré'}, Relais SSH: ${sshTunnelPort || 'indisponible'})`);

            const result = await state.clientNetworkClient.join(effectiveTopic, {
                sshConfig,
                sshTunnelPort
            });

            log(`Connexion réseau réussie : ${result.host}:${result.port} (${result.method})`);

            const addressToInject = result.port ? `${result.host}:${result.port}` : result.host;
            state.currentJoinedAddress = addressToInject;
            updateServersDat(modpackName, addressToInject);

            return { host: result.host, port: result.port, method: result.method, forced: forceSshRelay };
        } catch (err) {
            log(`Erreur connexion réseau : ${err.message}`);
            throw err;
        }
    });
}

module.exports = { registerNetworkHandlers };
