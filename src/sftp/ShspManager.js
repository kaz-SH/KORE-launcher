// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const Client = require('ssh2-sftp-client');
const path = require('path');
const EventEmitter = require('events');
const { app } = require('electron');
const { loadConfig, buildSshConnectOptions } = require('../security');
const i18n = require('../i18n');
const { checksumMethods } = require('./checksums');
const { transferMethods } = require('./transfer');
const { syncMethods } = require('./sync');
const { sessionMethods } = require('./session');
const { adminMethods } = require('./admin');

class ShspManager extends EventEmitter {
    constructor() {
        super();
        this._config = null;
        this.monitorSftp = new Client();
        this.mainSftp = new Client();
        this.isMonitorConnected = false;
        this.isMainConnected = false;
        this._monitorConnectPromise = null;
        this._mainConnectPromise = null;
        this.currentModpack = null;
    }

    // --- CONTEXT ---

    setModpack(name) {
        const normalized = typeof name === 'string' ? name.trim() : '';
        this.currentModpack = normalized || null;
        console.log(`KORE Context set to Modpack: ${this.currentModpack || '(aucun)'}`);
    }

    getConfig() {
        if (!this._config) {
            this._config = loadConfig();
        }
        if (!this._config) {
            throw new Error(i18n.t('errors.sshNotFound'));
        }
        return this._config;
    }

    get remoteRoot() {
        return this.getConfig().remoteRoot;
    }

    getModpackRoot(modpackName) {
        const name = modpackName || this.currentModpack;
        if (!name) throw new Error(i18n.t('modpack.noneSelected'));
        return this.remoteRoot + '/modpacks/' + name;
    }

    get modpackRoot() {
        return this.getModpackRoot();
    }

    getSavesRoot(modpackName) {
        return this.getModpackRoot(modpackName) + '/saves';
    }

    get savesRoot() {
        return this.getSavesRoot();
    }

    getLocalModpackPath(modpackName) {
        let name = modpackName || this.currentModpack;
        if (!name) throw new Error(i18n.t('modpack.noneSelected'));
        name = path.basename(name);
        return path.join(app.getPath('userData'), 'modpacks', name);
    }

    getLocalMinecraftPath(modpackName) {
        return path.join(this.getLocalModpackPath(modpackName), 'minecraft');
    }

    getLocalServerPath(modpackName) {
        return path.join(this.getLocalModpackPath(modpackName), 'server');
    }

    reloadConfig() {
        const newConf = loadConfig();
        if (newConf) {
            this._config = newConf;
            this.disconnect().catch(() => {});
            console.log('KORE Config reloaded (Secure).');
        }
    }

    async testConnection(tempConfig, timeoutMs = 15000) {
        const testClient = new Client();
        const connectOpts = buildSshConnectOptions(tempConfig);
        if (timeoutMs && Number.isFinite(Number(timeoutMs))) {
            connectOpts.readyTimeout = Number(timeoutMs);
        }
        try {
            await testClient.connect(connectOpts);
            await testClient.cwd();
            await testClient.end();
            return true;
        } catch (err) {
            try { await testClient.end(); } catch (_) {}
            throw err;
        }
    }

    // --- CONNECTION MANAGEMENT ---

    async ensureMonitor() {
        if (this.isMonitorConnected) return true;
        if (this._monitorConnectPromise) {
            return await this._monitorConnectPromise;
        }

        this._monitorConnectPromise = (async () => {
            try {
                try { await this.monitorSftp.end(); } catch (_) {}
                const client = new Client();
                this.monitorSftp = client;
                client.on('close', () => {
                    if (this.monitorSftp === client) this.isMonitorConnected = false;
                });
                client.on('error', () => {
                    if (this.monitorSftp === client) this.isMonitorConnected = false;
                });
                await client.connect(buildSshConnectOptions(this.getConfig()));
                this.isMonitorConnected = true;
            } catch (e) {
                console.error("Monitor SFTP Error:", e.message);
                this.isMonitorConnected = false;
            }
            return this.isMonitorConnected;
        })().finally(() => {
            this._monitorConnectPromise = null;
        });

        return await this._monitorConnectPromise;
    }

    async ensureMain() {
        if (this._mainConnectPromise) {
            return await this._mainConnectPromise;
        }

        if (this.isMainConnected) {
            try {
                await this.mainSftp.cwd();
                return;
            } catch (e) {
                this.isMainConnected = false;
                if (this._mainConnectPromise) {
                    return await this._mainConnectPromise;
                }
            }
        }

        this._mainConnectPromise = (async () => {
            try {
                try { await this.mainSftp.end(); } catch (_) {}
                const client = new Client();
                this.mainSftp = client;
                client.on('close', () => {
                    if (this.mainSftp === client) this.isMainConnected = false;
                });
                client.on('error', () => {
                    if (this.mainSftp === client) this.isMainConnected = false;
                });
                await client.connect(buildSshConnectOptions(this.getConfig()));
                if (client.client && typeof client.client.setMaxListeners === 'function') {
                    client.client.setMaxListeners(0);
                }
                this.isMainConnected = true;
            } catch (e) {
                console.error("Main SFTP Error:", e.message);
                this.isMainConnected = false;
                throw e;
            }
        })().finally(() => {
            this._mainConnectPromise = null;
        });

        return await this._mainConnectPromise;
    }

    async disconnect() {
        this._mainConnectPromise = null;
        this._monitorConnectPromise = null;
        if (this.isMainConnected) {
            this.isMainConnected = false;
            try { await this.mainSftp.end(); } catch (e) { console.warn('Main SFTP disconnect warning:', e.message); }
        }
        if (this.isMonitorConnected) {
            this.isMonitorConnected = false;
            try { await this.monitorSftp.end(); } catch (e) { console.warn('Monitor SFTP disconnect warning:', e.message); }
        }
    }

    async ensureConnection() { await this.ensureMain(); }
    get sftp() { return this.mainSftp; }
}

Object.assign(
    ShspManager.prototype,
    checksumMethods,
    transferMethods,
    syncMethods,
    sessionMethods,
    adminMethods
);

const shsp = new ShspManager();
shsp.ShspManager = ShspManager;

module.exports = shsp;
