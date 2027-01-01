// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
let electronApp = null;
try {
    const electron = require('electron');
    if (electron && typeof electron === 'object') {
        electronApp = electron.app || null;
    }
} catch (_) {
    // Exécution CLI / tests unitaires hors Electron
}
const i18n = require('../i18n');

function formatSize(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

async function hashFileMd5(filePath) {
    const stat = fs.statSync(filePath);
    const hash = crypto.createHash('md5');
    await new Promise((resolve, reject) => {
        const stream = fs.createReadStream(filePath);
        stream.on('data', (d) => hash.update(d));
        stream.on('end', resolve);
        stream.on('error', reject);
    });
    return { hash: hash.digest('hex'), size: stat.size };
}

async function hashFileWithRetry(fullPath, maxRetries = 3) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            const stat = fs.statSync(fullPath);
            const hash = crypto.createHash('md5');
            await new Promise((resolve, reject) => {
                const stream = fs.createReadStream(fullPath);
                stream.on('data', (data) => hash.update(data));
                stream.on('end', resolve);
                stream.on('error', reject);
            });
            return { hash: hash.digest('hex'), size: stat.size, mtimeMs: stat.mtimeMs };
        } catch (err) {
            const retryable = err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES');
            if (retryable && attempt < maxRetries) {
                await new Promise((r) => setTimeout(r, 500 * attempt));
                continue;
            }
            throw err;
        }
    }
}

function loadChecksumCacheFile(cachePath) {
    if (!cachePath) return {};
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

function saveChecksumCacheFile(cachePath, entries) {
    if (!cachePath) return;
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

function defaultShouldIgnore(relPath, fileName) {
    const lowerName = fileName.toLowerCase();
    return (
        relPath === 'checksums.json' ||
        relPath === 'version_manifest.json' ||
        lowerName === 'session.lock' ||
        lowerName.endsWith('.lck')
    );
}

/**
 * Calcule les empreintes MD5 d'un dossier avec cache optionnel (taille + mtimeMs)
 * et hachage parallèle. Module pur utilisable hors contexte Electron pour les tests.
 */
async function computeDirectoryChecksums(dirPath, options = {}) {
    const {
        cachePath = null,
        onProgress = null,
        concurrency = 8,
        shouldIgnore = defaultShouldIgnore
    } = options;

    const startedAt = Date.now();
    const checksums = {};
    const nextCacheEntries = {};
    let totalSize = 0;

    const cachedEntries = cachePath ? loadChecksumCacheFile(cachePath) : {};

    const allFiles = [];
    const collectFiles = (currentDir, relativePath = '') => {
        if (!fs.existsSync(currentDir)) return;
        const files = fs.readdirSync(currentDir);
        for (const file of files) {
            const fullPath = path.join(currentDir, file);
            const relPath = path.join(relativePath, file).replace(/\\/g, '/');

            if (shouldIgnore(relPath, file)) {
                continue;
            }

            let stat;
            try {
                stat = fs.statSync(fullPath);
            } catch (err) {
                if (err && err.code === 'ENOENT') continue;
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
        const workerCount = Math.min(Math.max(1, concurrency), filesToHash.length);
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
        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    }

    emitProgress(i18n.t('progress.done'), true);
    if (cachePath) {
        saveChecksumCacheFile(cachePath, nextCacheEntries);
    }
    const elapsedMs = Date.now() - startedAt;
    return { checksums, totalSize, cacheHits, hashedCount, totalFiles: allFiles.length, elapsedMs };
}

/**
 * Compare une carte d'empreintes locale et une carte distante.
 * Retourne { toAdd, toUpdate, unchanged, toDelete }.
 */
function diffChecksums(localMap = {}, remoteMap = {}) {
    const toAdd = [];
    const toUpdate = [];
    const unchanged = [];
    const toDelete = [];

    const readEntry = (entry) => {
        if (!entry) return { hash: null, size: null };
        if (typeof entry === 'string') return { hash: entry, size: null };
        return {
            hash: entry.hash || null,
            size: entry.size !== undefined ? Number(entry.size) : null
        };
    };

    for (const relPath of Object.keys(remoteMap)) {
        if (!Object.prototype.hasOwnProperty.call(localMap, relPath)) {
            toDelete.push(relPath);
        }
    }

    for (const [relPath, localRaw] of Object.entries(localMap)) {
        const local = readEntry(localRaw);
        const remote = readEntry(remoteMap[relPath]);

        if (!remote.hash) {
            toAdd.push({ relPath, hash: local.hash, size: local.size ?? 0 });
        } else if (local.hash === remote.hash && (remote.size === null || local.size === null || local.size === remote.size)) {
            unchanged.push({ relPath, hash: local.hash, size: local.size ?? 0 });
        } else {
            toUpdate.push({ relPath, hash: local.hash, size: local.size ?? 0 });
        }
    }

    return { toAdd, toUpdate, unchanged, toDelete };
}

const checksumMethods = {
    _getChecksumCachePath(dirPath) {
        const key = crypto.createHash('md5').update(path.resolve(dirPath).toLowerCase()).digest('hex');
        return path.join(electronApp.getPath('userData'), 'checksum_cache', `${key}.json`);
    },

    _loadChecksumCache(cachePath) {
        return loadChecksumCacheFile(cachePath);
    },

    _saveChecksumCache(cachePath, entries) {
        return saveChecksumCacheFile(cachePath, entries);
    },

    async generateLocalChecksums(dirPath, onProgress = null) {
        const cachePath = this._getChecksumCachePath(dirPath);
        const result = await computeDirectoryChecksums(dirPath, { cachePath, onProgress });
        console.log(
            `[Checksums] ${result.totalFiles} fichier(s) analysé(s) en ${result.elapsedMs}ms (${result.cacheHits} en cache, ${result.hashedCount} calculé(s)).`
        );
        return { checksums: result.checksums, totalSize: result.totalSize };
    },

    _formatSize(bytes) {
        return formatSize(bytes);
    },

    async _hashFileMd5(filePath) {
        return hashFileMd5(filePath);
    },

    async _updateRemoteSaveChecksums(remoteSaveDir, updaterFn) {
        await this.ensureMain();
        const remoteChecksumsPath = `${remoteSaveDir}/checksums.json`;
        if (!(await this.mainSftp.exists(remoteChecksumsPath))) return;
        const tempPath = path.join(electronApp.getPath('userData'), `temp_srv_mods_chk_${Date.now()}.json`);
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
};

module.exports = {
    formatSize,
    hashFileMd5,
    computeDirectoryChecksums,
    diffChecksums,
    checksumMethods
};
