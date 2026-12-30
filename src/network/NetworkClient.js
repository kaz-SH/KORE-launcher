// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

const net = require('net');
const Hyperswarm = require('hyperswarm');
const crypto = require('crypto');
const b4a = require('b4a');
const multiplex = require('multiplex');
const { Client: SshClient } = require('ssh2');
const { buildSshConnectOptions } = require('../security');

class NetworkClient {
    constructor(logger = console.log) {
        this.swarms = [];
        this.localServer = null;
        this.hostPort = 25565; // Port où le serveur Minecraft local tourne
        this.logger = logger;

        // État du tunnel SSH inversé (Hôte) et relais SSH local (Client)
        this.sshHostClient = null;
        this.sshRelayClient = null;
        this.sshRemotePort = null;
        this.sshHostConfig = null;
        this.sshOnPortChanged = null;
        this.sshReconnectTimer = null;
        this.sshReconnectAttempts = 0;
        this.activeSockets = new Set();
        this.isStopping = false;
    }

    /**
     * Génère un buffer de 32 bytes pour le topic Hyperswarm à partir d'une chaîne
     */
    _hashTopic(topicString) {
        return crypto.createHash('sha256').update(topicString).digest();
    }

    /**
     * Construit les options de connexion ssh2 strictement en mémoire à partir de la config déchiffrée
     */
    _buildSshConnectOptions(sshConfig) {
        return buildSshConnectOptions(sshConfig);
    }

    /**
     * Enregistre un socket/stream actif afin de garantir un nettoyage propre à l'arrêt
     */
    _trackSocket(sock) {
        if (!sock) return;
        this.activeSockets.add(sock);
        const cleanup = () => this.activeSockets.delete(sock);
        sock.once('close', cleanup);
        sock.once('error', cleanup);
    }

    /**
     * Détruit uniquement les swarms Hyperswarm actifs (avec timeout pour ne jamais bloquer le fallback SSH si UDP/DHT est filtré)
     */
    async _stopSwarms(timeoutMs = 1500) {
        const currentSwarms = this.swarms;
        this.swarms = [];
        await Promise.all(currentSwarms.map((swarm) => {
            const destroyPromise = (async () => {
                try {
                    await swarm.destroy();
                } catch (err) {
                    console.error('[P2P] Erreur destruction swarm:', err.message);
                }
                if (swarm.dht && typeof swarm.dht.destroy === 'function') {
                    try {
                        await swarm.dht.destroy({ force: true });
                    } catch (e) {}
                }
            })();

            return Promise.race([
                destroyPromise,
                new Promise((resolve) => setTimeout(resolve, timeoutMs))
            ]);
        }));
    }

    /**
     * Ferme uniquement les connexions SSH (hôte et relais client)
     */
    async _stopSsh() {
        if (this.sshReconnectTimer) {
            clearTimeout(this.sshReconnectTimer);
            this.sshReconnectTimer = null;
        }

        const hostClient = this.sshHostClient;
        const boundPort = this.sshRemotePort;
        this.sshHostClient = null;
        this.sshRemotePort = null;
        this.sshHostConfig = null;
        this.sshOnPortChanged = null;
        this.sshReconnectAttempts = 0;

        if (hostClient) {
            try {
                if (boundPort) {
                    hostClient.unforwardIn('127.0.0.1', boundPort, () => {});
                }
                hostClient.end();
            } catch (err) {
                console.error('[SSH Relay] Erreur fermeture tunnel hôte:', err.message);
            }
        }

        const relayClient = this.sshRelayClient;
        this.sshRelayClient = null;
        if (relayClient) {
            try {
                relayClient.end();
            } catch (err) {
                console.error('[SSH Relay] Erreur fermeture relais client:', err.message);
            }
        }
    }

