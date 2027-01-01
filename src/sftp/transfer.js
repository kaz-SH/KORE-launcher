// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const Client = require('ssh2-sftp-client');
const { buildSshConnectOptions } = require('../security');
const i18n = require('../i18n');

const transferMethods = {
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
                    filename: i18n.t('progress.done'),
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
                            transferredBytes = Math.max(0, transferredBytes - fileTransferred);
                            if (attempt >= maxAttempts) {
                                throw new Error(i18n.t('errors.transferFailed', { file: baseName, message: err.message }));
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
                    filename: i18n.t('progress.done'),
                    speedBytesPerSec: 0
                });
            }
        } finally {
            await Promise.all(workers.map((w) => w.end().catch(() => {})));
        }
    },

    _supportsSftpHardlink(client) {
        const sftpWrapper = client && client.sftp;
        return Boolean(
            sftpWrapper &&
            typeof sftpWrapper.ext_openssh_hardlink === 'function' &&
            sftpWrapper._extensions &&
            sftpWrapper._extensions['hardlink@openssh.com'] === '1'
        );
    },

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
    },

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
                        const unsupportedErr = new Error(i18n.t('errors.hardlinkUnsupported'));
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
            emitLinkProgress(i18n.t('progress.linksReady'), true);
            return { linkedCount, failedItems };
        } finally {
            await Promise.all(workers.map((w) => w.end().catch(() => {})));
        }
    },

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
    },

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
    },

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
    },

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
                filename: i18n.t('progress.upToDate'),
                speedBytesPerSec: 0
            });
        }
    },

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

        await this._sftpCreateDirsFast(remoteDir, dirsToCreate, this.mainSftp);

        await this._sftpBatchTransfer('upload', filesToUpload, progressConfig ? {
            ...progressConfig,
            totalBytes: progressConfig.totalBytes || totalBytes,
            totalFiles: filesToUpload.length
        } : null);
    }
};

module.exports = { transferMethods };
