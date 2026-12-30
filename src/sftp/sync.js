// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const syncMethods = {
    // --- VERSIONS & MANIFEST ---

    async getRemoteVersion() {
        await this.ensureMain();
        const savesPath = this.savesRoot;
        try {
            if (!(await this.mainSftp.exists(savesPath))) return 0;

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

            const list = await this.mainSftp.list(savesPath);
            const saves = list
                .filter((item) => item.type === 'd' && item.name.startsWith('sauvegarde'))
                .map((item) => {
                    const num = parseInt(item.name.replace('sauvegarde', ''), 10);
                    return isNaN(num) ? -1 : num;
                });
            return saves.length > 0 ? Math.max(...saves) : 0;
        } catch (e) {
            console.error('Error scanning remote saves:', e);
            return 0;
        }
    },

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
    },

    // --- SERVER SYNC LOGIC ---

    async syncDownServer() {
        await this.ensureMain();

        const remoteVer = await this.getRemoteVersion();
        const localVer = this.getLocalServerVersion();
        const localServerDir = this.getLocalServerPath();
        const remoteDir = this.savesRoot + `/sauvegarde${remoteVer}`;

        console.log(`ServerSync: Remote=${remoteVer}, Local=${localVer}`);

        if (remoteVer === 0 && !(await this.mainSftp.exists(remoteDir))) {
            throw new Error("Aucune sauvegarde distante trouvée. Le serveur n'a pas encore été initialisé.");
        }

        if (!fs.existsSync(localServerDir)) fs.mkdirSync(localServerDir, { recursive: true });

        const remoteChecksumsPath = remoteDir + '/checksums.json';
        let remoteChecksums = null;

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

            const remoteFiles = new Set(Object.keys(remoteChecksums));
            const filesToDelete = [];

            for (const localFile of Object.keys(localChecksums)) {
                if (!remoteFiles.has(localFile)) {
                    filesToDelete.push(localFile);
                    changesDetected = true;
                }
            }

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

            for (const fileToDelete of filesToDelete) {
                const localFilePath = path.join(localServerDir, fileToDelete);
                if (fs.existsSync(localFilePath)) {
                    try {
                        if (fs.statSync(localFilePath).isDirectory()) {
                            fs.rmSync(localFilePath, { recursive: true, force: true });
                        } else {
                            fs.unlinkSync(localFilePath);
                        }
                    } catch (e) {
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

        fs.writeFileSync(
            path.join(localServerDir, 'version_manifest.json'),
            JSON.stringify({ version: remoteVer })
        );

        return remoteVer;
    },

    async syncUp(lastID, modpackName) {
        const remoteRoot = this.getModpackRoot(modpackName);
        const savesRoot = this.getSavesRoot(modpackName);
        const localServerDir = this.getLocalServerPath(modpackName);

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

        if (!fs.existsSync(localServerDir)) {
            throw new Error("Dossier serveur local introuvable. Impossible d'uploader.");
        }

        const localFiles = fs.readdirSync(localServerDir);
        if (localFiles.length === 0) {
            console.log("Local Server Directory is empty. Skipping upload to prevent data loss.");
            throw new Error("Aucune donnée serveur locale à sauvegarder (Dossier vide).");
        }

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
                } catch (e) {}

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
            try {
                if (fs.existsSync(checksumsPath)) {
                    fs.unlinkSync(checksumsPath);
                }
            } catch (e) {}
        }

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

        fs.writeFileSync(
            path.join(localServerDir, 'version_manifest.json'),
            JSON.stringify({ version: newID })
        );

        console.log('Upload complete.');
    },

    // --- CLIENT LOGIC ---

    async syncMods() {
        console.log('--- START CLIENT MOD SYNC (SFTP Natif) ---');
        const remoteModsPath = this.modpackRoot + '/mods';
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
    },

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
    },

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
    },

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
    },

    async downloadForgeInstaller(filename, destPath) {
        await this.ensureMain();
        const remotePath = this.modpackRoot + '/' + filename;
        await this.mainSftp.get(remotePath, destPath);
        if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
            throw new Error("Forge Installer download failed.");
        }
    }
};

module.exports = { syncMethods };