    /**
     * HÔTE (Joueur A) : Écoute sur le topic P2P Hyperswarm et accepte les connexions directes.
     * @param {string} topicString - Le code partagé aux autres joueurs.
     */
    async host(topicString) {
        await this._stopSwarms();

        // Écouter en IPv6 (dual-stack) pour accepter IPv4 et IPv6
        const DHT = require('hyperdht');
        const dht = new DHT({ host: '::' });
        const swarm = new Hyperswarm({ dht });
        this.swarms.push(swarm);

        const topicBuffer = this._hashTopic(topicString);

        // Quand un client (Joueur B) se connecte au swarm
        swarm.on('connection', (encryptedSocket, info) => {
            this.logger(`[P2P] Nouveau client P2P connecté (clé publique: ${b4a.toString(info.publicKey, 'hex')})`);

            // Créer un multiplexeur sur la socket chiffrée
            const plex = multiplex((stream, id) => {
                // Créer une connexion vers le serveur Minecraft local de l'hôte pour ce flux spécifique
                const localMinecraftSocket = net.connect({ port: this.hostPort, host: '127.0.0.1' }, () => {
                    localMinecraftSocket.setNoDelay(true);
                    // Ne relier (pipe) les flux que lorsque la socket locale est prête
                    // Cela évite de perdre des données ou d'écrire dans une socket morte
                    stream.pipe(localMinecraftSocket).pipe(stream);
                });
                this._trackSocket(localMinecraftSocket);
                this._trackSocket(stream);

                // File d'attente pour bufferiser les données entrantes si la socket locale n'est pas prête
                let bufferQueue = [];
                const onData = (chunk) => {
                    if (localMinecraftSocket.readyState === 'open') {
                        localMinecraftSocket.write(chunk);
                    } else {
                        bufferQueue.push(chunk);
                    }
                };

                stream.on('data', onData);

                localMinecraftSocket.on('connect', () => {
                    // Vider le buffer
                    stream.removeListener('data', onData);
                    for (const chunk of bufferQueue) {
                        localMinecraftSocket.write(chunk);
                    }
                    bufferQueue = [];
                });

                localMinecraftSocket.on('error', () => {
                    stream.destroy();
                });

                stream.on('error', () => {
                    localMinecraftSocket.destroy();
                });

                stream.on('close', () => {
                    localMinecraftSocket.destroy();
                });

                localMinecraftSocket.on('close', () => {
                    stream.destroy();
                });
            });

            // Lier le multiplexeur à la socket Hyperswarm avec gestion d'erreurs
            encryptedSocket.pipe(plex).pipe(encryptedSocket);

            encryptedSocket.on('error', (err) => {
                // Ignore ECONNRESET on host side which can happen when client drops the losing Happy Eyeballs connection
                if (err.code !== 'ECONNRESET') {
                    console.error('[P2P] Erreur du socket Hyperswarm (Hôte):', err.message);
                }
                plex.destroy();
            });

            encryptedSocket.on('close', () => {
                this.logger('[P2P] Client P2P déconnecté.');
                plex.destroy();
            });
        });

        // Rejoindre le topic pour s'annoncer comme hôte
        const discovery = swarm.join(topicBuffer, { server: true, client: false });
        await discovery.flushed(); // Attendre que l'annonce soit faite sur le DHT

        this.logger(`[P2P] Hôte en écoute sur le topic: ${topicString} (Dual-Stack)`);
    }

    /**
     * HÔTE (Secours) : Ouvre un tunnel SSH inversé (Remote Port Forwarding) sur 127.0.0.1 du VPS
     * redirigeant vers 127.0.0.1:<hostPort> de l'hôte. Aucun port public à ouvrir sur le VPS.
     * @param {object} sshConfig - Configuration SSH issue de security.js
     * @param {object} [options] - { onPortChanged?: (port: number) => void }
     * @returns {Promise<{host: string, port: number}>}
     */
    async startSshReverseTunnel(sshConfig, options = {}) {
        const connectOptions = this._buildSshConnectOptions(sshConfig);
        this.sshHostConfig = sshConfig;
        this.sshOnPortChanged = typeof options.onPortChanged === 'function' ? options.onPortChanged : null;

        return this._openHostReverseTunnel(connectOptions, 0);
    }

