// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

const Client = require('ssh2-sftp-client');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const EventEmitter = require('events');
const { loadConfig, buildSshConnectOptions } = require('./security');
const { app } = require('electron');

// CONFIGURATION (chargée paresseusement après app.whenReady pour DPAPI safeStorage)
let CONFIG = null;

// Directories
// Use UserData to allow write permissions in production
// const MINECRAFT_DIR = path.join(app.getPath('userData'), 'minecraft'); // Deprecated for Multi-Modpack
// const SERVER_DIR = path.join(app.getPath('userData'), 'server'); // Deprecated for Multi-Modpack

class ShspManager extends EventEmitter {
    constructor() {
        super();
        this.monitorSftp = new Client(); // For CheckLock (Keep alive)
        this.mainSftp = new Client();    // For Ops (Get Version, etc)
        this.isMonitorConnected = false;
        this.isMainConnected = false;
        this._monitorConnectPromise = null;
        this._mainConnectPromise = null;
        this.currentModpack = null; // No modpack selected until loaded
    }

    // --- CONTEXT ---
    setModpack(name) {
        const normalized = typeof name === 'string' ? name.trim() : '';
        this.currentModpack = normalized || null;
        console.log(`KORE Context set to Modpack: ${this.currentModpack || '(aucun)'}`);
    }

    getConfig() {
        if (!CONFIG) {
            CONFIG = loadConfig();
        }
        if (!CONFIG) {
            throw new Error('Configuration SSH introuvable.');
        }
        return CONFIG;
    }

    get remoteRoot() {
        return this.getConfig().remoteRoot;
    }

    // PATH HELPERS
    // Root of the specific modpack (Remote)
    getModpackRoot(modpackName) {
        const name = modpackName || this.currentModpack;
        if (!name) throw new Error('Aucun modpack sélectionné.');
        return this.remoteRoot + '/modpacks/' + name;
    }

    // Default getter for backward compatibility
    get modpackRoot() {
        return this.getModpackRoot();
    }
    
    // Where saves are stored for this modpack
    getSavesRoot(modpackName) {
        return this.getModpackRoot(modpackName) + '/saves';
    }

    get savesRoot() {
        return this.getSavesRoot();
    }

    // Local Path Helpers
    getLocalModpackPath(modpackName) {
        // Defaults to current context if no name provided
        let name = modpackName || this.currentModpack;
        if (!name) throw new Error('Aucun modpack sélectionné.');
        // Security: Sanitize name to prevent path traversal
        name = path.basename(name);
        return path.join(app.getPath('userData'), 'modpacks', name);
    }

    getLocalMinecraftPath(modpackName) {
        return path.join(this.getLocalModpackPath(modpackName), 'minecraft');
    }

    getLocalServerPath(modpackName) {
        return path.join(this.getLocalModpackPath(modpackName), 'server');
    }

    _getChecksumCachePath(dirPath) {
        const key = crypto.createHash('md5').update(path.resolve(dirPath).toLowerCase()).digest('hex');
        return path.join(app.getPath('userData'), 'checksum_cache', `${key}.json`);
    }

