// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Client = require('ssh2-sftp-client');
const semver = require('semver');
const { app } = require('electron');
const { buildSshConnectOptions } = require('../security');

const adminMethods = {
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
                const hasLegacyFiles = list.some((i) => i.type !== 'd' && filesToMove.includes(i.name));
                const oldMods = this.remoteRoot + '/mods';
                const hasLegacyMods = list.some((i) => i.type === 'd' && i.name === 'mods');
                const saveFolders = list.filter((i) => i.type === 'd' && i.name.startsWith('sauvegarde'));

                if (!hasLegacyFiles && !hasLegacyMods && saveFolders.length === 0) {
                    console.log('INIT: Aucune donnée historique détectée. Création du dossier "modpacks" vide.');
                    await this.mainSftp.mkdir(modpacksPath, true);
                    return false;
                }

                console.log('MIGRATION: "modpacks" folder missing with legacy data. Starting migration...');

                await this.mainSftp.mkdir(defaultPackPath, true);
                await this.mainSftp.mkdir(defaultPackPath + '/mods', true);
                await this.mainSftp.mkdir(defaultPackPath + '/saves', true);

                for (const file of filesToMove) {
                    if (await this.mainSftp.exists(this.remoteRoot + '/' + file)) {
                        await this.mainSftp.rename(this.remoteRoot + '/' + file, defaultPackPath + '/' + file);
                    }
                }

                if (hasLegacyMods && await this.mainSftp.exists(oldMods)) {
                    await this.mainSftp.rmdir(defaultPackPath + '/mods');
                    await this.mainSftp.rename(oldMods, defaultPackPath + '/mods');
                }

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
    },

    async listModpacks() {
        await this.ensureMain();
        const modpacksPath = this.remoteRoot + '/modpacks';
        try {
            if (!(await this.mainSftp.exists(modpacksPath))) return [];
            const list = await this.mainSftp.list(modpacksPath);
            return list.filter((i) => i.type === 'd').map((i) => i.name);
        } catch (e) { return []; }
    },

    async createModpack(name, loader = 'forge') {
        await this.ensureMain();
        const packPath = this.remoteRoot + '/modpacks/' + name;
        if (await this.mainSftp.exists(packPath)) throw new Error('Modpack déjà existant.');

        await this.mainSftp.mkdir(packPath, true);
        await this.mainSftp.mkdir(packPath + '/mods');
        await this.mainSftp.mkdir(packPath + '/saves');

        if (loader === 'neoforge') {
            await this.mainSftp.put(Buffer.from("1.20.4"), packPath + '/version.txt');
            await this.mainSftp.put(Buffer.from("20.4.236"), packPath + '/f_ver.txt');
        } else {
            await this.mainSftp.put(Buffer.from("1.20.1"), packPath + '/version.txt');
        }

        await this.mainSftp.put(Buffer.from("1.0"), packPath + '/m_ver.txt');
        await this.mainSftp.put(Buffer.from(loader), packPath + '/type.txt');
    },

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
        return 'forge';
    },

    async getRemoteAdminPassword() {
        await this.ensureMain();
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
    },

    async updateRemoteAdminPassword(newPass) {
        await this.ensureMain();
        const passPath = this.remoteRoot + '/mdp.txt';
        await this.mainSftp.put(Buffer.from(newPass), passPath);
    },

    // --- ADMIN UPLOADS ---

    async updateVersions(mc, forge, modpackVersion, loader = null) {
        await this.ensureMain();
        await this.mainSftp.put(Buffer.from(mc), this.modpackRoot + '/version.txt');
        await this.mainSftp.put(Buffer.from(forge), this.modpackRoot + '/f_ver.txt');
        await this.mainSftp.put(Buffer.from(modpackVersion), this.modpackRoot + '/m_ver.txt');
        if (loader === 'forge' || loader === 'neoforge') {
            await this.mainSftp.put(Buffer.from(loader), this.modpackRoot + '/type.txt');
        }
    },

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
    },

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
    },

    async listRemoteSaves() {
        await this.ensureMain();
        const activeVersion = await this.getRemoteVersion();
        const savesDir = this.savesRoot;
        if (!(await this.mainSftp.exists(savesDir))) {
            return { activeVersion, saves: [] };
        }
        const list = await this.mainSftp.list(savesDir);
        const saves = list
            .filter((item) => item.type === 'd')
            .map((item) => {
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
    },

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
    },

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
    },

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
    },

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
        if (await this.mainSftp.exists(propsPath)) {
            await this.mainSftp.delete(propsPath);
        }
        await this.mainSftp.put(buf, propsPath);

        const hash = crypto.createHash('md5').update(buf).digest('hex');
        await this._updateRemoteSaveChecksums(remoteSaveDir, (checksums) => {
            checksums['server.properties'] = { hash, size: buf.length };
        });

        return { success: true, saveVersion };
    },

    async checkUpdate() {
        await this.ensureMain();
        try {
            const updateDir = this.remoteRoot + '/launcher_update';
            if (!(await this.mainSftp.exists(updateDir))) return null;
            const list = await this.mainSftp.list(updateDir);
            let highestVersion = null;
            let targetFilename = null;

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
    },

    async downloadUpdate(localPath, filename, onProgress) {
        const cfg = this.getConfig();
        if (!filename) throw new Error("Nom du fichier de mise à jour manquant.");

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
    },

    async listLauncherUpdates() {
        await this.ensureMain();
        const updateDir = this.remoteRoot + '/launcher_update';
        if (!(await this.mainSftp.exists(updateDir))) {
            return { files: [], latestVersion: null, latestFilename: null };
        }
        const list = await this.mainSftp.list(updateDir);
        let latestVersion = null;
        let latestFilename = null;

        const files = list
            .filter((item) => item.type !== 'd')
            .map((item) => {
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
    },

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
    },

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
    },

    async listRemoteMods() {
        await this.ensureMain();
        const remoteModsPath = this.modpackRoot + '/mods';
        try {
            if (!(await this.mainSftp.exists(remoteModsPath))) return [];
            const list = await this.mainSftp.list(remoteModsPath);
            return list.filter((f) => f.type !== 'd').map((f) => f.name);
        } catch (e) { return []; }
    },

    async deleteRemoteMod(filename) {
        await this.ensureMain();
        const safeName = path.basename(filename);
        const remotePath = this.modpackRoot + '/mods/' + safeName;
        await this.mainSftp.delete(remotePath);
    },

    async uploadMods(filePaths) {
        await this.ensureMain();
        const remoteModsPath = this.modpackRoot + '/mods';
        if (!(await this.mainSftp.exists(remoteModsPath))) {
            await this.mainSftp.mkdir(remoteModsPath);
        }
        const total = filePaths.length;
        let current = 0;
        for (const localPath of filePaths) {
            const filename = path.basename(localPath);
            this.emit('progress', { type: 'upload-mods', current, total, filename });
            await this.mainSftp.put(localPath, remoteModsPath + '/' + filename);
            current++;
            this.emit('progress', { type: 'upload-mods', current, total, filename });
        }
    },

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
            const mods = list.filter((f) => f.type !== 'd').map((f) => f.name);
            return { saveVersion: remoteVer, mods };
        } catch (e) {
            return { saveVersion: remoteVer, mods: [] };
        }
    },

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
    },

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
    },

    async uploadCustomSave(localPath) {
        await this.ensureMain();
        const remoteVer = await this.getRemoteVersion();
        const newID = remoteVer + 1;
        const newSaveRemote = this.savesRoot + `/sauvegarde${newID}`;

        let totalFiles = 0;
        let uploadedFiles = 0;
        const countFiles = (dir) => {
            const files = fs.readdirSync(dir);
            for (const file of files) {
                if (fs.statSync(path.join(dir, file)).isDirectory()) countFiles(path.join(dir, file));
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
            await this.mainSftp.mkdir(newSaveRemote, true);
            await this.mainSftp.uploadDir(localPath, newSaveRemote);
        } finally {
            if (typeof this.mainSftp.removeListener === 'function') {
                this.mainSftp.removeListener('upload', uploadListener);
            }
        }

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

        const manifestRemote = this.modpackRoot + '/version_manifest.json';
        const tempManifest = path.join(app.getPath('userData'), 'temp_manifest_up.json');
        fs.writeFileSync(tempManifest, JSON.stringify({ version: newID }));
        await this.mainSftp.put(tempManifest, manifestRemote);
        fs.unlinkSync(tempManifest);
    }
};

module.exports = { adminMethods };