    _openHostReverseTunnel(connectOptions, preferredPort = 0) {
        return new Promise((resolve, reject) => {
            if (this.sshHostClient) {
                try { this.sshHostClient.end(); } catch (e) {}
                this.sshHostClient = null;
            }

            const conn = new SshClient();
            this.sshHostClient = conn;
            let settled = false;

            const requestForward = (portToBind, allowFallback) => {
                conn.forwardIn('127.0.0.1', portToBind, (err, boundPort) => {
                    if (err || !boundPort) {
                        if (allowFallback) {
                            // Certains serveurs SSH n'allouent pas le port 0 dynamiquement : on retente un port libre aléatoire
                            const randomPort = 30000 + crypto.randomInt(20000);
                            this.logger(`[SSH Relay] Allocation dynamique refusée, tentative sur le port ${randomPort}...`);
                            requestForward(randomPort, false);
                            return;
                        }
                        if (!settled) {
                            settled = true;
                            try { conn.end(); } catch (e) {}
                            reject(new Error(`Impossible d'ouvrir le tunnel SSH inversé : ${err ? err.message : 'port invalide'}`));
                        }
                        return;
                    }

                    const previousPort = this.sshRemotePort;
                    this.sshRemotePort = boundPort;
                    this.sshReconnectAttempts = 0;
                    this.logger(`[SSH Relay] Tunnel inversé actif sur le VPS (127.0.0.1:${boundPort} -> local:${this.hostPort})`);

                    if (previousPort && previousPort !== boundPort && this.sshOnPortChanged) {
                        try {
                            this.sshOnPortChanged(boundPort);
                        } catch (cbErr) {
                            console.error('[SSH Relay] Erreur callback onPortChanged:', cbErr.message);
                        }
                    }

                    if (!settled) {
                        settled = true;
                        resolve({ host: '127.0.0.1', port: boundPort });
                    }
                });
            };

            conn.on('ready', () => {
                requestForward(preferredPort, preferredPort === 0);
            });

            conn.on('tcp connection', (info, accept, rejectConn) => {
                let remoteStream;
                try {
                    remoteStream = accept();
                } catch (e) {
                    if (typeof rejectConn === 'function') rejectConn();
                    return;
                }

                this._trackSocket(remoteStream);
                this.logger(`[SSH Relay] Connexion entrante via relais SSH (${info.srcIP}:${info.srcPort})`);

                const localMinecraftSocket = net.connect({ host: '127.0.0.1', port: this.hostPort });
                this._trackSocket(localMinecraftSocket);

                let bufferQueue = [];
                const onData = (chunk) => {
                    if (localMinecraftSocket.readyState === 'open') {
                        localMinecraftSocket.write(chunk);
                    } else {
                        bufferQueue.push(chunk);
                    }
                };

                remoteStream.on('data', onData);

                localMinecraftSocket.on('connect', () => {
                    localMinecraftSocket.setNoDelay(true);
                    remoteStream.removeListener('data', onData);
                    for (const chunk of bufferQueue) {
                        localMinecraftSocket.write(chunk);
                    }
                    bufferQueue = [];
                    remoteStream.pipe(localMinecraftSocket).pipe(remoteStream);
                });

                localMinecraftSocket.on('error', () => {
                    remoteStream.destroy();
                });

                remoteStream.on('error', () => {
                    localMinecraftSocket.destroy();
                });

                localMinecraftSocket.on('close', () => {
                    remoteStream.destroy();
                });

                remoteStream.on('close', () => {
                    localMinecraftSocket.destroy();
                });
            });

            conn.on('error', (err) => {
                if (!settled) {
                    settled = true;
                    reject(new Error(`Erreur connexion SSH (tunnel hôte) : ${err.message}`));
                } else if (!this.isStopping) {
                    this.logger(`[SSH Relay] Erreur connexion tunnel hôte : ${err.message}`);
                }
            });

            conn.on('close', () => {
                if (!settled) {
                    settled = true;
                    reject(new Error('Connexion SSH fermée avant l\'ouverture du tunnel inversé.'));
                    return;
                }

                // Reconnexion automatique tant que la session hôte est toujours active
                if (!this.isStopping && this.sshHostClient === conn && this.sshHostConfig) {
                    this.sshHostClient = null;
                    this.sshReconnectAttempts += 1;
                    const delay = Math.min(5000 * this.sshReconnectAttempts, 30000);
                    this.logger(`[SSH Relay] Tunnel hôte interrompu. Reconnexion dans ${Math.round(delay / 1000)}s...`);

                    this.sshReconnectTimer = setTimeout(() => {
                        if (this.isStopping || !this.sshHostConfig) return;
                        try {
                            const retryOptions = this._buildSshConnectOptions(this.sshHostConfig);
                            this._openHostReverseTunnel(retryOptions, this.sshRemotePort || 0).catch((retryErr) => {
                                this.logger(`[SSH Relay] Échec reconnexion : ${retryErr.message}`);
                            });
                        } catch (cfgErr) {
                            this.logger(`[SSH Relay] Impossible de reconstruire la config SSH : ${cfgErr.message}`);
                        }
                    }, delay);
                }
            });

            conn.connect(connectOptions);
        });
    }