    _loadChecksumCache(cachePath) {
        try {
            if (!fs.existsSync(cachePath)) return {};
            const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
            if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
                return parsed.entries;
            }
        } catch (err) {
            console.warn('[Checksums] Cache local illisible, recalcul complet:', err.message);
        }
        return {};
    }

    _saveChecksumCache(cachePath, entries) {
        try {
            const cacheDir = path.dirname(cachePath);
            if (!fs.existsSync(cacheDir)) {
                fs.mkdirSync(cacheDir, { recursive: true });
            }
            fs.writeFileSync(cachePath, JSON.stringify({ version: 1, entries }));
        } catch (err) {
            console.warn('[Checksums] Impossible d\'enregistrer le cache local:', err.message);
        }
    }

    async generateLocalChecksums(dirPath, onProgress = null) {
        const startedAt = Date.now();
        const checksums = {};
        const nextCacheEntries = {};
        let totalSize = 0;

        const cachePath = this._getChecksumCachePath(dirPath);
        const cachedEntries = this._loadChecksumCache(cachePath);

        const hashFileWithRetry = async (fullPath, maxRetries = 3) => {
            for (let attempt = 1; attempt <= maxRetries; attempt++) {
                try {
                    const stat = fs.statSync(fullPath);
                    const hash = crypto.createHash('md5');
                    await new Promise((resolve, reject) => {
                        const stream = fs.createReadStream(fullPath);
                        stream.on('data', data => hash.update(data));
                        stream.on('end', resolve);
                        stream.on('error', reject);
                    });
                    return { hash: hash.digest('hex'), size: stat.size, mtimeMs: stat.mtimeMs };
                } catch (err) {
                    const retryable = err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES');
                    if (retryable && attempt < maxRetries) {
                        await new Promise(r => setTimeout(r, 500 * attempt));
                        continue;
                    }
                    throw err;
                }
            }
        };

        const allFiles = [];
        const collectFiles = (currentDir, relativePath = '') => {
            if (!fs.existsSync(currentDir)) return;
            const files = fs.readdirSync(currentDir);
            for (const file of files) {
                const fullPath = path.join(currentDir, file);
                const relPath = path.join(relativePath, file).replace(/\\/g, '/'); // Normalize paths

                // Ignore metadata files and Minecraft/JVM lock files (often held briefly by Java on Windows)
                const lowerName = file.toLowerCase();
                if (
                    relPath === 'checksums.json' ||
                    relPath === 'version_manifest.json' ||
                    lowerName === 'session.lock' ||
                    lowerName.endsWith('.lck')
                ) {
                    continue;
                }

                let stat;
                try {
                    stat = fs.statSync(fullPath);
                } catch (err) {
                    if (err && err.code === 'ENOENT') continue; // Temporary file vanished
                    throw err;
                }

                if (stat.isDirectory()) {
                    collectFiles(fullPath, relPath);
                } else {
                    allFiles.push({
                        fullPath,
                        relPath,
                        size: stat.size,
                        mtimeMs: stat.mtimeMs
                    });
                }
            }
        };

        collectFiles(dirPath);

        const filesToHash = [];
        let cacheHits = 0;
        let hashedCount = 0;
        let processed = 0;

        for (const f of allFiles) {
            const cached = cachedEntries[f.relPath];
            const isValidCacheHit = Boolean(
                cached &&
                cached.size === f.size &&
                Math.abs(cached.mtimeMs - f.mtimeMs) < 1 &&
                typeof cached.hash === 'string' &&
                cached.hash.length === 32
            );
            if (isValidCacheHit) {
                checksums[f.relPath] = { hash: cached.hash, size: f.size };
                nextCacheEntries[f.relPath] = { size: f.size, mtimeMs: f.mtimeMs, hash: cached.hash };
                totalSize += f.size;
                cacheHits += 1;
                processed += 1;
            } else {
                filesToHash.push(f);
            }
        }

        let lastEmitAt = 0;
        const emitProgress = (filename, force = false) => {
            if (typeof onProgress !== 'function') return;
            const now = Date.now();
            if (!force && now - lastEmitAt < 150) return;
            lastEmitAt = now;
            onProgress({
                processed,
                total: allFiles.length,
                cacheHits,
                hashedCount,
                filename
            });
        };

        if (filesToHash.length > 0) {
            const concurrency = Math.min(8, filesToHash.length);
            let nextIdx = 0;
            const runWorker = async () => {
                while (true) {
                    const idx = nextIdx++;
                    if (idx >= filesToHash.length) return;
                    const item = filesToHash[idx];
                    try {
                        const info = await hashFileWithRetry(item.fullPath);
                        totalSize += info.size;
                        checksums[item.relPath] = { hash: info.hash, size: info.size };
                        nextCacheEntries[item.relPath] = {
                            size: info.size,
                            mtimeMs: info.mtimeMs,
                            hash: info.hash
                        };
                        hashedCount += 1;
                    } catch (err) {
                        // Skip vanished temp files or stubborn lock files instead of crashing the upload
                        if (err && (err.code === 'ENOENT' || err.code === 'EBUSY' || err.code === 'EPERM')) {
                            console.warn(`[Checksums] Fichier ignoré (${err.code}): ${item.relPath}`);
                        } else {
                            throw err;
                        }
                    } finally {
                        processed += 1;
                        emitProgress(path.basename(item.fullPath));
                    }
                }
            };
            await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
        }

        emitProgress('Terminé', true);
        this._saveChecksumCache(cachePath, nextCacheEntries);
        console.log(`[Checksums] ${allFiles.length} fichier(s) analysé(s) en ${Date.now() - startedAt}ms (${cacheHits} en cache, ${hashedCount} calculé(s)).`);
        return { checksums, totalSize };
    }

    _formatSize(bytes) {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }

    reloadConfig() {
        const newConf = loadConfig();
        if (newConf) {
            CONFIG = newConf;
            // Réinitialiser les connexions existantes afin d'utiliser immédiatement la nouvelle clé/config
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

    // Legacy alias for compatibility
    async ensureConnection() { await this.ensureMain(); }
    get sftp() { return this.mainSftp; }

    // --- MIGRATION LOGIC ---
    async checkMigrationNeeded() {
        await this.ensureMain();
        const modpacksPath = this.remoteRoot + '/modpacks';
        const defaultPackPath = modpacksPath + '/Default';
        
        try {
            const exists = await this.mainSftp.exists(modpacksPath);
            if (!exists) {
                const filesToMove = ['version.txt', 'f_ver.txt', 'm_ver.txt', 'start.txt', 'cmd_remote.txt', 'type.txt'];
                const list = await this.mainSftp.list(this.remoteRoot);
                const hasLegacyFiles = list.some(i => i.type !== 'd' && filesToMove.includes(i.name));
                const oldMods = this.remoteRoot + '/mods';
                const hasLegacyMods = list.some(i => i.type === 'd' && i.name === 'mods');
                const saveFolders = list.filter(i => i.type === 'd' && i.name.startsWith('sauvegarde'));

                if (!hasLegacyFiles && !hasLegacyMods && saveFolders.length === 0) {
                    console.log('INIT: Aucune donnée historique détectée. Création du dossier "modpacks" vide.');
                    await this.mainSftp.mkdir(modpacksPath, true);
                    return false;
                }

                console.log('MIGRATION: "modpacks" folder missing with legacy data. Starting migration...');
                
                // 1. Create Structure
                await this.mainSftp.mkdir(defaultPackPath, true); // recursive
                await this.mainSftp.mkdir(defaultPackPath + '/mods', true);
                await this.mainSftp.mkdir(defaultPackPath + '/saves', true);
                
                // 2. Move Root Files (Configs)
                // Exclude 'mdp.txt' to keep it global at root
                for (const file of filesToMove) {
                    if (await this.mainSftp.exists(this.remoteRoot + '/' + file)) {
                        await this.mainSftp.rename(this.remoteRoot + '/' + file, defaultPackPath + '/' + file);
                    }
                }
                
                // 3. Move Mods
                if (hasLegacyMods && await this.mainSftp.exists(oldMods)) {
                    await this.mainSftp.rmdir(defaultPackPath + '/mods');
                    await this.mainSftp.rename(oldMods, defaultPackPath + '/mods');
                }

                // 4. Move Saves
                for (const save of saveFolders) {
                    const oldPath = this.remoteRoot + '/' + save.name;
                    const newPath = defaultPackPath + '/saves/' + save.name;
                    await this.mainSftp.rename(oldPath, newPath);
                }
                
                console.log('MIGRATION: Success.');
                return true;
            }
        } catch (e) {
            console.error('MIGRATION ERROR:', e);
        }
        return false;
    }

    async listModpacks() {
        await this.ensureMain();
        const modpacksPath = this.remoteRoot + '/modpacks';
        try {
            if (!(await this.mainSftp.exists(modpacksPath))) return [];
            const list = await this.mainSftp.list(modpacksPath);
            return list.filter(i => i.type === 'd').map(i => i.name);
        } catch(e) { return []; }
    }

    async createModpack(name, loader = 'forge') {
        await this.ensureMain();
        const packPath = this.remoteRoot + '/modpacks/' + name;
        if (await this.mainSftp.exists(packPath)) throw new Error('Modpack déjà existant.');
        
        await this.mainSftp.mkdir(packPath, true);
        await this.mainSftp.mkdir(packPath + '/mods');
        await this.mainSftp.mkdir(packPath + '/saves');
        
        // Init empty files
        if (loader === 'neoforge') {
            await this.mainSftp.put(Buffer.from("1.20.4"), packPath + '/version.txt'); // Default for neoforge
            await this.mainSftp.put(Buffer.from("20.4.236"), packPath + '/f_ver.txt'); // Default neoforge ver
        } else {
            await this.mainSftp.put(Buffer.from("1.20.1"), packPath + '/version.txt'); // Default for forge
            // Normally f_ver.txt isn't created here, but could be added as well if needed. Let's rely on admin update
        }

        await this.mainSftp.put(Buffer.from("1.0"), packPath + '/m_ver.txt');
        await this.mainSftp.put(Buffer.from(loader), packPath + '/type.txt'); // Save the loader type
    }

    async getRemoteLoaderType() {
        await this.ensureMain();
        const typePath = this.modpackRoot + '/type.txt';
        try {
            if (await this.mainSftp.exists(typePath)) {
                const buffer = await this.mainSftp.get(typePath);
                const loader = buffer.toString('utf8').trim();
                return loader && loader.length > 0 ? loader : 'forge';
            }
        } catch (e) {
            console.error('Error reading type.txt:', e);
        }
        return 'forge'; // Fallback for backward compatibility
    }

    // --- MAINTENANCE LOGIC ---

    async checkMaintenanceMode() {
        if (!(await this.ensureMonitor())) return { active: false };
        try {
            const maintenancePath = this.remoteRoot + '/maintenance.txt';
            if (await this.monitorSftp.exists(maintenancePath)) {
                const temp = path.join(app.getPath('userData'), 'temp_maintenance.txt');
                await this.monitorSftp.get(maintenancePath, temp);
                const content = fs.readFileSync(temp, 'utf8').trim();
                fs.unlinkSync(temp);
                return { active: true, time: content };
            }
            return { active: false };
        } catch (err) {
            console.error('Check Maintenance Error:', err);
            return { active: false };
        }
    }

    async setMaintenanceMode(active, time = "") {
        await this.ensureMain();
        const maintenancePath = this.remoteRoot + '/maintenance.txt';
        try {
            if (active) {
                const content = time.trim() || "";
                await this.mainSftp.put(Buffer.from(content), maintenancePath);
            } else {
                if (await this.mainSftp.exists(maintenancePath)) {
                    await this.mainSftp.delete(maintenancePath);
                }
            }
        } catch (err) {
            console.error('Set Maintenance Error:', err);
            throw err;
        }
    }

    // --- FORCE REVERSE SSH RELAY LOGIC ---

    async checkForceSshRelay() {
        try {
            await this.ensureMain();
            const flagPath = this.remoteRoot + '/force_ssh_relay.txt';
            return Boolean(await this.mainSftp.exists(flagPath));
        } catch (err) {
            console.error('Check Force SSH Relay Error:', err);
            return false;
        }
    }

    async setForceSshRelay(active) {
        await this.ensureMain();
        const flagPath = this.remoteRoot + '/force_ssh_relay.txt';
        try {
            if (active) {
                await this.mainSftp.put(Buffer.from('1'), flagPath);
            } else {
                if (await this.mainSftp.exists(flagPath)) {
                    await this.mainSftp.delete(flagPath);
                }
            }
        } catch (err) {
            console.error('Set Force SSH Relay Error:', err);
            throw err;
        }
    }

    // --- LOCKING LOGIC ---

    async checkLock() {
        if (!(await this.ensureMonitor())) {
            throw new Error('Connexion SFTP monitor impossible.');
        }
        try {
            if (!this.currentModpack) {
                await this.monitorSftp.cwd();
                return false;
            }
            const lockPath = this.modpackRoot + '/start.txt';
            return await this.monitorSftp.exists(lockPath);
        } catch (err) {
            this.isMonitorConnected = false;
            console.error('Check Lock Error:', err);
            throw err;
        }
    }

    async publishP2PCode(modpackName, code) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const codePath = root + '/p2p.txt';
        await this.mainSftp.put(Buffer.from(code), codePath);
    }

    async deleteP2PCode(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const codePath = root + '/p2p.txt';
        try {
            if (await this.mainSftp.exists(codePath)) {
                await this.mainSftp.delete(codePath);
            }
        } catch(e) {
            console.error('Erreur suppression p2p.txt:', e);
        }
    }

    async checkP2PCode(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const codePath = root + '/p2p.txt';
        try {
            if (await this.mainSftp.exists(codePath)) {
                const buffer = await this.mainSftp.get(codePath);
                return buffer.toString('utf8').trim();
            }
        } catch (e) {
            console.error('Erreur lecture p2p.txt:', e);
        }
        return null;
    }

    async publishSshTunnelPort(modpackName, port) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const portPath = root + '/ssh_tunnel.txt';
        await this.mainSftp.put(Buffer.from(String(port)), portPath);
    }

    async deleteSshTunnelPort(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const portPath = root + '/ssh_tunnel.txt';
        try {
            if (await this.mainSftp.exists(portPath)) {
                await this.mainSftp.delete(portPath);
            }
        } catch(e) {
            console.error('Erreur suppression ssh_tunnel.txt:', e);
        }
    }

    async checkSshTunnelPort(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const portPath = root + '/ssh_tunnel.txt';
        try {
            if (await this.mainSftp.exists(portPath)) {
                const buffer = await this.mainSftp.get(portPath);
                const rawPort = buffer.toString('utf8').trim();
                const parsed = parseInt(rawPort, 10);
                if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
                    return parsed;
                }
            }
        } catch (e) {
            console.error('Erreur lecture ssh_tunnel.txt:', e);
        }
        return null;
    }

    async createLock() {
        await this.ensureMain();
        const lockPath = this.modpackRoot + '/start.txt';
        // Ensure root exists (it should)
        if (!(await this.mainSftp.exists(this.modpackRoot))) {
            throw new Error(`Modpack ${this.currentModpack} introuvable sur le serveur.`);
        }
        const exists = await this.mainSftp.exists(lockPath);
        if (exists) {
            throw new Error('VERROU EXISTANT: Impossible de lancer la session.');
        }
        await this.mainSftp.put(Buffer.from("VERROU LAUNCHER"), lockPath);
        // Local lock file can stay at root as a flag for the app instance
        fs.writeFileSync(path.join(app.getPath('userData'), 'start.txt'), "VERROU LAUNCHER");
    }

    async deleteLock(modpackName) {
        await this.ensureMain();
        // Use override if provided, else current
        const root = this.getModpackRoot(modpackName);
        const lockPath = root + '/start.txt';
        try {
            await this.mainSftp.delete(lockPath);
        } catch (e) {
            console.log('Remote lock not found or already deleted');
        }
        const localLock = path.join(app.getPath('userData'), 'start.txt');
        if (fs.existsSync(localLock)) {
            fs.unlinkSync(localLock);
        }
    }

    async forceUnlockModpack(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const candidates = ['start.txt', 'p2p.txt', 'ssh_tunnel.txt', 'live_console.log'];
        const removedFiles = [];
        let hadLock = false;

        for (const filename of candidates) {
            const remotePath = `${root}/${filename}`;
            if (await this.mainSftp.exists(remotePath)) {
                await this.mainSftp.delete(remotePath);
                removedFiles.push(filename);
                if (filename === 'start.txt') hadLock = true;
            }
        }

        const localLock = path.join(app.getPath('userData'), 'start.txt');
        if (fs.existsSync(localLock)) {
            try { fs.unlinkSync(localLock); } catch (_) {}
        }

        return { hadLock, removedFiles };
    }

    // --- MOTEUR DE TRANSFERT SFTP NATIF (100% EN MÉMOIRE — ZÉRO CLÉ SUR DISQUE) ---

    async _sftpBatchTransfer(direction, items, progressConfig = null) {
        if (!Array.isArray(items) || items.length === 0) {
            if (progressConfig) {
                this.emit('progress', {
                    type: progressConfig.type,
                    label: progressConfig.label,
                    percent: 100,
                    transferredBytes: progressConfig.totalBytes || 0,
                    totalBytes: progressConfig.totalBytes || 0,
                    current: 0,
                    total: 0,
                    filename: 'Terminé',
                    speedBytesPerSec: 0
                });
            }
            return;
        }

        const connectOpts = buildSshConnectOptions(this.getConfig());
        const totalFiles = items.length;
        const computedTotalBytes = items.reduce((acc, it) => acc + (Number(it.size) || 0), 0);
        const totalBytes = (progressConfig && progressConfig.totalBytes) || computedTotalBytes;

        const maxWorkers = Math.min(4, items.length);
        const workers = [];
        let transferredBytes = 0;
        let completedFiles = 0;
        let nextIndex = 0;
        let lastEmitAt = 0;
        const startedAt = Date.now();

        const emitProgress = (filename, force = false) => {
            if (!progressConfig) return;
            const now = Date.now();
            if (!force && now - lastEmitAt < 150) return;
            lastEmitAt = now;

            let percent = 0;
            const percentStart = (progressConfig && Number.isFinite(progressConfig.percentStart)) ? progressConfig.percentStart : 0;
            const percentEnd = (progressConfig && Number.isFinite(progressConfig.percentEnd)) ? progressConfig.percentEnd : 100;
            const percentRange = Math.max(1, percentEnd - percentStart);
            if (totalBytes > 0) {
                const ratio = Math.min(1, transferredBytes / totalBytes);
                percent = Math.min(Math.max(percentStart, percentEnd - 1), Math.round(percentStart + ratio * percentRange));
            } else if (totalFiles > 0) {
                const ratio = Math.min(1, completedFiles / totalFiles);
                percent = Math.min(Math.max(percentStart, percentEnd - 1), Math.round(percentStart + ratio * percentRange));
            }
            const elapsedSec = Math.max(0.2, (now - startedAt) / 1000);
            const speedBytesPerSec = Math.round(transferredBytes / elapsedSec);

            this.emit('progress', {
                type: progressConfig.type,
                label: progressConfig.label,
                percent,
                transferredBytes,
                totalBytes,
                current: completedFiles,
                total: totalFiles,
                filename,
                speedBytesPerSec
            });
        };

        try {
            // Ouvrir le pool de sessions SFTP authentifiées en mémoire
            for (let i = 0; i < maxWorkers; i++) {
                const c = new Client();
                try {
                    await c.connect(connectOpts);
                    if (c.client && typeof c.client.setMaxListeners === 'function') {
                        c.client.setMaxListeners(0);
                    }
                    workers.push(c);
                } catch (connErr) {
                    try { await c.end(); } catch (_) {}
                    if (workers.length === 0) throw connErr;
                    break; // Continuer avec les workers déjà connectés si le serveur limite MaxSessions
                }
            }

            const runWorker = async (client) => {
                while (true) {
                    const idx = nextIndex++;
                    if (idx >= items.length) return;
                    const item = items[idx];
                    const baseName = path.basename(item.localPath || item.remotePath || 'fichier');

                    let attempt = 0;
                    const maxAttempts = 3;
                    while (true) {
                        attempt++;
                        let fileTransferred = 0;
                        try {
                            if (direction === 'download') {
                                const parentDir = path.dirname(item.localPath);
                                if (!fs.existsSync(parentDir)) {
                                    fs.mkdirSync(parentDir, { recursive: true });
                                }
                                await client.fastGet(item.remotePath, item.localPath, {
                                    concurrency: 64,
                                    chunkSize: 32768,
                                    step: (totalSoFar) => {
                                        const delta = Math.max(0, totalSoFar - fileTransferred);
                                        fileTransferred = totalSoFar;
                                        transferredBytes += delta;
                                        emitProgress(baseName);
                                    }
                                });
                                if (item.modifyTime && fs.existsSync(item.localPath)) {
                                    try {
                                        const mtimeDate = new Date(item.modifyTime);
                                        fs.utimesSync(item.localPath, mtimeDate, mtimeDate);
                                    } catch (_) {}
                                }
                            } else {
                                await client.fastPut(item.localPath, item.remotePath, {
                                    concurrency: 64,
                                    chunkSize: 32768,
                                    step: (totalSoFar) => {
                                        const delta = Math.max(0, totalSoFar - fileTransferred);
                                        fileTransferred = totalSoFar;
                                        transferredBytes += delta;
                                        emitProgress(baseName);
                                    }
                                });
                            }

                            // Garantir que la taille finale est comptabilisée même pour les fichiers de 0 octet
                            if (item.size && fileTransferred < item.size) {
                                transferredBytes += (item.size - fileTransferred);
                            }
                            completedFiles += 1;
                            emitProgress(baseName, true);
                            break;
                        } catch (err) {
                            // Retirer les octets partiels en cas de nouvelle tentative
                            transferredBytes = Math.max(0, transferredBytes - fileTransferred);
                            if (attempt >= maxAttempts) {
                                throw new Error(`Échec transfert SFTP (${baseName}) : ${err.message}`);
                            }
                            await new Promise((r) => setTimeout(r, 500 * attempt));
                        }
                    }
                }
            };

            await Promise.all(workers.map((w) => runWorker(w)));

            if (progressConfig) {
                this.emit('progress', {
                    type: progressConfig.type,
                    label: progressConfig.label,
                    percent: 100,
                    transferredBytes: totalBytes || transferredBytes,
                    totalBytes: totalBytes || transferredBytes,
                    current: totalFiles,
                    total: totalFiles,
                    filename: 'Terminé',
                    speedBytesPerSec: 0
                });
            }
        } finally {
            await Promise.all(workers.map((w) => w.end().catch(() => {})));
        }
    }

    _supportsSftpHardlink(client) {
        const sftpWrapper = client && client.sftp;
        return Boolean(
            sftpWrapper &&
            typeof sftpWrapper.ext_openssh_hardlink === 'function' &&
            sftpWrapper._extensions &&
            sftpWrapper._extensions['hardlink@openssh.com'] === '1'
        );
    }

    _sftpHardlinkOne(sftpWrapper, oldPath, newPath) {
        return new Promise((resolve, reject) => {
            try {
                sftpWrapper.ext_openssh_hardlink(oldPath, newPath, (err) => {
                    if (err) reject(err);
                    else resolve();
                });
            } catch (err) {
                reject(err);
            }
        });
    }

    async _sftpHardlinkBatch(linkItems, progressConfig = null) {
        if (!Array.isArray(linkItems) || linkItems.length === 0) {
            return { linkedCount: 0, failedItems: [] };
        }

        const connectOpts = buildSshConnectOptions(this.getConfig());
        const maxWorkers = Math.min(4, linkItems.length);
        const inFlightPerWorker = 16;
        const workers = [];
        const failedItems = [];
        let linkedCount = 0;
        let completedCount = 0;
        let nextIndex = 0;
        let lastEmitAt = 0;
        const totalLinks = linkItems.length;

        const emitLinkProgress = (filename, force = false) => {
            if (!progressConfig) return;
            const now = Date.now();
            if (!force && now - lastEmitAt < 150) return;
            lastEmitAt = now;
            const ratio = totalLinks > 0 ? completedCount / totalLinks : 1;
            const percent = Math.min(25, Math.max(5, Math.round(5 + ratio * 20)));
            this.emit('progress', {
                type: progressConfig.type,
                label: progressConfig.label,
                percent,
                transferredBytes: 0,
                totalBytes: progressConfig.totalBytes || 0,
                current: completedCount,
                total: totalLinks,
                filename,
                speedBytesPerSec: 0
            });
        };

        try {
            const connectHardlinkWorker = async () => {
                const c = new Client();
                try {
                    await c.connect(connectOpts);
                    if (!this._supportsSftpHardlink(c)) {
                        try { await c.end(); } catch (_) {}
                        const unsupportedErr = new Error('Extension SFTP hardlink@openssh.com non supportée par le serveur.');
                        unsupportedErr.code = 'HARDLINK_UNSUPPORTED';
                        throw unsupportedErr;
                    }
                    if (c.client && typeof c.client.setMaxListeners === 'function') {
                        c.client.setMaxListeners(0);
                    }
                    return c;
                } catch (connErr) {
                    try { await c.end(); } catch (_) {}
                    throw connErr;
                }
            };

            // Connecter le premier worker en premier pour échouer immédiatement si auth/extension impossible
            const firstWorker = await connectHardlinkWorker();
            workers.push(firstWorker);

            if (maxWorkers > 1) {
                const extraResults = await Promise.allSettled(
                    Array.from({ length: maxWorkers - 1 }, () => connectHardlinkWorker())
                );
                for (const res of extraResults) {
                    if (res.status === 'fulfilled') {
                        workers.push(res.value);
                    }
                }
            }

            const runWorker = async (client) => {
                const sftpWrapper = client.sftp;
                const runLane = async () => {
                    while (true) {
                        const idx = nextIndex++;
                        if (idx >= totalLinks) return;
                        const item = linkItems[idx];
                        const baseName = path.basename(item.remotePath || item.localPath || 'fichier');
                        try {
                            await this._sftpHardlinkOne(sftpWrapper, item.oldRemotePath, item.remotePath);
                            linkedCount += 1;
                        } catch (_) {
                            failedItems.push(item);
                        } finally {
                            completedCount += 1;
                            emitLinkProgress(baseName);
                        }
                    }
                };

                const lanes = Array.from({ length: Math.min(inFlightPerWorker, totalLinks) }, () => runLane());
                await Promise.all(lanes);
            };

            await Promise.all(workers.map((w) => runWorker(w)));
            emitLinkProgress('Liens prêts', true);
            return { linkedCount, failedItems };
        } finally {
            await Promise.all(workers.map((w) => w.end().catch(() => {})));
        }
    }

    async _sftpMkdirOne(client, dirPath) {
        const sftpWrapper = client && client.sftp;
        if (sftpWrapper && typeof sftpWrapper.mkdir === 'function') {
            await new Promise((resolve, reject) => {
                try {
                    sftpWrapper.mkdir(dirPath, (err) => {
                        if (!err) return resolve();
                        if (err.code === 2) return reject(err); // ENOENT: parent manquant
                        return resolve(); // Ex: code 4 (dossier déjà existant)
                    });
                } catch (err) {
                    reject(err);
                }
            }).catch(async (err) => {
                if (err && err.code === 2) {
                    try { await client.mkdir(dirPath, true); } catch (_) {}
                }
            });
            return;
        }
        try {
            await client.mkdir(dirPath, true);
        } catch (_) {}
    }

    async _sftpCreateDirsFast(baseDir, dirsIterable, client = this.mainSftp) {
        const cleanBase = String(baseDir).replace(/\/+$/, '');
        try {
            await client.mkdir(cleanBase, true);
        } catch (_) {}

        const allSubDirs = new Set();
        const basePrefix = cleanBase + '/';
        for (const rawDir of dirsIterable) {
            let d = String(rawDir).replace(/\/+$/, '');
            while (d && d.startsWith(basePrefix)) {
                allSubDirs.add(d);
                d = path.posix.dirname(d);
            }
        }
        if (allSubDirs.size === 0) return;

        const byDepth = new Map();
        for (const d of allSubDirs) {
            const depth = d.slice(basePrefix.length).split('/').length;
            if (!byDepth.has(depth)) byDepth.set(depth, []);
            byDepth.get(depth).push(d);
        }

        const depths = Array.from(byDepth.keys()).sort((a, b) => a - b);
        for (const depth of depths) {
            const levelDirs = byDepth.get(depth);
            const concurrency = Math.min(16, levelDirs.length);
            let nextIdx = 0;
            const runLane = async () => {
                while (true) {
                    const idx = nextIdx++;
                    if (idx >= levelDirs.length) return;
                    await this._sftpMkdirOne(client, levelDirs[idx]);
                }
            };
            await Promise.all(Array.from({ length: concurrency }, () => runLane()));
        }
    }

    async _listRemoteRecursive(remoteDir, relPrefix = '') {
        const entries = await this.mainSftp.list(remoteDir);
        const results = [];
        for (const entry of entries) {
            if (entry.name === '.' || entry.name === '..') continue;
            const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
            const fullRemote = `${remoteDir}/${entry.name}`;
            if (entry.type === 'd') {
                const sub = await this._listRemoteRecursive(fullRemote, relPath);
                results.push(...sub);
            } else if (entry.type === '-') {
                results.push({
                    relPath,
                    remotePath: fullRemote,
                    size: Number(entry.size) || 0,
                    modifyTime: Number(entry.modifyTime) || 0
                });
            }
        }
        return results;
    }

    async _sftpMirrorDownload(remoteDir, localDir, progressConfig = null) {
        await this.ensureMain();
        if (!fs.existsSync(localDir)) {
            fs.mkdirSync(localDir, { recursive: true });
        }

        const remoteFiles = await this._listRemoteRecursive(remoteDir);
        const remoteRelSet = new Set(remoteFiles.map((f) => f.relPath));

        // 1. Supprimer les fichiers locaux absents côté distant (comportement miroir -delete)
        const pruneLocal = (currentDir, relPrefix = '') => {
            if (!fs.existsSync(currentDir)) return;
            const items = fs.readdirSync(currentDir);
            for (const name of items) {
                const fullLocal = path.join(currentDir, name);
                const relPath = relPrefix ? `${relPrefix}/${name}` : name;
                if (relPath === 'version_manifest.json') continue;

                let stat;
                try { stat = fs.statSync(fullLocal); } catch (_) { continue; }
                if (stat.isDirectory()) {
                    pruneLocal(fullLocal, relPath);
                    try {
                        if (fs.readdirSync(fullLocal).length === 0) {
                            fs.rmdirSync(fullLocal);
                        }
                    } catch (_) {}
                } else if (!remoteRelSet.has(relPath)) {
                    try { fs.unlinkSync(fullLocal); } catch (_) {}
                }
            }
        };
        pruneLocal(localDir);

        // 2. Identifier les fichiers manquants ou modifiés
        const toDownload = [];
        let totalBytes = 0;
        for (const rf of remoteFiles) {
            const localPath = path.join(localDir, rf.relPath);
            let needsDownload = true;
            if (fs.existsSync(localPath)) {
                try {
                    const localStat = fs.statSync(localPath);
                    const sameSize = localStat.size === rf.size;
                    const mtimeClose = !rf.modifyTime || Math.abs(localStat.mtimeMs - rf.modifyTime) <= 2000;
                    if (sameSize && mtimeClose) {
                        needsDownload = false;
                    }
                } catch (_) {}
            }
            if (needsDownload) {
                toDownload.push({
                    remotePath: rf.remotePath,
                    localPath,
                    size: rf.size,
                    modifyTime: rf.modifyTime
                });
                totalBytes += rf.size;
            }
        }

        if (toDownload.length > 0) {
            await this._sftpBatchTransfer('download', toDownload, progressConfig ? {
                ...progressConfig,
                totalBytes,
                totalFiles: toDownload.length
            } : null);
        } else if (progressConfig) {
            this.emit('progress', {
                type: progressConfig.type,
                label: progressConfig.label,
                percent: 100,
                transferredBytes: 0,
                totalBytes: 0,
                current: 0,
                total: 0,
                filename: 'Déjà à jour',
                speedBytesPerSec: 0
            });
        }
    }

    async _sftpFullUpload(localDir, remoteDir, progressConfig = null) {
        await this.ensureMain();
        const filesToUpload = [];
        const dirsToCreate = new Set([remoteDir]);
        let totalBytes = 0;

        const walkLocal = (currentDir, relPrefix = '') => {
            const entries = fs.readdirSync(currentDir);
            for (const name of entries) {
                const lower = name.toLowerCase();
                if (lower === 'session.lock' || lower.endsWith('.lck')) continue;
                const fullLocal = path.join(currentDir, name);
                const relPath = relPrefix ? `${relPrefix}/${name}` : name;
                let stat;
                try { stat = fs.statSync(fullLocal); } catch (_) { continue; }
                if (stat.isDirectory()) {
                    dirsToCreate.add(`${remoteDir}/${relPath}`);
                    walkLocal(fullLocal, relPath);
                } else {
                    filesToUpload.push({
                        localPath: fullLocal,
                        remotePath: `${remoteDir}/${relPath}`,
                        size: stat.size
                    });
                    totalBytes += stat.size;
                }
            }
        };
        walkLocal(localDir);

        // Créer les répertoires distants nécessaires en parallèle niveau par niveau
        await this._sftpCreateDirsFast(remoteDir, dirsToCreate, this.mainSftp);

        await this._sftpBatchTransfer('upload', filesToUpload, progressConfig ? {
            ...progressConfig,
            totalBytes: progressConfig.totalBytes || totalBytes,
            totalFiles: filesToUpload.length
        } : null);
    }

    // --- VERSIONS & MANIFEST ---

    async getRemoteVersion() {
        await this.ensureMain();
        const savesPath = this.savesRoot;
        try {
            if (!(await this.mainSftp.exists(savesPath))) return 0;

            // Respect version_manifest.json (enables safe Rollback) as long as the target folder exists
            const manifestPath = `${this.modpackRoot}/version_manifest.json`;
            if (await this.mainSftp.exists(manifestPath)) {
                try {
                    const buf = await this.mainSftp.get(manifestPath);
                    const parsed = JSON.parse(buf.toString('utf8'));
                    const manifestVer = Number(parsed && parsed.version);
                    if (Number.isInteger(manifestVer) && manifestVer > 0) {
                        if (await this.mainSftp.exists(`${savesPath}/sauvegarde${manifestVer}`)) {
                            return manifestVer;
                        }
                    }
                } catch (_) {}
            }

            // Fallback: scan saves folder to find the highest existing save
            const list = await this.mainSftp.list(savesPath);
            const saves = list
                .filter(item => item.type === 'd' && item.name.startsWith('sauvegarde'))
                .map(item => {
                    const num = parseInt(item.name.replace('sauvegarde', ''), 10);
                    return isNaN(num) ? -1 : num;
                });
            return saves.length > 0 ? Math.max(...saves) : 0;
        } catch (e) {
            console.error('Error scanning remote saves:', e);
            return 0;
        }
    }

    getLocalServerVersion() {
        const localServerDir = this.getLocalServerPath();
        const manifestPath = path.join(localServerDir, 'version_manifest.json');
        if (fs.existsSync(manifestPath)) {
            try {
                const data = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
                return data.version || 0;
            } catch (e) {}
        }
        return 0;
    }

    async _hashFileMd5(filePath) {
        const stat = fs.statSync(filePath);
        const hash = crypto.createHash('md5');
        await new Promise((resolve, reject) => {
            const stream = fs.createReadStream(filePath);
            stream.on('data', d => hash.update(d));
            stream.on('end', resolve);
            stream.on('error', reject);
        });
        return { hash: hash.digest('hex'), size: stat.size };
    }

    async _updateRemoteSaveChecksums(remoteSaveDir, updaterFn) {
        await this.ensureMain();
        const remoteChecksumsPath = `${remoteSaveDir}/checksums.json`;
        if (!(await this.mainSftp.exists(remoteChecksumsPath))) return;
        const tempPath = path.join(app.getPath('userData'), `temp_srv_mods_chk_${Date.now()}.json`);
        try {
            await this.mainSftp.get(remoteChecksumsPath, tempPath);
            const checksums = JSON.parse(fs.readFileSync(tempPath, 'utf8'));
            await updaterFn(checksums);
            fs.writeFileSync(tempPath, JSON.stringify(checksums));
            // Supprimer l'ancien fichier avant put() pour ne pas tronquer un inode partagé par hardlink
            if (await this.mainSftp.exists(remoteChecksumsPath)) {
                await this.mainSftp.delete(remoteChecksumsPath);
            }
            await this.mainSftp.put(tempPath, remoteChecksumsPath);
        } catch (e) {
            console.warn('[ServerMods] Impossible de mettre à jour checksums.json distant:', e.message);
        } finally {
            try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch (_) {}
        }
    }

    // --- SERVER SYNC LOGIC ---

    async syncDownServer() {
        await this.ensureMain();
        
        const remoteVer = await this.getRemoteVersion();
        const localVer = this.getLocalServerVersion();
        const localServerDir = this.getLocalServerPath();
        const remoteDir = this.savesRoot + `/sauvegarde${remoteVer}`;

        console.log(`ServerSync: Remote=${remoteVer}, Local=${localVer}`);

        // Check if remote directory actually exists on new servers
        if (remoteVer === 0 && !(await this.mainSftp.exists(remoteDir))) {
            throw new Error("Aucune sauvegarde distante trouvée. Le serveur n'a pas encore été initialisé.");
        }

        // Ensure dir
        if (!fs.existsSync(localServerDir)) fs.mkdirSync(localServerDir, { recursive: true });

        const remoteChecksumsPath = remoteDir + '/checksums.json';
        let remoteChecksums = null;

        // Always fetch remote checksums.json to detect any file diff (even if localVer === remoteVer, e.g. server mods edited by admin)
        try {
            if (await this.mainSftp.exists(remoteChecksumsPath)) {
                const tempChecksums = path.join(app.getPath('userData'), 'temp_checksums.json');
                await this.mainSftp.get(remoteChecksumsPath, tempChecksums);
                remoteChecksums = JSON.parse(fs.readFileSync(tempChecksums, 'utf8'));
                fs.unlinkSync(tempChecksums);
            }
        } catch (e) {
            console.error('Error fetching remote checksums:', e);
        }

        if (remoteChecksums) {
            console.log(`Remote checksums found for v${remoteVer}. Generating local checksums for differential check...`);
            const { checksums: localChecksums } = await this.generateLocalChecksums(localServerDir);

            const downloadItems = [];
            let changesDetected = false;
            let downloadSize = 0;

            // Track files to delete
            const remoteFiles = new Set(Object.keys(remoteChecksums));
            const filesToDelete = [];

            for (const localFile of Object.keys(localChecksums)) {
                if (!remoteFiles.has(localFile)) {
                    filesToDelete.push(localFile);
                    changesDetected = true;
                }
            }

            // Check for new or modified files
            for (const [remoteFile, remoteData] of Object.entries(remoteChecksums)) {
                const remoteHash = typeof remoteData === 'string' ? remoteData : remoteData.hash;
                const remoteSize = typeof remoteData === 'object' ? (remoteData.size || 0) : 0;

                const localData = localChecksums[remoteFile];
                const localHash = localData ? (typeof localData === 'string' ? localData : localData.hash) : null;

                if (localHash !== remoteHash) {
                    const remoteFilePath = `${remoteDir}/${remoteFile}`;
                    const localFilePath = path.join(localServerDir, remoteFile);

                    const localDirPath = path.dirname(localFilePath);
                    if (!fs.existsSync(localDirPath)) {
                        fs.mkdirSync(localDirPath, { recursive: true });
                    }

                    downloadItems.push({
                        remotePath: remoteFilePath,
                        localPath: localFilePath,
                        size: remoteSize
                    });
                    changesDetected = true;
                    downloadSize += remoteSize;
                }
            }

            // Delete local files removed remotely
            for (const fileToDelete of filesToDelete) {
                const localFilePath = path.join(localServerDir, fileToDelete);
                if (fs.existsSync(localFilePath)) {
                    try {
                        if (fs.statSync(localFilePath).isDirectory()) {
                            fs.rmSync(localFilePath, { recursive: true, force: true });
                        } else {
                            fs.unlinkSync(localFilePath);
                        }
                    } catch(e) {
                        console.error(`Failed to delete local file ${localFilePath}:`, e);
                    }
                }
            }

            if (changesDetected) {
                if (downloadItems.length > 0) {
                    console.log(`Differential sync (SFTP): ${downloadItems.length} files to update. Taille totale estimée: ${this._formatSize(downloadSize)}`);
                    this.emit('progress', {
                        type: 'server-download',
                        label: 'Téléchargement différentiel...',
                        percent: 0,
                        transferredBytes: 0,
                        totalBytes: downloadSize,
                        current: 0,
                        total: downloadItems.length,
                        filename: 'Démarrage...',
                        speedBytesPerSec: 0
                    });
                    await this._sftpBatchTransfer('download', downloadItems, {
                        type: 'server-download',
                        label: 'Téléchargement différentiel...',
                        totalBytes: downloadSize,
                        totalFiles: downloadItems.length
                    });
                } else {
                    console.log('Differential sync: only deletions were needed.');
                }
            } else {
                console.log('Differential sync: Local files already match remote checksums exactly.');
            }
        } else if (localVer >= remoteVer && localVer > 0) {
            console.log('No remote checksums and local version is up to date. Starting local...');
            return localVer;
        } else {
            console.log(`No remote checksums. Performing full SFTP mirror synchronization for v${remoteVer}...`);
            this.emit('progress', {
                type: 'server-download',
                label: 'Téléchargement complet...',
                percent: 0,
                transferredBytes: 0,
                totalBytes: 0,
                current: 0,
                total: 0,
                filename: 'Synchronisation...',
                speedBytesPerSec: 0
            });
            await this._sftpMirrorDownload(remoteDir, localServerDir, {
                type: 'server-download',
                label: 'Téléchargement complet...'
            });
        }

        // Update Manifest in localServerDir (keep version numbers for readability & maintenance)
        fs.writeFileSync(
            path.join(localServerDir, 'version_manifest.json'),
            JSON.stringify({ version: remoteVer })
        );
        
        return remoteVer;
    }

    async syncUp(lastID, modpackName) {
        // Determine context (Current or Override)
        const remoteRoot = this.getModpackRoot(modpackName);
        const savesRoot = this.getSavesRoot(modpackName);
        const localServerDir = this.getLocalServerPath(modpackName);

        // Compute next unique save ID so a rollback never overwrites newer saves
        let maxExisting = Number(lastID) || 0;
        try {
            await this.ensureMain();
            if (await this.mainSftp.exists(savesRoot)) {
                const list = await this.mainSftp.list(savesRoot);
                for (const item of list) {
                    if (item.type === 'd' && /^sauvegarde\d+$/.test(item.name)) {
                        const num = parseInt(item.name.replace('sauvegarde', ''), 10);
                        if (num > maxExisting) maxExisting = num;
                    }
                }
            }
        } catch (_) {}
        const newID = maxExisting + 1;

        const newSaveRemote = savesRoot + `/sauvegarde${newID}`;
        const manifestRemote = remoteRoot + '/version_manifest.json';

        // --- EMPTY FOLDER CHECK ---
        if (!fs.existsSync(localServerDir)) {
             throw new Error("Dossier serveur local introuvable. Impossible d'uploader.");
        }

        // Check for actual files (ignore hidden/system if needed, but simple length check is good)
        const localFiles = fs.readdirSync(localServerDir);
        if (localFiles.length === 0) {
             console.log("Local Server Directory is empty. Skipping upload to prevent data loss.");
             // We return success to avoid erroring out the UI, but we effectively do nothing.
             // OR throw error? "Rien à sauvegarder" is cleaner.
             throw new Error("Aucune donnée serveur locale à sauvegarder (Dossier vide).");
        }
        // --------------------------

        console.log(`Uploading Server State to ${newSaveRemote} (Modpack: ${modpackName || this.currentModpack})...`);

        this.emit('progress', {
            type: 'server-upload',
            label: 'Analyse des fichiers modifiés...',
            percent: 2,
            transferredBytes: 0,
            totalBytes: 0,
            current: 0,
            total: 0,
            filename: 'Calcul des empreintes...',
            speedBytesPerSec: 0
        });

        // 1. Generate Local Checksums (avec cache local taille + mtimeMs et hachage parallèle)
        const { checksums: localChecksums, totalSize } = await this.generateLocalChecksums(localServerDir, (info) => {
            const ratio = info.total > 0 ? info.processed / info.total : 1;
            const percent = Math.min(3, Math.max(2, Math.round(2 + ratio)));
            this.emit('progress', {
                type: 'server-upload',
                label: 'Analyse des fichiers modifiés...',
                percent,
                transferredBytes: 0,
                totalBytes: 0,
                current: info.processed,
                total: info.total,
                filename: info.filename || 'Calcul des empreintes...',
                speedBytesPerSec: 0
            });
        });
        const checksumsPath = path.join(localServerDir, 'checksums.json');
        fs.writeFileSync(checksumsPath, JSON.stringify(localChecksums));

        try {
            let usedDifferential = false;
            const prevID = Number(lastID) || 0;

            if (prevID > 0) {
                const prevSaveRemote = `${savesRoot}/sauvegarde${prevID}`;
                const prevChecksumsRemote = `${prevSaveRemote}/checksums.json`;
                let remoteChecksums = null;

                await this.ensureMain();
                if (this._supportsSftpHardlink(this.mainSftp)) {
                    try {
                        if (await this.mainSftp.exists(prevChecksumsRemote)) {
                            const buf = await this.mainSftp.get(prevChecksumsRemote);
                            const parsed = JSON.parse(buf.toString('utf8'));
                            if (parsed && typeof parsed === 'object') {
                                remoteChecksums = parsed;
                            }
                        }
                    } catch (chkErr) {
                        console.warn(`[SyncUp] Impossible de lire ${prevChecksumsRemote}, bascule vers envoi complet:`, chkErr.message);
                    }
                } else {
                    console.log('[SyncUp] Extension SFTP hardlink@openssh.com indisponible, bascule vers envoi complet.');
                }

                if (remoteChecksums) {
                    const filesToLink = [];
                    const filesToUpload = [];
                    let uploadBytes = 0;

                    for (const [relPath, localData] of Object.entries(localChecksums)) {
                        const localHash = typeof localData === 'string' ? localData : localData.hash;
                        const localSize = typeof localData === 'object' ? (Number(localData.size) || 0) : 0;
                        const localPath = path.join(localServerDir, relPath);
                        const remotePath = `${newSaveRemote}/${relPath}`;

                        const remoteData = remoteChecksums[relPath];
                        const remoteHash = remoteData ? (typeof remoteData === 'string' ? remoteData : remoteData.hash) : null;
                        const remoteSize = (remoteData && typeof remoteData === 'object' && remoteData.size !== undefined)
                            ? Number(remoteData.size)
                            : null;

                        const isUnchanged = Boolean(
                            localHash &&
                            remoteHash &&
                            localHash === remoteHash &&
                            (remoteSize === null || localSize === remoteSize)
                        );

                        if (isUnchanged) {
                            filesToLink.push({
                                relPath,
                                localPath,
                                oldRemotePath: `${prevSaveRemote}/${relPath}`,
                                remotePath,
                                size: localSize
                            });
                        } else {
                            filesToUpload.push({
                                localPath,
                                remotePath,
                                size: localSize
                            });
                            uploadBytes += localSize;
                        }
                    }

                    console.log(`Envoi différentiel SFTP : ${filesToLink.length} fichier(s) inchangé(s) à lier (hardlink), ${filesToUpload.length} à envoyer (${this._formatSize(uploadBytes)} / ${this._formatSize(totalSize)}).`);

                    try {
                        await this.ensureMain();
                        const dirsToCreate = new Set([newSaveRemote]);
                        for (const it of [...filesToLink, ...filesToUpload]) {
                            let dir = path.posix.dirname(it.remotePath);
                            while (dir && dir.length > newSaveRemote.length && dir.startsWith(newSaveRemote + '/')) {
                                dirsToCreate.add(dir);
                                dir = path.posix.dirname(dir);
                            }
                        }
                        this.emit('progress', {
                            type: 'server-upload',
                            label: 'Préparation des dossiers distants...',
                            percent: 4,
                            transferredBytes: 0,
                            totalBytes: uploadBytes,
                            current: 0,
                            total: dirsToCreate.size,
                            filename: `${dirsToCreate.size} dossier(s)...`,
                            speedBytesPerSec: 0
                        });
                        await this._sftpCreateDirsFast(newSaveRemote, dirsToCreate, this.mainSftp);

                        if (filesToLink.length > 0) {
                            this.emit('progress', {
                                type: 'server-upload',
                                label: 'Création des liens côté serveur...',
                                percent: 5,
                                transferredBytes: 0,
                                totalBytes: uploadBytes,
                                current: 0,
                                total: filesToLink.length,
                                filename: 'Liaison instantanée...',
                                speedBytesPerSec: 0
                            });
                            const { failedItems } = await this._sftpHardlinkBatch(filesToLink, {
                                type: 'server-upload',
                                label: 'Création des liens côté serveur...',
                                totalBytes: uploadBytes
                            });
                            if (failedItems.length > 0) {
                                console.warn(`[SyncUp] ${failedItems.length} hardlink(s) échoué(s), bascule en envoi pour ces fichiers.`);
                                for (const f of failedItems) {
                                    filesToUpload.push({
                                        localPath: f.localPath,
                                        remotePath: f.remotePath,
                                        size: f.size
                                    });
                                    uploadBytes += (Number(f.size) || 0);
                                }
                            }
                        }

                        let checksumsSize = 0;
                        try { checksumsSize = fs.statSync(checksumsPath).size; } catch (_) {}
                        const uploadItems = [
                            ...filesToUpload,
                            {
                                localPath: checksumsPath,
                                remotePath: `${newSaveRemote}/checksums.json`,
                                size: checksumsSize
                            }
                        ];
                        const totalUploadBytes = uploadBytes + checksumsSize;

                        this.emit('progress', {
                            type: 'server-upload',
                            label: 'Envoi différentiel de la sauvegarde...',
                            percent: 25,
                            transferredBytes: 0,
                            totalBytes: totalUploadBytes,
                            current: 0,
                            total: uploadItems.length,
                            filename: 'Envoi des fichiers modifiés...',
                            speedBytesPerSec: 0
                        });

                        await this._sftpBatchTransfer('upload', uploadItems, {
                            type: 'server-upload',
                            label: 'Envoi différentiel de la sauvegarde...',
                            totalBytes: totalUploadBytes,
                            totalFiles: uploadItems.length,
                            percentStart: 25,
                            percentEnd: 100
                        });

                        usedDifferential = true;
                    } catch (diffErr) {
                        console.warn(`[SyncUp] Échec envoi différentiel (${diffErr.message}), nettoyage et bascule vers envoi complet.`);
                        try {
                            await this.ensureMain();
                            await this.mainSftp.rmdir(newSaveRemote, true);
                        } catch (_) {}
                    }
                }
            }

            if (!usedDifferential) {
                console.log(`Upload complet (SFTP natif) : Préparation de l'envoi. Taille totale estimée: ${this._formatSize(totalSize)}`);

                const totalFileCount = Object.keys(localChecksums).length + 1;

                try {
                    await this.ensureMain();
                    await this.mainSftp.mkdir(newSaveRemote, true);
                } catch(e) {}

                this.emit('progress', {
                    type: 'server-upload',
                    label: 'Envoi complet de la sauvegarde...',
                    percent: 5,
                    transferredBytes: 0,
                    totalBytes: totalSize,
                    current: 0,
                    total: totalFileCount,
                    filename: 'Connexion SFTP...',
                    speedBytesPerSec: 0
                });

                await this._sftpFullUpload(localServerDir, newSaveRemote, {
                    type: 'server-upload',
                    label: 'Envoi complet de la sauvegarde...',
                    totalBytes: totalSize,
                    totalFiles: totalFileCount
                });
            }
        } finally {
            // Cleanup checksums file locally to avoid clutter
            try {
                if (fs.existsSync(checksumsPath)) {
                    fs.unlinkSync(checksumsPath);
                }
            } catch (e) {}
        }

        // Update Remote Manifest
        await this.ensureMain();
        const tempManifest = path.join(app.getPath('userData'), 'temp_manifest_up.json');
        try {
            fs.writeFileSync(tempManifest, JSON.stringify({ version: newID }));
            await this.mainSftp.put(tempManifest, manifestRemote);
        } finally {
            try {
                if (fs.existsSync(tempManifest)) fs.unlinkSync(tempManifest);
            } catch (e) {}
        }
        
        // Update Local Server Manifest
        fs.writeFileSync(
            path.join(localServerDir, 'version_manifest.json'),
            JSON.stringify({ version: newID })
        );

        console.log('Upload complete.');
    }

    // --- CLIENT LOGIC ---

    async syncMods() {
        console.log('--- START CLIENT MOD SYNC (SFTP Natif) ---');
        const remoteModsPath = this.modpackRoot + '/mods';
        // Use local Minecraft Path: modpacks/{Name}/minecraft/mods
        const localMinecraftDir = this.getLocalMinecraftPath();
        const localModsPath = path.join(localMinecraftDir, 'mods');
        
        if (!fs.existsSync(localModsPath)) {
            fs.mkdirSync(localModsPath, { recursive: true });
        }

        try {
            await this._sftpMirrorDownload(remoteModsPath, localModsPath);
            const markerPath = path.join(this.getLocalModpackPath(), 'installed_pack.txt');
            fs.writeFileSync(markerPath, this.currentModpack);

            console.log('--- CLIENT MOD SYNC COMPLETE ---');
        } catch (e) {
            console.error('CRITICAL ERROR SYNCING MODS:', e);
            throw e;
        }
    }

    async getRemoteMcVersion() {
        await this.ensureMain();
        const versionPath = this.modpackRoot + '/version.txt';
        try {
            const temp = path.join(app.getPath('userData'), 'temp_version.txt');
            if (await this.mainSftp.exists(versionPath)) {
                await this.mainSftp.get(versionPath, temp);
                const ver = fs.readFileSync(temp, 'utf8').trim();
                fs.unlinkSync(temp);
                return ver && ver.length > 0 ? ver : null;
            }
        } catch (e) {
            console.error('Error reading version.txt:', e);
        }
        return null;
    }

    async getModpackVersion() {
        await this.ensureMain();
        const verPath = this.modpackRoot + '/m_ver.txt';
        const temp = path.join(app.getPath('userData'), 'temp_m_ver.txt');
        try {
            if (!(await this.mainSftp.exists(verPath))) {
                return "Non Définie";
            }
            await this.mainSftp.get(verPath, temp);
            const ver = fs.readFileSync(temp, 'utf8').trim();
            fs.unlinkSync(temp);
            return ver;
        } catch (e) { return "Non Définie"; }
    }

    async getRemoteAdminPassword() {
        await this.ensureMain();
        // Global Admin Password at root
        const passPath = this.remoteRoot + '/mdp.txt';
        try {
            const temp = path.join(app.getPath('userData'), 'temp_mdp.txt');
            if (await this.mainSftp.exists(passPath)) {
                await this.mainSftp.get(passPath, temp);
                const pass = fs.readFileSync(temp, 'utf8').trim();
                fs.unlinkSync(temp);
                return pass;
            }
        } catch (e) { return null; }
    }

    async updateRemoteAdminPassword(newPass) {
        await this.ensureMain();
        // Global Admin Password at root
        const passPath = this.remoteRoot + '/mdp.txt';
        await this.mainSftp.put(Buffer.from(newPass), passPath);
    }

    async getRemoteForgeFilename() {
        await this.ensureMain();
        const verPath = this.modpackRoot + '/f_ver.txt';
        const temp = path.join(app.getPath('userData'), 'temp_f_ver.txt');
        try {
            if (!(await this.mainSftp.exists(verPath))) {
                return null;
            }
            await this.mainSftp.get(verPath, temp);
            const ver = fs.readFileSync(temp, 'utf8').trim();
            fs.unlinkSync(temp);
            return ver;
        } catch (e) { return null; }
    }

    async downloadForgeInstaller(filename, destPath) {
        await this.ensureMain();
        const remotePath = this.modpackRoot + '/' + filename;
        await this.mainSftp.get(remotePath, destPath);
        if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
            throw new Error("Forge Installer download failed.");
        }
    }

    // --- REMOTE COMMANDS ---
    async checkRemoteCommand(modpackName = null) {
        if (!(await this.ensureMonitor())) return null;
        const cmdPath = this.getModpackRoot(modpackName) + '/cmd_remote.txt';
        try {
            if (await this.monitorSftp.exists(cmdPath)) {
                const temp = path.join(app.getPath('userData'), 'temp_cmd.txt');
                await this.monitorSftp.get(cmdPath, temp);
                const cmd = fs.readFileSync(temp, 'utf8').trim();
                fs.unlinkSync(temp);
                await this.monitorSftp.delete(cmdPath);
                return cmd;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    async sendRemoteCommand(cmd) {
        await this.ensureMain();
        const cmdPath = this.modpackRoot + '/cmd_remote.txt';
        await this.mainSftp.put(Buffer.from(cmd), cmdPath);
    }

    async publishLiveServerLog(modpackName, content) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const logPath = `${root}/live_console.log`;
        const maxBytes = 32768;
        let buf = Buffer.from(String(content ?? ''), 'utf8');
        if (buf.length > maxBytes) {
            buf = buf.subarray(buf.length - maxBytes);
        }
        await this.mainSftp.put(buf, logPath);
    }

    async deleteLiveServerLog(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const logPath = `${root}/live_console.log`;
        try {
            if (await this.mainSftp.exists(logPath)) {
                await this.mainSftp.delete(logPath);
            }
        } catch (e) {
            console.warn('Erreur suppression live_console.log:', e.message);
        }
    }

    async readLiveServerLog(modpackName = null) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const logPath = `${root}/live_console.log`;
        if (await this.mainSftp.exists(logPath)) {
            const buf = await this.mainSftp.get(logPath);
            return { status: 'remote-host', content: buf.toString('utf8') };
        }
        if (await this.mainSftp.exists(`${root}/start.txt`)) {
            return { status: 'remote-no-logs', content: '' };
        }
        return { status: 'offline', content: '' };
    }

    // --- ADMIN UPLOADS ---
    async updateVersions(mc, forge, modpackVersion, loader = null) { 
        await this.ensureMain();
        await this.mainSftp.put(Buffer.from(mc), this.modpackRoot + '/version.txt');
        await this.mainSftp.put(Buffer.from(forge), this.modpackRoot + '/f_ver.txt');
        await this.mainSftp.put(Buffer.from(modpackVersion), this.modpackRoot + '/m_ver.txt');
        if (loader === 'forge' || loader === 'neoforge') {
            await this.mainSftp.put(Buffer.from(loader), this.modpackRoot + '/type.txt');
        }
    }

    async deleteRemoteModpack(modpackName) {
        const raw = String(modpackName || '').trim();
        if (!raw || raw.includes('/') || raw.includes('\\') || raw === '.' || raw === '..') {
            throw new Error('Nom de modpack invalide.');
        }
        const safeName = path.basename(raw);
        if (!safeName || safeName === '.' || safeName === '..') {
            throw new Error('Nom de modpack invalide.');
        }
        await this.ensureMain();
        const packPath = `${this.remoteRoot}/modpacks/${safeName}`;
        if (await this.mainSftp.exists(`${packPath}/start.txt`)) {
            throw new Error('Impossible de supprimer ce modpack pendant qu\'une session est en cours.');
        }
        if (await this.mainSftp.exists(packPath)) {
            await this.mainSftp.rmdir(packPath, true);
        }
        if (this.currentModpack === safeName) {
            this.currentModpack = null;
        }
        return { success: true, name: safeName };
    }

    async getRemoteDiskSpace() {
        await this.ensureMain();
        const sftpWrapper = this.mainSftp && this.mainSftp.sftp;
        const supported = Boolean(
            sftpWrapper &&
            typeof sftpWrapper.ext_openssh_statvfs === 'function' &&
            sftpWrapper._extensions &&
            sftpWrapper._extensions['statvfs@openssh.com'] === '2'
        );
        if (!supported) {
            return { supported: false };
        }

        const statvfsOne = (remotePath) => new Promise((resolve, reject) => {
            try {
                sftpWrapper.ext_openssh_statvfs(remotePath, (err, stats) => {
                    if (err) reject(err);
                    else resolve(stats);
                });
            } catch (err) {
                reject(err);
            }
        });

        let stats;
        const primaryPath = this.remoteRoot || '/';
        try {
            stats = await statvfsOne(primaryPath);
        } catch (err) {
            if (primaryPath !== '/') {
                stats = await statvfsOne('/');
            } else {
                throw err;
            }
        }

        const unit = Number(stats.f_frsize) || Number(stats.f_bsize) || 4096;
        const totalBytes = Number(stats.f_blocks) * unit;
        const freeBytes = Number(stats.f_bavail) * unit;
        const usedBytes = Math.max(0, totalBytes - Number(stats.f_bfree) * unit);
        const usedPercent = totalBytes > 0
            ? Math.min(100, Math.max(0, Math.round((usedBytes / totalBytes) * 100)))
            : 0;

        return { supported: true, totalBytes, freeBytes, usedBytes, usedPercent };
    }

    async listRemoteSaves() {
        await this.ensureMain();
        const activeVersion = await this.getRemoteVersion();
        const savesDir = this.savesRoot;
        if (!(await this.mainSftp.exists(savesDir))) {
            return { activeVersion, saves: [] };
        }
        const list = await this.mainSftp.list(savesDir);
        const saves = list
            .filter(item => item.type === 'd')
            .map(item => {
                const match = item.name.match(/^sauvegarde(\d+)$/);
                if (!match) return null;
                const id = Number(match[1]);
                return {
                    id,
                    name: item.name,
                    modifyTime: item.modifyTime || 0,
                    isActive: id === activeVersion,
                    sizeBytes: null,
                    fileCount: null
                };
            })
            .filter(Boolean)
            .sort((a, b) => b.id - a.id);

        // Read checksums.json in memory (up to 30 saves) for instant size/file count display
        for (const save of saves.slice(0, 30)) {
            try {
                const chkPath = `${savesDir}/${save.name}/checksums.json`;
                if (await this.mainSftp.exists(chkPath)) {
                    const buf = await this.mainSftp.get(chkPath);
                    const parsed = JSON.parse(buf.toString('utf8'));
                    const entries = Object.values(parsed);
                    save.fileCount = entries.length;
                    save.sizeBytes = entries.reduce((acc, entry) => {
                        return acc + (entry && typeof entry === 'object' ? (Number(entry.size) || 0) : 0);
                    }, 0);
                }
            } catch (_) {}
        }

        return { activeVersion, saves };
    }

    async rollbackRemoteSave(saveId) {
        const id = Number(saveId);
        if (!Number.isInteger(id) || id <= 0) {
            throw new Error('Identifiant de sauvegarde invalide.');
        }
        await this.ensureMain();
        if (await this.mainSftp.exists(`${this.modpackRoot}/start.txt`)) {
            throw new Error('Impossible de changer de sauvegarde pendant qu\'une session est en cours.');
        }
        const savePath = `${this.savesRoot}/sauvegarde${id}`;
        if (!(await this.mainSftp.exists(savePath))) {
            throw new Error(`Sauvegarde sauvegarde${id} introuvable.`);
        }
        await this.mainSftp.put(
            Buffer.from(JSON.stringify({ version: id })),
            `${this.modpackRoot}/version_manifest.json`
        );
        return { success: true, activeVersion: id };
    }

    async deleteRemoteSave(saveId) {
        const id = Number(saveId);
        if (!Number.isInteger(id) || id <= 0) {
            throw new Error('Identifiant de sauvegarde invalide.');
        }
        await this.ensureMain();
        if (await this.mainSftp.exists(`${this.modpackRoot}/start.txt`)) {
            throw new Error('Impossible de supprimer une sauvegarde pendant qu\'une session est en cours.');
        }
        const activeVersion = await this.getRemoteVersion();
        if (id === activeVersion) {
            throw new Error('Impossible de supprimer la sauvegarde active. Activez d\'abord une autre version.');
        }
        const savePath = `${this.savesRoot}/sauvegarde${id}`;
        if (await this.mainSftp.exists(savePath)) {
            await this.mainSftp.rmdir(savePath, true);
        }
        return { success: true, deletedId: id };
    }

    async readServerProperties() {
        await this.ensureMain();
        const saveVersion = await this.getRemoteVersion();
        if (saveVersion <= 0) {
            return { saveVersion: 0, exists: false, content: '' };
        }
        const propsPath = `${this.savesRoot}/sauvegarde${saveVersion}/server.properties`;
        if (!(await this.mainSftp.exists(propsPath))) {
            return { saveVersion, exists: false, content: '' };
        }
        const buf = await this.mainSftp.get(propsPath);
        return { saveVersion, exists: true, content: buf.toString('utf8') };
    }

    async saveServerProperties(content) {
        await this.ensureMain();
        if (await this.mainSftp.exists(`${this.modpackRoot}/start.txt`)) {
            throw new Error('Impossible de modifier server.properties pendant qu\'une session est en cours.');
        }
        const saveVersion = await this.getRemoteVersion();
        if (saveVersion <= 0) {
            throw new Error('Aucune sauvegarde serveur initialisée pour ce modpack.');
        }
        const remoteSaveDir = `${this.savesRoot}/sauvegarde${saveVersion}`;
        const propsPath = `${remoteSaveDir}/server.properties`;
        const buf = Buffer.from(String(content ?? ''), 'utf8');
        // Supprimer l'ancien fichier avant put() pour ne pas tronquer un inode partagé par hardlink
        if (await this.mainSftp.exists(propsPath)) {
            await this.mainSftp.delete(propsPath);
        }
        await this.mainSftp.put(buf, propsPath);

        const hash = crypto.createHash('md5').update(buf).digest('hex');
        await this._updateRemoteSaveChecksums(remoteSaveDir, (checksums) => {
            checksums['server.properties'] = { hash, size: buf.length };
        });

        return { success: true, saveVersion };
    }

    async checkUpdate() {
        await this.ensureMain();
        try {
            const updateDir = this.remoteRoot + '/launcher_update';
            if (!(await this.mainSftp.exists(updateDir))) return null;
            const list = await this.mainSftp.list(updateDir);
            let highestVersion = null;
            let targetFilename = null;
            const semver = require('semver');

            for (const item of list) {
                if (item.type !== 'd') {
                    const match = item.name.match(/^KORE-Setup-([\d\.]+)\.exe$/);
                    if (match) {
                        const version = match[1];
                        if (semver.valid(version)) {
                            if (!highestVersion || semver.gt(version, highestVersion)) {
                                highestVersion = version;
                                targetFilename = item.name;
                            }
                        }
                    }
                }
            }

            if (highestVersion && targetFilename) {
                return { version: highestVersion, filename: targetFilename };
            }
            return null;
        } catch (e) {
            console.error("Erreur vérification maj:", e);
            return null;
        }
    }

    async downloadUpdate(localPath, filename, onProgress) {
        const cfg = this.getConfig();
        if (!filename) throw new Error("Nom du fichier de mise à jour manquant.");

        // Use a new temporary connection for downloading the update to avoid blocking main channel
        const sftp = new Client();

        try {
            await sftp.connect(buildSshConnectOptions(cfg));
            const updateFile = cfg.remoteRoot + '/launcher_update/' + filename;
            const exists = await sftp.exists(updateFile);
            if (!exists) throw new Error(`Fichier ${filename} introuvable sur le serveur.`);

            const options = {};
            if (onProgress) {
                options.step = (totalTransferred, chunk, total) => {
                    if (total > 0) {
                        onProgress(totalTransferred, total);
                    }
                };
            }

            await sftp.fastGet(updateFile, localPath, options);
            await sftp.end();
            return true;
        } catch (e) {
            console.error("Erreur téléchargement maj:", e);
            try { await sftp.end(); } catch (err) {}
            throw e;
        }
    }

    async listLauncherUpdates() {
        await this.ensureMain();
        const updateDir = this.remoteRoot + '/launcher_update';
        if (!(await this.mainSftp.exists(updateDir))) {
            return { files: [], latestVersion: null, latestFilename: null };
        }
        const list = await this.mainSftp.list(updateDir);
        const semver = require('semver');
        let latestVersion = null;
        let latestFilename = null;

        const files = list
            .filter(item => item.type !== 'd')
            .map(item => {
                const match = item.name.match(/^KORE-Setup-([\d\.]+)\.exe$/);
                const version = match && semver.valid(match[1]) ? match[1] : null;
                const isValidFormat = Boolean(version);
                if (version && (!latestVersion || semver.gt(version, latestVersion))) {
                    latestVersion = version;
                    latestFilename = item.name;
                }
                return {
                    name: item.name,
                    size: Number(item.size) || 0,
                    modifyTime: item.modifyTime || 0,
                    version,
                    isValidFormat
                };
            });

        files.sort((a, b) => {
            if (a.version && b.version) {
                return semver.rcompare(a.version, b.version);
            }
            if (a.version) return -1;
            if (b.version) return 1;
            return a.name.localeCompare(b.name);
        });

        return { files, latestVersion, latestFilename };
    }

    async uploadLauncherUpdate(localPath, onProgress) {
        if (!localPath || typeof localPath !== 'string' || !fs.existsSync(localPath)) {
            throw new Error("Fichier exécutable local introuvable.");
        }
        const safeName = path.basename(localPath);
        if (!safeName.toLowerCase().endsWith('.exe')) {
            throw new Error("Seuls les fichiers .exe sont acceptés.");
        }

        const cfg = this.getConfig();
        const updateDir = cfg.remoteRoot + '/launcher_update';
        const remotePath = `${updateDir}/${safeName}`;
        const sftp = new Client();

        try {
            await sftp.connect(buildSshConnectOptions(cfg));
            if (!(await sftp.exists(updateDir))) {
                await sftp.mkdir(updateDir, true);
            }

            const options = {};
            if (typeof onProgress === 'function') {
                options.step = (totalTransferred, chunk, total) => {
                    if (total > 0) {
                        onProgress(totalTransferred, total);
                    }
                };
            }

            await sftp.fastPut(localPath, remotePath, options);
            return { success: true, filename: safeName };
        } finally {
            try { await sftp.end(); } catch (_) {}
        }
    }

    async deleteLauncherUpdate(filename) {
        const safeName = path.basename(String(filename || '').trim());
        if (!safeName || safeName === '.' || safeName === '..') {
            throw new Error("Nom de fichier invalide.");
        }
        await this.ensureMain();
        const remotePath = `${this.remoteRoot}/launcher_update/${safeName}`;
        if (await this.mainSftp.exists(remotePath)) {
            await this.mainSftp.delete(remotePath);
        }
        return { success: true, filename: safeName };
    }

    async listRemoteMods() {
        await this.ensureMain();
        const remoteModsPath = this.modpackRoot + '/mods';
        try {
            if (!(await this.mainSftp.exists(remoteModsPath))) return [];
            const list = await this.mainSftp.list(remoteModsPath);
            return list.filter(f => f.type !== 'd').map(f => f.name);
        } catch(e) { return []; }
    }

    async deleteRemoteMod(filename) {
        await this.ensureMain();
        const safeName = path.basename(filename);
        const remotePath = this.modpackRoot + '/mods/' + safeName;
        await this.mainSftp.delete(remotePath);
    }

    async uploadMods(filePaths) {
        await this.ensureMain();
        const remoteModsPath = this.modpackRoot + '/mods';
        if (!(await this.mainSftp.exists(remoteModsPath))) {
            await this.mainSftp.mkdir(remoteModsPath);
        }
        let total = filePaths.length;
        let current = 0;
        for(const localPath of filePaths) {
            const filename = path.basename(localPath);
            this.emit('progress', { type: 'upload-mods', current: current, total: total, filename: filename });
            await this.mainSftp.put(localPath, remoteModsPath + '/' + filename);
            current++;
            this.emit('progress', { type: 'upload-mods', current: current, total: total, filename: filename });
        }
    }

    // --- ADMIN SERVER MODS MANAGEMENT (in latest sauvegardeN/mods) ---
    async listRemoteServerMods() {
        await this.ensureMain();
        const remoteVer = await this.getRemoteVersion();
        if (remoteVer <= 0) {
            return { saveVersion: 0, mods: [] };
        }
        const remoteServerModsPath = `${this.savesRoot}/sauvegarde${remoteVer}/mods`;
        try {
            if (!(await this.mainSftp.exists(remoteServerModsPath))) {
                return { saveVersion: remoteVer, mods: [] };
            }
            const list = await this.mainSftp.list(remoteServerModsPath);
            const mods = list.filter(f => f.type !== 'd').map(f => f.name);
            return { saveVersion: remoteVer, mods };
        } catch (e) {
            return { saveVersion: remoteVer, mods: [] };
        }
    }

    async deleteRemoteServerMod(filename) {
        await this.ensureMain();
        const lockPath = this.modpackRoot + '/start.txt';
        if (await this.mainSftp.exists(lockPath)) {
            throw new Error("Impossible de modifier les mods serveur pendant qu'une session est en cours.");
        }
        const remoteVer = await this.getRemoteVersion();
        if (remoteVer <= 0) {
            throw new Error("Aucune sauvegarde serveur trouvée sur le SFTP.");
        }
        const safeName = path.basename(filename);
        const remoteSaveDir = `${this.savesRoot}/sauvegarde${remoteVer}`;
        const remotePath = `${remoteSaveDir}/mods/${safeName}`;
        await this.mainSftp.delete(remotePath);

        await this._updateRemoteSaveChecksums(remoteSaveDir, (checksums) => {
            delete checksums[`mods/${safeName}`];
        });
    }

    async uploadServerMods(filePaths) {
        await this.ensureMain();
        const lockPath = this.modpackRoot + '/start.txt';
        if (await this.mainSftp.exists(lockPath)) {
            throw new Error("Impossible d'envoyer des mods serveur pendant qu'une session est en cours.");
        }
        const remoteVer = await this.getRemoteVersion();
        if (remoteVer <= 0) {
            throw new Error("Aucune sauvegarde serveur initialisée pour ce modpack. Importez d'abord une sauvegarde dans l'onglet Sauvegardes.");
        }

        const remoteSaveDir = `${this.savesRoot}/sauvegarde${remoteVer}`;
        const remoteServerModsPath = `${remoteSaveDir}/mods`;
        if (!(await this.mainSftp.exists(remoteServerModsPath))) {
            await this.mainSftp.mkdir(remoteServerModsPath, true);
        }

        const total = filePaths.length;
        let current = 0;
        const uploadedHashes = {};

        for (const localPath of filePaths) {
            const filename = path.basename(localPath);
            const remoteModPath = `${remoteServerModsPath}/${filename}`;
            this.emit('progress', { type: 'upload-server-mods', current, total, filename });
            // Supprimer l'ancien mod avant put() pour ne pas tronquer un inode partagé par hardlink
            if (await this.mainSftp.exists(remoteModPath)) {
                await this.mainSftp.delete(remoteModPath);
            }
            await this.mainSftp.put(localPath, remoteModPath);
            uploadedHashes[`mods/${filename}`] = await this._hashFileMd5(localPath);
            current++;
            this.emit('progress', { type: 'upload-server-mods', current, total, filename });
        }

        await this._updateRemoteSaveChecksums(remoteSaveDir, (checksums) => {
            Object.assign(checksums, uploadedHashes);
        });
    }

    async uploadCustomSave(localPath) {
        await this.ensureMain();
        const remoteVer = await this.getRemoteVersion();
        const newID = remoteVer + 1;
        const newSaveRemote = this.savesRoot + `/sauvegarde${newID}`;
        
        let totalFiles = 0;
        let uploadedFiles = 0;
        const countFiles = (dir) => {
            const files = fs.readdirSync(dir);
            for(const file of files) {
                if(fs.statSync(path.join(dir, file)).isDirectory()) countFiles(path.join(dir, file));
                else totalFiles++;
            }
        };
        countFiles(localPath);

        const uploadListener = (info) => {
            uploadedFiles++;
            this.emit('progress', { type: 'upload-save', current: uploadedFiles, total: totalFiles, filename: path.basename(info.source) });
        };

        this.mainSftp.on('upload', uploadListener);

        try {
            await this.mainSftp.mkdir(newSaveRemote, true); // Ensure target parent exists
            await this.mainSftp.uploadDir(localPath, newSaveRemote);
        } finally {
            if (typeof this.mainSftp.removeListener === 'function') {
                this.mainSftp.removeListener('upload', uploadListener);
            }
        }
        
        // Generate and upload checksums.json so differential sync works immediately on custom saves too
        try {
            const { checksums } = await this.generateLocalChecksums(localPath);
            const tempChecksums = path.join(app.getPath('userData'), `temp_custom_chk_${Date.now()}.json`);
            try {
                fs.writeFileSync(tempChecksums, JSON.stringify(checksums));
                await this.mainSftp.put(tempChecksums, `${newSaveRemote}/checksums.json`);
            } finally {
                try { if (fs.existsSync(tempChecksums)) fs.unlinkSync(tempChecksums); } catch (_) {}
            }
        } catch (e) {
            console.warn('[UploadCustomSave] Impossible de générer checksums.json:', e.message);
        }

        // Manifest
        const manifestRemote = this.modpackRoot + '/version_manifest.json';
        const tempManifest = path.join(app.getPath('userData'), 'temp_manifest_up.json');
        fs.writeFileSync(tempManifest, JSON.stringify({ version: newID }));
        await this.mainSftp.put(tempManifest, manifestRemote);
        fs.unlinkSync(tempManifest);
    }
}

module.exports = new ShspManager();
