// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { ipcMain } = require('electron');
const { Client, Authenticator } = require('minecraft-launcher-core');
const treeKill = require('tree-kill');
const { loadConfig } = require('../../security');
const NetworkClient = require('../../network/NetworkClient');
const { classifySshError } = require('../sshErrors');
const { resolveJavaPath, ensureForgeInstaller } = require('../java');
const { updateServersDat } = require('../serversDat');
const {
    safeSend,
    writeServerCommand,
    log,
    serverLog,
    startLiveLogPublisher,
    stopLiveLogPublisher
} = require('../state');

function registerGameHandlers(ctx) {
    const { state, shsp } = ctx;

    async function startRemoteCommandLoop() {
        log('Démarrage écoute commandes distantes...');

        const loop = async () => {
            if (!state.serverProcess) return;
            try {
                await shsp.ensureConnection();
                const cmd = await shsp.checkRemoteCommand(state.activeServerModpack);
                if (cmd) {
                    log(`CMD DISTANTE REÇUE: ${cmd}`);
                    if (writeServerCommand(cmd)) {
                        serverLog(`[REMOTE] ${cmd}`);
                    }
                }
            } catch (_) {}
            setTimeout(loop, 5000);
        };
        loop();
    }

    async function finalizeServerSession() {
        if (!state.isServerProcessing || state.isFinalizingServer) return;
        state.isFinalizingServer = true;
        stopLiveLogPublisher();
        safeSend('server-syncing', { phase: 'uploading' });

        const contextModpack = state.activeServerModpack;
        log(`Finalizing Session for Modpack: ${contextModpack}`);

        if (state.hostNetworkClient) {
            log('Arrêt des tunnels réseau hôte (P2P & Reverse SSH)...');
            await state.hostNetworkClient.stop().catch((e) => log('Erreur arrêt réseau hôte : ' + e.message));
            state.hostNetworkClient = null;
        }

        // Laisser le temps à java.exe de relâcher les fichiers verrouillés (ex: session.lock, régions .mca)
        await new Promise((r) => setTimeout(r, 2000));

        try {
            log('Début synchronisation post-arrêt...');
            await shsp.ensureConnection();

            await shsp.deleteP2PCode(contextModpack).catch((e) => log('Erreur suppression P2P code: ' + e.message));
            await shsp.deleteSshTunnelPort(contextModpack).catch((e) => log('Erreur suppression port relais SSH: ' + e.message));
            await shsp.deleteLiveServerLog(contextModpack).catch(() => {});

            if (state.currentSaveID > 0) {
                await shsp.syncUp(state.currentSaveID, contextModpack);
            }

            log('Session terminée.');
        } catch (error) {
            console.error(error);
            log('Erreur Sync Post-Arrêt: ' + error.message);
        } finally {
            try {
                log('Suppression du verrou...');
                await shsp.ensureConnection();
                await shsp.deleteLock(contextModpack);
            } catch (lockErr) {
                log('Avertissement suppression verrou : ' + lockErr.message);
            }

            try {
                await shsp.disconnect();
            } catch (discErr) {
                console.warn('Avertissement déconnexion SFTP:', discErr.message);
            }

            state.isServerProcessing = false;
            state.isStoppingServer = false;
            state.isFinalizingServer = false;
            state.activeServerModpack = null;

            safeSend('server-stopped');
        }
    }

    ctx.finalizeServerSession = finalizeServerSession;

    ipcMain.handle('kill-client', async () => {
        if (state.clientProcess) {
            log('Arrêt forcé du jeu demandé...');
            try {
                treeKill(state.clientProcess.pid, 'SIGKILL', (err) => {
                    if (err) log('Erreur lors de l\'arrêt du processus: ' + err.message);
                    else log('Processus de jeu terminé.');
                });
            } catch (e) {
                log('Erreur tree-kill: ' + e.message);
                state.clientProcess.kill();
            }
            state.clientProcess = null;
            state.currentJoinedAddress = null;
            if (state.clientNetworkClient) {
                state.clientNetworkClient.stop().catch((e) => log('Erreur arrêt tunnel client: ' + e.message));
                state.clientNetworkClient = null;
            }
            return { success: true };
        }
        return { success: false, message: 'Aucun processus client actif.' };
    });

    ipcMain.handle('start-local-server', async (_event, { serverRam }) => {
        if (!state.userProfile) {
            return { success: false, message: 'Veuillez vous connecter (en bas à gauche) avant d\'héberger une session.' };
        }
        if (state.isServerProcessing) return { success: false, message: 'Serveur déjà en cours.' };
        if (!shsp.currentModpack) {
            return { success: false, message: 'Aucun modpack encore créé. Créez-en un depuis le panneau d\'administration.' };
        }

        const sshCfg = loadConfig();
        if (!sshCfg) {
            return {
                success: false,
                sshError: {
                    reason: 'no-config',
                    badge: 'Aucune configuration',
                    message: 'Aucun fichier de configuration SSH n\'est enregistré. Chargez votre fichier .kore ou config.json.',
                    detail: ''
                }
            };
        }
        try {
            await shsp.testConnection(sshCfg, 7000);
        } catch (err) {
            return { success: false, sshError: classifySshError(err) };
        }

        state.isServerProcessing = true;
        state.activeServerModpack = shsp.currentModpack;
        state.localServerLogLines = [];
        state.localServerLogDirty = false;
        log(`Server Context Locked: ${state.activeServerModpack}`);

        const localServerDir = shsp.getLocalServerPath(state.activeServerModpack);

        try {
            log('Initialisation du serveur local...');
            await shsp.ensureConnection();

            log('Verrouillage...');
            await shsp.createLock();

            log('Vérification & Téléchargement (SFTP sécurisé)...');
            state.currentSaveID = await shsp.syncDownServer();
            log(`Serveur prêt (v${state.currentSaveID}).`);

            state.hostNetworkClient = new NetworkClient((msg) => serverLog(msg));
            let p2pStarted = false;
            let sshRelayStarted = false;

            try {
                const randomSuffix = crypto.randomBytes(4).toString('hex');
                const topic = `kore-${state.activeServerModpack.substring(0, 8)}-${randomSuffix}`;
                log(`Démarrage de l'hôte P2P avec le topic : ${topic}`);
                await state.hostNetworkClient.host(topic);
                await shsp.publishP2PCode(state.activeServerModpack, topic);
                p2pStarted = true;
                safeSend('p2p-host-ready', topic);
            } catch (p2pErr) {
                log(`Avertissement P2P Host : ${p2pErr.message}`);
            }

            try {
                const sshConfig = loadConfig();
                log('Ouverture du relais de secours Reverse SSH sur le serveur SFTP...');
                const sshTunnel = await state.hostNetworkClient.startSshReverseTunnel(sshConfig, {
                    onPortChanged: (newPort) => {
                        shsp.publishSshTunnelPort(state.activeServerModpack, newPort)
                            .then(() => log(`Port relais SSH mis à jour sur le SFTP : ${newPort}`))
                            .catch((e) => log(`Erreur mise à jour port relais SSH : ${e.message}`));
                    }
                });

                await shsp.publishSshTunnelPort(state.activeServerModpack, sshTunnel.port);
                sshRelayStarted = true;
                log(`Relais Reverse SSH prêt (port loopback VPS : ${sshTunnel.port}).`);
            } catch (sshErr) {
                log(`Avertissement Relais Reverse SSH indisponible : ${sshErr.message}`);
                serverLog(`[SSH Relay] Indisponible (${sshErr.message}). Seul le P2P direct sera utilisé.`);
            }

            if (!p2pStarted && !sshRelayStarted) {
                throw new Error('Impossible d\'ouvrir le P2P direct ni le relais Reverse SSH.');
            }

            if (!fs.existsSync(localServerDir)) fs.mkdirSync(localServerDir, { recursive: true });
            const eulaPath = path.join(localServerDir, 'eula.txt');
            if (!fs.existsSync(eulaPath)) fs.writeFileSync(eulaPath, 'eula=true\n');

            const argsPath = path.join(localServerDir, 'user_jvm_args.txt');
            let content = fs.existsSync(argsPath) ? fs.readFileSync(argsPath, 'utf8') : '# Auto-gen\n';
            content = content.replace(/-Xms\S+/g, '').replace(/-Xmx\S+/g, '').replace(/^\s*[\r\n]/gm, '');
            const ram = serverRam ? serverRam.toUpperCase() : '4G';
            fs.writeFileSync(argsPath, content.trim() + `\n-Xms${ram}\n-Xmx${ram}\n`);

            log('Démarrage du processus serveur (run.bat)...');
            const detectedServerJava = resolveJavaPath();
            if (detectedServerJava) {
                log(`Java détecté pour le serveur: ${detectedServerJava}`);
            }

            state.serverProcess = spawn('cmd.exe', ['/c', 'run.bat', 'nogui'], {
                cwd: localServerDir,
                env: process.env,
                windowsHide: true
            });

            if (state.serverProcess.stdin) {
                state.serverProcess.stdin.on('error', (err) => {
                    console.error('SRV STDIN ERR:', err.message);
                });
            }

            state.serverProcess.stdout.on('data', (data) => {
                const str = data.toString();
                console.log('SRV: ' + str);
                serverLog(str);
            });

            state.serverProcess.stderr.on('data', (data) => {
                const str = data.toString();
                console.error('SRV ERR: ' + str);
                serverLog(str);
            });

            state.serverProcess.on('error', (err) => {
                log(`ERREUR PROCESSUS SERVEUR: ${err.message}`);
            });

            state.serverProcess.on('close', (code) => {
                log(`Serveur local arrêté (Code ${code}).`);
                state.serverProcess = null;
                finalizeServerSession().catch((err) => {
                    console.error('finalizeServerSession fatal error:', err);
                    log('Erreur finalisation session : ' + err.message);
                });
            });

            startRemoteCommandLoop();
            startLiveLogPublisher(state.activeServerModpack);

            return { success: true, message: 'Serveur démarré.' };
        } catch (error) {
            console.error(error);
            log('ERREUR FATALE: ' + error.message);
            stopLiveLogPublisher();
            state.isServerProcessing = false;
            if (state.hostNetworkClient) {
                await state.hostNetworkClient.stop().catch(() => {});
                state.hostNetworkClient = null;
            }
            try {
                await shsp.ensureConnection();
                await shsp.deleteP2PCode(state.activeServerModpack);
                await shsp.deleteSshTunnelPort(state.activeServerModpack);
                await shsp.deleteLiveServerLog(state.activeServerModpack);
                await shsp.deleteLock(state.activeServerModpack);
            } catch (e) {}
            state.activeServerModpack = null;
            throw error;
        }
    });

    ipcMain.on('server-command', (_event, command) => {
        if (command && writeServerCommand(command)) {
            log(`CMD > ${command}`);
        }
    });

    ipcMain.handle('launch-client', async (_event, { clientRam }) => {
        if (!state.userProfile) {
            return { success: false, message: 'Veuillez vous connecter (en bas à gauche) avant de lancer le jeu.' };
        }
        if (state.isClientProcessing) return { success: false, message: 'Client déjà en cours de lancement.' };
        if (!shsp.currentModpack) {
            return { success: false, message: 'Aucun modpack encore créé. Créez-en un depuis le panneau d\'administration.' };
        }

        const sshCfg = loadConfig();
        if (!sshCfg) {
            return {
                success: false,
                sshError: {
                    reason: 'no-config',
                    badge: 'Aucune configuration',
                    message: 'Aucun fichier de configuration SSH n\'est enregistré. Chargez votre fichier .kore ou config.json.',
                    detail: ''
                }
            };
        }
        try {
            await shsp.testConnection(sshCfg, 7000);
        } catch (err) {
            return { success: false, sshError: classifySshError(err) };
        }

        state.isClientProcessing = true;

        try {
            log('Préparation du Client Minecraft...');
            const javaPath = resolveJavaPath();

            let remoteVersion = null;
            try {
                log('Vérification de la version...');
                await shsp.ensureConnection();
                remoteVersion = await shsp.getRemoteMcVersion();

                if (!remoteVersion) {
                    throw new Error('Version distante non trouvée ou vide.');
                }
                log(`Version détectée : ${remoteVersion}`);

                log('Synchronisation des mods...');
                await shsp.syncMods();
                await new Promise((r) => setTimeout(r, 5000));
            } catch (e) {
                console.error(e);
                if (!remoteVersion) {
                    remoteVersion = '1.16.5';
                    log(`Erreur/Absence version.txt. Fallback sur : ${remoteVersion}`);
                } else {
                    log(`Erreur Sync Mods: ${e.message}. Le jeu continue avec la version ${remoteVersion}.`);
                }
            }

            const launcher = new Client();
            const forgePath = await ensureForgeInstaller();
            const localMinecraftDir = shsp.getLocalMinecraftPath();

            const opts = {
                clientPackage: null,
                authorization: state.userProfile && state.userProfile.isOffline
                    ? Authenticator.getAuth(state.userProfile.name)
                    : (state.userProfile ? state.userProfile.raw.mclc() : require('msmc').getMCLC().getAuth(state.userProfile)),
                root: localMinecraftDir,
                version: {
                    number: remoteVersion,
                    type: 'release'
                },
                forge: forgePath,
                memory: {
                    max: clientRam || '4G',
                    min: '2G'
                },
                server: {
                    host: 'localhost',
                    port: 25565
                },
                overrides: {
                    checkFiles: true
                }
            };

            if (javaPath) {
                log(`Utilisation Java personnalisé: ${javaPath}`);
                opts.javaPath = javaPath;
            }

            if (!opts.authorization) {
                opts.authorization = {
                    access_token: 'cc',
                    client_token: 'cc',
                    uuid: 'user_uuid',
                    name: 'Player',
                    user_properties: '{}'
                };
            }

            launcher.on('debug', (e) => console.log(e));
            launcher.on('data', (e) => console.log(e));

            launcher.on('progress', (e) => {
                const percentage = (e.task / e.total) * 100;
                safeSend('client-progress', {
                    percentage,
                    step: e.type || 'Chargement',
                    current: e.task,
                    total: e.total
                });
            });

            launcher.on('download-status', (e) => {
                safeSend('client-download-details', {
                    filename: e.name,
                    current: e.current,
                    total: e.total
                });
            });

            updateServersDat(shsp.currentModpack, state.currentJoinedAddress);

            log('Lancement du Client...');
            launcher.launch(opts).then((proc) => {
                log('Client lancé.');
                state.isClientProcessing = false;
                state.clientProcess = proc;
                safeSend('client-launched');
                if (state.clientProcess) {
                    state.clientProcess.on('close', (code) => {
                        log(`Client fermé (Code ${code})`);
                        safeSend('client-closed');
                        state.clientProcess = null;
                        state.currentJoinedAddress = null;
                        if (state.clientNetworkClient) {
                            state.clientNetworkClient.stop().catch((e) => log('Erreur arrêt tunnel client: ' + e.message));
                            state.clientNetworkClient = null;
                        }
                    });
                }
            }).catch((err) => {
                log('Erreur Processus Client: ' + err.message);
                state.isClientProcessing = false;
                safeSend('client-closed');
                state.currentJoinedAddress = null;
            });

            return { success: true };
        } catch (error) {
            log('Erreur Client: ' + error.message);
            state.isClientProcessing = false;
            state.currentJoinedAddress = null;
            throw error;
        }
    });

    ipcMain.handle('stop-and-sync', async () => {
        try {
            log('Arrêt demandé...');
            if (state.serverProcess) {
                if (!state.isStoppingServer) {
                    state.isStoppingServer = true;
                    log('Envoi de la commande stop...');
                    const sent = writeServerCommand('stop');
                    if (!sent) {
                        log('Flux serveur déjà fermé, lancement de la finalisation...');
                        state.serverProcess = null;
                        await finalizeServerSession();
                    }
                }
            } else {
                await finalizeServerSession();
            }
            return { success: true };
        } catch (error) {
            log('Erreur lors de la fermeture: ' + error.message);
            throw error;
        }
    });
}

module.exports = { registerGameHandlers };