    /**
     * CLIENT (Joueur B) : Cherche l'hôte en P2P direct (timeout configurable), puis bascule
     * automatiquement sur le relais Reverse SSH via le VPS en cas d'échec ou de NAT strict.
     * @param {string|null} topicString - Le code P2P publié par l'hôte.
     * @param {object} [relayOptions] - { sshConfig, sshTunnelPort, p2pTimeoutMs }
     * @returns {Promise<{host: string, port: number, method: string}>} - L'adresse locale à utiliser dans Minecraft.
     */
    async join(topicString, relayOptions = {}) {
        await this.stop();

        const { sshConfig = null, sshTunnelPort = null, p2pTimeoutMs = 15000 } = relayOptions;

        // Si aucun code P2P n'est disponible mais qu'un port relais SSH existe, on passe directement par SSH
        if (!topicString) {
            if (sshConfig && sshTunnelPort) {
                this.logger('[Relay] Aucun code P2P publié. Connexion directe via le relais SSH...');
                return await this.connectViaSshRelay(sshConfig, sshTunnelPort);
            }
            throw new Error("Aucun tunnel réseau disponible. Le serveur n'est probablement pas lancé.");
        }

        const topicBuffer = this._hashTopic(topicString);
        const timeoutSec = Math.round(p2pTimeoutMs / 1000);

        this.logger(`[P2P] Recherche de l'hôte pour le topic: ${topicString} (Timeout: ${timeoutSec}s)`);

        return new Promise((resolve, reject) => {
            let isConnected = false;
            let settled = false;

            // Configurer le timeout global P2P avant bascule sur le relais SSH
            const globalTimeoutId = setTimeout(async () => {
                if (!isConnected && !settled) {
                    this.logger(`[P2P] Timeout atteint (${timeoutSec}s) pour le topic: ${topicString}. Destruction du swarm...`);
                    await this._stopSwarms();

                    if (sshConfig && sshTunnelPort) {
                        try {
                            this.logger('[P2P] Basculement automatique sur le relais Reverse SSH...');
                            const relayAddress = await this.connectViaSshRelay(sshConfig, sshTunnelPort);
                            if (!settled) {
                                settled = true;
                                resolve(relayAddress);
                            }
                        } catch (err) {
                            if (!settled) {
                                settled = true;
                                reject(new Error(`P2P échoué et Fallback Relais SSH échoué : ${err.message}`));
                            }
                        }
                    } else if (!settled) {
                        settled = true;
                        reject(new Error('Connexion P2P expirée et aucun relais SSH disponible sur le serveur.'));
                    }
                }
            }, p2pTimeoutMs);

            // Fonction appelée lors d'une connexion réussie (le premier gagne)
            const handleConnection = (encryptedSocket, protocol) => {
                if (isConnected || settled) {
                    // Si on est déjà connecté via l'autre protocole, on détruit cette connexion "perdante"
                    encryptedSocket.destroy();
                    return;
                }

                isConnected = true;
                clearTimeout(globalTimeoutId);
                this.logger(`[P2P] Connexion P2P établie avec l'hôte via ${protocol} !`);

                // Créer le multiplexeur sortant
                const plex = multiplex();
                plex.pipe(encryptedSocket).pipe(plex);

                encryptedSocket.on('error', (err) => {
                    console.error('[P2P] Erreur du socket Hyperswarm (Client):', err.message);
                    plex.destroy();
                });

                encryptedSocket.on('close', () => {
                    plex.destroy();
                });

                // Démarrer un serveur local pour écouter le client Minecraft du Joueur B
                this.localServer = net.createServer((localClientSocket) => {
                    localClientSocket.setNoDelay(true);
                    this._trackSocket(localClientSocket);

                    // Créer un nouveau flux virtuel sur la connexion P2P multiplexée
                    const stream = plex.createStream();
                    this._trackSocket(stream);

                    // Piper le client Minecraft local vers ce flux virtuel
                    localClientSocket.pipe(stream).pipe(localClientSocket);

                    localClientSocket.on('error', () => {
                        stream.destroy();
                    });

                    stream.on('error', () => {
                        localClientSocket.destroy();
                    });

                    stream.on('close', () => {
                        localClientSocket.destroy();
                    });

                    localClientSocket.on('close', () => {
                        stream.destroy();
                    });
                });

                // Écouter sur un port aléatoire disponible
                this.localServer.listen(0, '127.0.0.1', () => {
                    const address = this.localServer.address();
                    this.logger(`[P2P] Pont local démarré sur ${address.address}:${address.port}`);
                    if (!settled) {
                        settled = true;
                        resolve({ host: address.address, port: address.port, method: 'P2P' });
                    }
                });

                this.localServer.on('error', (err) => {
                    console.error('[P2P] Erreur du pont local:', err.message);
                    if (!settled) {
                        settled = true;
                        reject(err);
                    }
                });
            };

            // Approche "Happy Eyeballs" : On lance IPv6, puis IPv4 si IPv6 n'a pas répondu rapidement

            // 1. Lancer la tentative IPv6
            this.logger(`[P2P] Tentative de connexion IPv6...`);
            const DHT = require('hyperdht');
            const dht6 = new DHT({ host: '::' });
            const swarm6 = new Hyperswarm({ dht: dht6 });
            this.swarms.push(swarm6);

            swarm6.on('connection', (socket) => handleConnection(socket, 'IPv6'));
            swarm6.join(topicBuffer, { server: false, client: true });

            // 2. Lancer la tentative IPv4 peu après si non connecté
            setTimeout(() => {
                if (isConnected || settled) return;

                this.logger(`[P2P] Tentative de connexion IPv4...`);
                const dht4 = new DHT({ host: '0.0.0.0' });
                const swarm4 = new Hyperswarm({ dht: dht4 });
                this.swarms.push(swarm4);

                swarm4.on('connection', (socket) => handleConnection(socket, 'IPv4'));
                swarm4.join(topicBuffer, { server: false, client: true });
            }, 300); // Délai typique Happy Eyeballs
        });
    }

    /**
     * CLIENT (Fallback) : Ouvre un pont TCP local (127.0.0.1:0) relayé par SSH (Local Port Forwarding)
     * vers le port loopback 127.0.0.1:<remotePort> exposé sur le VPS par l'hôte.
     * @param {object} sshConfig - Configuration SSH issue de security.js
     * @param {number|string} remotePort - Port loopback distant sur le VPS
     * @returns {Promise<{host: string, port: number, method: string}>}
     */
    async connectViaSshRelay(sshConfig, remotePort) {
        const targetPort = Number(remotePort);
        if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
            throw new Error(`Port de relais SSH invalide (${remotePort}).`);
        }

        const connectOptions = this._buildSshConnectOptions(sshConfig);
        this.logger(`[SSH Relay] Connexion au relais SSH (${connectOptions.host}:${connectOptions.port} -> 127.0.0.1:${targetPort})...`);

        return new Promise((resolve, reject) => {
            const conn = new SshClient();
            this.sshRelayClient = conn;
            let settled = false;

            conn.on('ready', () => {
                this.localServer = net.createServer((localClientSocket) => {
                    localClientSocket.setNoDelay(true);
                    this._trackSocket(localClientSocket);

                    const srcIp = localClientSocket.remoteAddress || '127.0.0.1';
                    const srcPort = localClientSocket.remotePort || 0;

                    conn.forwardOut(srcIp, srcPort, '127.0.0.1', targetPort, (err, sshStream) => {
                        if (err) {
                            this.logger(`[SSH Relay] Erreur transfert vers le serveur distant : ${err.message}`);
                            localClientSocket.destroy();
                            return;
                        }

                        this._trackSocket(sshStream);
                        localClientSocket.pipe(sshStream).pipe(localClientSocket);

                        localClientSocket.on('error', () => sshStream.destroy());
                        sshStream.on('error', () => localClientSocket.destroy());
                        localClientSocket.on('close', () => sshStream.destroy());
                        sshStream.on('close', () => localClientSocket.destroy());
                    });
                });

                this.localServer.listen(0, '127.0.0.1', () => {
                    const address = this.localServer.address();
                    this.logger(`[SSH Relay] Pont local prêt sur ${address.address}:${address.port}`);
                    if (!settled) {
                        settled = true;
                        resolve({ host: address.address, port: address.port, method: 'SSH_RELAY' });
                    }
                });

                this.localServer.on('error', (err) => {
                    console.error('[SSH Relay] Erreur pont local:', err.message);
                    if (!settled) {
                        settled = true;
                        try { conn.end(); } catch (e) {}
                        reject(err);
                    }
                });
            });

            conn.on('error', (err) => {
                if (!settled) {
                    settled = true;
                    reject(new Error(`Connexion au relais SSH impossible : ${err.message}`));
                } else if (!this.isStopping) {
                    this.logger(`[SSH Relay] Erreur tunnel client : ${err.message}`);
                }
            });

            conn.on('close', () => {
                if (!settled) {
                    settled = true;
                    reject(new Error('Connexion au relais SSH fermée prématurément.'));
                } else if (!this.isStopping) {
                    this.logger('[SSH Relay] Connexion au relais SSH fermée.');
                }
            });

            conn.connect(connectOptions);
        });
    }

    /**
     * Ferme toutes les connexions (P2P, tunnels SSH et ponts locaux) proprement.
     */
    async stop() {
        this.isStopping = true;
        this.logger('[Réseau] Arrêt du NetworkClient...');

        try {
            for (const sock of this.activeSockets) {
                try { sock.destroy(); } catch (e) {}
            }
            this.activeSockets.clear();

            if (this.localServer) {
                const srv = this.localServer;
                this.localServer = null;
                await new Promise((resolve) => {
                    try {
                        srv.close(() => resolve());
                    } catch (e) {
                        resolve();
                    }
                });
            }

            await this._stopSsh();
            await this._stopSwarms();
        } finally {
            this.isStopping = false;
        }
    }
}

module.exports = NetworkClient;
