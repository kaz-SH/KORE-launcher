// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');

// Isoler les données en mode développement (`npm start`) pour ne jamais écraser le launcher installé
const hasCustomUserDataArg = process.argv.some((arg) => arg.startsWith('--user-data-dir'));
if (!app.isPackaged && !hasCustomUserDataArg) {
    app.setPath('userData', path.join(app.getPath('appData'), 'kore-launcher-dev'));
}
const fs = require('fs');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const { Client, Authenticator } = require('minecraft-launcher-core');
const { Auth } = require('msmc');
const shsp = require('./shsp');
const { shell } = require('electron');
const treeKill = require('tree-kill');
const { exec } = require('child_process'); // Import exec for taskkill
const {
    loadConfig,
    saveConfig,
    getPublicConfig,
    parseImportedConfig,
    sealConfigBundle,
    validateConfig,
    purgeLegacyPasswordConfig,
    shredAndDeleteFile
} = require('./security');
const crypto = require('crypto');
const nbt = require('prismarine-nbt');
const NetworkClient = require('./NetworkClient');

// Instanciation des clients réseau (P2P + Relais Reverse SSH) séparés pour Hôte et Client
let hostNetworkClient = null;
let clientNetworkClient = null;
let currentJoinedAddress = null;

// Listen for KORE progress events
shsp.on('progress', (data) => {
    safeSend('upload-progress', data);
});

let mainWindow;
let isClientProcessing = false;
let isServerProcessing = false;
let isStoppingServer = false;
let isFinalizingServer = false;
let isProcessing = false; // Fixed: Added global processing flag

// Empêche les popups Electron "A JavaScript error occurred in the main process" sur des erreurs réseau/pipe transitoires
process.on('unhandledRejection', (reason) => {
    console.error('[Main] Unhandled Rejection:', reason);
    const msg = reason && reason.message ? reason.message : String(reason);
    safeSend('log', `[Avertissement système] ${msg}`);
});

process.on('uncaughtException', (err) => {
    console.error('[Main] Uncaught Exception:', err);
    safeSend('log', `[Erreur interne capturée] ${err && err.message ? err.message : String(err)}`);
});
let isAdminUnlocked = false;
let wasLegacyPasswordConfigPurged = false;
let authManager = new Auth("select_account");
let userProfile = null;
let serverProcess = null;
let clientProcess = null;
let currentSaveID = 0;
let activeServerModpack = null; // Track which modpack is running the server
let localServerLogLines = [];
let localServerLogDirty = false;
let isPublishingLiveLog = false;
let liveLogTimer = null;
const MAX_LIVE_LOG_LINES = 300;

// Use 'minecraft' directory as per spec
// Use UserData to allow write permissions in production
// const MINECRAFT_DIR = path.join(app.getPath('userData'), 'minecraft'); // Deprecated for Multi-Modpack
// const SERVER_DIR = path.join(app.getPath('userData'), 'server'); // Deprecated for Multi-Modpack

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 900,
        height: 600,
        frame: false,
        transparent: true,
        titleBarStyle: 'hidden',
        useContentSize: true, // Fix potential size mismatch
        resizable: false, // Prevent resizing during splash
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            devTools: !app.isPackaged
        }
    });

    if (app.isPackaged) {
        mainWindow.webContents.on('before-input-event', (event, input) => {
            const key = (input.key || '').toLowerCase();
            if (key === 'f12' || ((input.control || input.meta) && input.shift && (key === 'i' || key === 'j' || key === 'c'))) {
                event.preventDefault();
            }
        });
    }

    mainWindow.webContents.on('did-start-navigation', () => {
        isAdminUnlocked = false;
    });

    mainWindow.loadFile('index.html');

    mainWindow.on('closed', () => mainWindow = null);
}

/**
 * Demande un code d'activation dans une fenêtre modale isolée lorsqu'un fichier .kore est protégé par code.
 */
function promptActivationCode(parentWindow = null, errorMessage = '') {
    return new Promise((resolve) => {
        let settled = false;
        const promptWin = new BrowserWindow({
            width: 420,
            height: 255,
            parent: parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
            modal: Boolean(parentWindow && !parentWindow.isDestroyed()),
            frame: false,
            transparent: true,
            resizable: false,
            minimizable: false,
            maximizable: false,
            alwaysOnTop: !parentWindow,
            webPreferences: {
                preload: path.join(__dirname, 'preload-prompt.js'),
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
                devTools: false
            }
        });

        const finish = (result) => {
            if (settled) return;
            settled = true;
            ipcMain.removeListener('kore-activation-code-response', onResponse);
            if (!promptWin.isDestroyed()) promptWin.close();
            resolve(result);
        };

        const onResponse = (event, payload) => {
            if (event.sender !== promptWin.webContents) return;
            finish(payload || { cancelled: true, code: '' });
        };

        ipcMain.on('kore-activation-code-response', onResponse);
        promptWin.on('closed', () => finish({ cancelled: true, code: '' }));

        promptWin.webContents.once('did-finish-load', () => {
            if (errorMessage && !promptWin.isDestroyed()) {
                promptWin.webContents.send('kore-activation-code-error', errorMessage);
            }
        });

        promptWin.loadFile('prompt-code.html');
    });
}

/**
 * Importe un fichier de configuration (.kore scellé ou config.json brut),
 * valide la clé SSH / connexion SFTP en mémoire, chiffre localement via DPAPI,
 * puis détruit de manière sécurisée le fichier source.
 */
async function importConfigFromFile(selectedPath, parentWindow = null) {
    const raw = fs.readFileSync(selectedPath, 'utf8');
    let parsedResult = null;
    let activationCode = '';
    let lastCodeError = '';

    while (!parsedResult) {
        try {
            parsedResult = parseImportedConfig(raw, activationCode);
        } catch (err) {
            if (err.code === 'ACTIVATION_CODE_REQUIRED' || err.code === 'INVALID_ACTIVATION_CODE') {
                const promptRes = await promptActivationCode(
                    parentWindow,
                    err.code === 'INVALID_ACTIVATION_CODE' ? 'Code d\'activation incorrect. Réessayez.' : lastCodeError
                );
                if (!promptRes || promptRes.cancelled) {
                    return { success: false, cancelled: true };
                }
                activationCode = promptRes.code;
                lastCodeError = '';
                continue;
            }
            throw err;
        }
    }

    const importedConfig = parsedResult.config;

    // Tester la connexion SSH/SFTP réelle (en mémoire, zéro clé sur disque)
    await shsp.testConnection(importedConfig);

    // Sauvegarder dans le coffre local chiffré DPAPI + AES-256-GCM
    const saved = saveConfig(importedConfig);
    if (!saved) {
        throw new Error('Impossible d\'enregistrer la configuration chiffrée localement.');
    }
    wasLegacyPasswordConfigPurged = false;
    shsp.reloadConfig();

    // Écrasement sécurisé puis suppression du fichier source importé
    const deleted = shredAndDeleteFile(selectedPath);

    return {
        success: true,
        config: importedConfig,
        deletedSource: deleted,
        wasSealed: parsedResult.wasSealed,
        authMethod: importedConfig.privateKey ? 'ssh-key' : 'password'
    };
}

/**
 * Nettoie les anciens fichiers temporaires WinSCP / scripts en clair éventuellement hérités.
 */
function cleanupLegacyArtifacts() {
    try {
        const userData = app.getPath('userData');
        const entries = fs.readdirSync(userData);
        for (const name of entries) {
            if (
                name === 'winscp.log' ||
                /^script_.*\.txt$/i.test(name) ||
                /^winscp_progress_.*\.xml$/i.test(name)
            ) {
                shredAndDeleteFile(path.join(userData, name));
            }
        }
        const winscpDir = path.join(userData, 'winscp');
        if (fs.existsSync(winscpDir)) {
            fs.rmSync(winscpDir, { recursive: true, force: true });
        }
    } catch (_) {}
}

app.disableHardwareAcceleration();

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
    if (clientNetworkClient) {
        clientNetworkClient.stop().catch(() => {});
        clientNetworkClient = null;
    }
    if (hostNetworkClient) {
        hostNetworkClient.stop().catch(() => {});
        hostNetworkClient = null;
    }
});

app.on('activate', () => {
    if (mainWindow === null) createWindow();
});

// Démarrage de l'application (après whenReady pour disponibilité DPAPI safeStorage)
app.whenReady().then(async () => {
    cleanupLegacyArtifacts();

    // Purger automatiquement toute ancienne configuration par mot de passe au démarrage
    const purgeRes = purgeLegacyPasswordConfig();
    wasLegacyPasswordConfigPurged = Boolean(purgeRes && purgeRes.purged);
    if (wasLegacyPasswordConfigPurged) {
        console.log('[Sécurité] Anciens identifiants par mot de passe supprimés automatiquement.');
    }

    // Charger la config existante en arrière-plan sans bloquer l'ouverture de la fenêtre principale
    const config = loadConfig();
    if (config) {
        shsp.reloadConfig();
    }

    // Toujours ouvrir la fenêtre principale directement (l'écran bloquant SSH s'affiche dans l'UI si besoin)
    createWindow();

    // Ensure Modpacks Root Directory
    const modpacksRoot = path.join(app.getPath('userData'), 'modpacks');
    if (!fs.existsSync(modpacksRoot)) {
        fs.mkdirSync(modpacksRoot, { recursive: true });
    }

    // Auto-detect and inject Java into process.env.PATH at startup
    resolveJavaPath();

    // Migration Check (Background, uniquement si une config existe)
    setTimeout(async () => {
        if (!loadConfig()) return;
        try {
            await shsp.checkMigrationNeeded();
        } catch(e) { console.error('Migration Failed:', e); }
    }, 5000);
});

function safeSend(channel, ...args) {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
        try {
            mainWindow.webContents.send(channel, ...args);
        } catch (e) {
            console.error(`safeSend(${channel}) failed:`, e.message);
        }
    }
}

function writeServerCommand(cmd) {
    if (!serverProcess || serverProcess.killed || !serverProcess.stdin || serverProcess.stdin.destroyed || !serverProcess.stdin.writable) {
        return false;
    }
    try {
        serverProcess.stdin.write(cmd + "\n");
        return true;
    } catch (e) {
        console.error('writeServerCommand failed:', e.message);
        return false;
    }
}

function log(message) {
    safeSend('log', message);
    console.log(message);
}

function appendLocalServerLog(rawChunk) {
    if (rawChunk === undefined || rawChunk === null) return;
    const parts = String(rawChunk).split(/\r?\n/);
    let added = false;
    for (const part of parts) {
        if (!part) continue;
        localServerLogLines.push(part);
        added = true;
    }
    if (localServerLogLines.length > MAX_LIVE_LOG_LINES) {
        localServerLogLines = localServerLogLines.slice(localServerLogLines.length - MAX_LIVE_LOG_LINES);
    }
    if (added) localServerLogDirty = true;
}

function stopLiveLogPublisher() {
    if (liveLogTimer) {
        clearInterval(liveLogTimer);
        liveLogTimer = null;
    }
    isPublishingLiveLog = false;
}

function startLiveLogPublisher(modpackName) {
    stopLiveLogPublisher();
    if (!modpackName) return;
    liveLogTimer = setInterval(async () => {
        if (!serverProcess || activeServerModpack !== modpackName) {
            stopLiveLogPublisher();
            return;
        }
        if (!localServerLogDirty || isPublishingLiveLog) return;
        localServerLogDirty = false;
        isPublishingLiveLog = true;
        try {
            await shsp.ensureConnection();
            await shsp.publishLiveServerLog(modpackName, localServerLogLines.join('\n'));
        } catch (_) {
            localServerLogDirty = true;
        } finally {
            isPublishingLiveLog = false;
        }
    }, 3000);
}

function serverLog(message) {
    appendLocalServerLog(message);
    safeSend('server-log', message);
}

// --- AUTO SETUP FUNCTIONS ---

function ensureEula() {
    const localMinecraftDir = shsp.getLocalMinecraftPath();
    if (!fs.existsSync(localMinecraftDir)) fs.mkdirSync(localMinecraftDir, { recursive: true });
    const eulaPath = path.join(localMinecraftDir, 'eula.txt');
    if (!fs.existsSync(eulaPath)) {
        fs.writeFileSync(eulaPath, 'eula=true\n');
        log('eula.txt généré.');
    }
}

function updateUserJvmArgs(ramVal) {
    const localMinecraftDir = shsp.getLocalMinecraftPath();
    const argsPath = path.join(localMinecraftDir, 'user_jvm_args.txt');
    const ram = ramVal.toUpperCase(); // e.g. "4G"
    
    let content = "";
    if (fs.existsSync(argsPath)) {
        content = fs.readFileSync(argsPath, 'utf-8');
    } else {
        // If it doesn't exist, we might be in a weird state, but let's create it
        // OR better, we assume syncDown brought it. If missing, we create minimal.
        content = "# Auto-generated by KORE Launcher\n";
    }

    // Remove existing Xms/Xmx to avoid duplicates
    // We use a regex that matches -Xms... or -Xmx... until whitespace or end of line
    content = content.replace(/-Xms\S+/g, '').replace(/-Xmx\S+/g, '');
    
    // Clean up empty lines created by replace if any
    content = content.replace(/^\s*[\r\n]/gm, '');

    // Append new RAM settings
    // We ensure they are on their own lines
    const newSettings = `\n-Xms${ram}\n-Xmx${ram}\n`;
    
    fs.writeFileSync(argsPath, content.trim() + newSettings);
    log(`user_jvm_args.txt mis à jour (RAM: ${ram}).`);
}

// Helper: Auto-resolve Java executable and inject into process.env.PATH
function resolveJavaPath() {
    let resolvedExe = null;

    // 1. Check encrypted user config via security.js (AGENTS.md compliant)
    try {
        const conf = loadConfig();
        if (conf && conf.javaPath && conf.javaPath.trim() !== '') {
            const candidate = conf.javaPath.trim();
            if (fs.existsSync(candidate)) {
                resolvedExe = candidate;
            }
        }
    } catch (e) {}

    // 2. Check JAVA_HOME environment variable
    if (!resolvedExe && process.env.JAVA_HOME) {
        const candidate = path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
        if (fs.existsSync(candidate)) {
            resolvedExe = candidate;
        }
    }

    // 3. Scan standard Windows installation directories (preferring newest JDK/JRE)
    if (!resolvedExe && process.platform === 'win32') {
        const searchRoots = [
            'C:\\Program Files\\Java',
            'C:\\Program Files\\Eclipse Adoptium',
            'C:\\Program Files\\Microsoft',
            'C:\\Program Files\\BellSoft',
            'C:\\Program Files\\Common Files\\Oracle\\Java'
        ];

        for (const root of searchRoots) {
            if (!fs.existsSync(root)) continue;
            try {
                const subdirs = fs.readdirSync(root)
                    .map(name => path.join(root, name))
                    .filter(full => {
                        try { return fs.statSync(full).isDirectory(); } catch (e) { return false; }
                    })
                    .sort()
                    .reverse(); // Newest versions first (e.g. jdk-21 before jdk-17)

                for (const dir of subdirs) {
                    const binJava = path.join(dir, 'bin', 'java.exe');
                    const directJava = path.join(dir, 'java.exe');
                    if (fs.existsSync(binJava)) {
                        resolvedExe = binJava;
                        break;
                    }
                    if (fs.existsSync(directJava)) {
                        resolvedExe = directJava;
                        break;
                    }
                }
            } catch (e) {}
            if (resolvedExe) break;
        }
    }

    // Inject into process.env.PATH and JAVA_HOME so MCLC, Forge/NeoForge installer, and run.bat all find "java"
    if (resolvedExe) {
        const binDir = path.dirname(resolvedExe);
        const currentPath = process.env.PATH || process.env.Path || '';
        if (!currentPath.toLowerCase().includes(binDir.toLowerCase())) {
            process.env.PATH = `${binDir}${path.delimiter}${currentPath}`;
            process.env.Path = process.env.PATH;
        }
        if (path.basename(binDir).toLowerCase() === 'bin') {
            process.env.JAVA_HOME = path.dirname(binDir);
        }
    }

    return resolvedExe;
}

// Helper: Download File (supports both HTTP and HTTPS redirects)
function downloadFile(url, dest, redirectCount = 0) {
    return new Promise((resolve, reject) => {
        if (redirectCount > 10) {
            reject(new Error('Too many redirects while downloading file.'));
            return;
        }

        const client = url.startsWith('https:') ? https : http;
        const req = client.get(url, {
            headers: { 'User-Agent': 'KORE-Launcher/1.0 (Windows NT 10.0; Win64; x64)' }
        }, (response) => {
            if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
                // Consume response data to free up memory/sockets
                response.resume();
                const redirectUrl = new URL(response.headers.location, url).toString();
                downloadFile(redirectUrl, dest, redirectCount + 1).then(resolve).catch(reject);
                return;
            }
            if (response.statusCode !== 200) {
                response.resume();
                reject(new Error(`Failed to download: HTTP ${response.statusCode}`));
                return;
            }

            const file = fs.createWriteStream(dest);
            response.pipe(file);
            file.on('finish', () => file.close(() => resolve(dest)));
            file.on('error', (err) => {
                fs.unlink(dest, () => {});
                reject(err);
            });
        });

        req.on('error', (err) => {
            if (fs.existsSync(dest)) fs.unlink(dest, () => {});
            reject(err);
        });
    });
}

// Helper to manage dynamic forge installation from SFTP
async function ensureForgeInstaller() {
    let forgeFilename = null;
    let loaderType = 'forge';
    
    // Ensure connection first
    try { await shsp.ensureConnection(); } catch(e) { console.error(e); }

    try {
        loaderType = await shsp.getRemoteLoaderType();
    } catch(e) { console.error("Erreur récupération type loader:", e); }

    // 1. Get Filename from remote 'f_ver'
    try {
        forgeFilename = await shsp.getRemoteForgeFilename();
    } catch(e) {
        console.error("Erreur récupération f_ver:", e);
    }
    
    if (!forgeFilename) {
        if (loaderType === 'neoforge') {
            log("Impossible de déterminer la version de NeoForge (f_ver). Utilisation par défaut.");
            forgeFilename = "neoforge-20.4.236-installer.jar"; // Hard fallback for neoforge
        } else {
            log("Impossible de déterminer la version de Forge (f_ver). Utilisation par défaut (1.20.1).");
            forgeFilename = "forge-1.20.1-installer.jar"; // Hard fallback
        }
    }

    // Logic to handle Version Number (e.g. 47.1.0) vs Filename (e.g. forge-1.20.1-47.1.0-installer.jar)
    let isVersionNumber = !forgeFilename.endsWith('.jar');
    let finalFilename = forgeFilename;
    
    if (isVersionNumber) {
        let mcVer = "1.20.1"; 
        if (loaderType === 'neoforge') { mcVer = "1.20.4"; }
        try { 
            const remote = await shsp.getRemoteMcVersion();
            if(remote) mcVer = remote;
        } catch(e){}
        
        let forgeVer = forgeFilename;
        if (loaderType === 'neoforge') {
            // Strip any neoforge- prefix if user mistakenly added it in the version field
            forgeVer = forgeVer.replace(/^neoforge-/, '');
            finalFilename = `neoforge-${forgeVer}-installer.jar`;
        } else {
            finalFilename = `forge-${mcVer}-${forgeVer}-installer.jar`;
        }

        log(`Détection version ${loaderType}: ${forgeFilename} -> Cible: ${finalFilename}`);
    }

    // Use UserData to ensure write permissions and clean uninstall
    const forgeInstallerPath = path.join(app.getPath('userData'), finalFilename);
    
    if (!fs.existsSync(forgeInstallerPath)) {
        if (isVersionNumber) {
            // Download from Maven
            log(`Téléchargement ${loaderType} (Maven) : ${finalFilename}...`);
            let mcVer = "1.20.1";
            if (loaderType === 'neoforge') { mcVer = "1.20.4"; }
            try { 
                const remote = await shsp.getRemoteMcVersion();
                if(remote) mcVer = remote;
            } catch(e){}
            
            let forgeVer = forgeFilename;
            let url = '';

            if (loaderType === 'neoforge') {
                forgeVer = forgeVer.replace(/^neoforge-/, '');
                url = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${forgeVer}/neoforge-${forgeVer}-installer.jar`;
            } else {
                url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${mcVer}-${forgeVer}/forge-${mcVer}-${forgeVer}-installer.jar`;
            }
            
            try {
                await downloadFile(url, forgeInstallerPath);
                log(`Téléchargement ${loaderType} terminé.`);
            } catch(e) {
                log('Erreur téléchargement Maven: ' + e.message);
                throw e;
            }
        } else {
            // Download from SFTP (Legacy/Custom)
            log(`Installeur ${loaderType} (${forgeFilename}) manquant. Téléchargement depuis SFTP...`);
            try {
                await shsp.ensureConnection();
                await shsp.downloadForgeInstaller(forgeFilename, forgeInstallerPath);
                log(`Téléchargement ${loaderType} terminé.`);
            } catch (e) {
                log(`Erreur téléchargement ${loaderType} SFTP: ` + e.message);
                throw e;
            }
        }
    }
    
    return forgeInstallerPath;
}

// --- IPC HANDLERS ---

ipcMain.on('window-min', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});
ipcMain.on('window-max', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
});

ipcMain.on('window-close', () => {
    if (isServerProcessing && serverProcess) { // Only force stop sync if server is running
        if (!isStoppingServer) {
            isStoppingServer = true;
            safeSend('server-syncing', { phase: 'stopping' });
            log("Fermeture demandée. Arrêt du serveur et synchronisation en cours...");
            writeServerCommand("stop");
        } else {
            log("Arrêt du serveur et synchronisation déjà en cours, veuillez patienter...");
        }
    } else if (isFinalizingServer) {
        log("Synchronisation de la sauvegarde en cours, veuillez patienter avant de fermer...");
    } else if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.close();
    }
});

// Cache for lock status
let lastLockState = false;

ipcMain.handle('check-maintenance-status', async () => {
    try {
        return await shsp.checkMaintenanceMode();
    } catch (e) {
        return { active: false };
    }
});

ipcMain.handle('toggle-maintenance', async (event, { active, time }) => {
    try {
        await shsp.setMaintenanceMode(active, time);
        return { success: true };
    } catch (e) {
        return { success: false, message: e.message };
    }
});

ipcMain.handle('check-force-ssh-relay', async () => {
    try {
        const active = await shsp.checkForceSshRelay();
        return { active };
    } catch (e) {
        return { active: false };
    }
});

ipcMain.handle('toggle-force-ssh-relay', async (event, { active }) => {
    try {
        await shsp.setForceSshRelay(Boolean(active));
        log(`ADMIN: Forçage du relais Reverse SSH ${active ? 'activé' : 'désactivé'}.`);
        return { success: true };
    } catch (e) {
        return { success: false, message: e.message };
    }
});

function classifySshError(err) {
    const raw = (err && err.message) ? err.message : String(err || '');
    const code = (err && err.code) ? String(err.code) : '';
    const level = (err && err.level) ? String(err.level) : '';

    if (
        level === 'client-authentication' ||
        /All configured authentication methods failed|authentication|permission denied|parse private key|passphrase|bad decrypt/i.test(raw)
    ) {
        return {
            reason: 'auth-failed',
            badge: 'Identifiants / Clé SSH refusés',
            message: 'Le serveur répond bien, mais votre clé SSH ou mot de passe a été refusé (clé révoquée ou modifiée par l\'administrateur).',
            detail: raw
        };
    }

    if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || /Timed out|timeout/i.test(raw)) {
        return {
            reason: 'timeout',
            badge: 'Délai dépassé (Timeout)',
            message: 'Le serveur ne répond pas dans les temps : il est peut-être éteint (down), en cours de redémarrage ou bloqué par un pare-feu.',
            detail: code || raw
        };
    }

    if (['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET'].includes(code) || /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET/i.test(raw)) {
        return {
            reason: 'connection-refused',
            badge: 'Serveur hors-ligne / Port fermé',
            message: 'Connexion refusée : le serveur SSH est probablement éteint (down) ou le port configuré est fermé.',
            detail: code || raw
        };
    }

    if (['ENOTFOUND', 'EAI_AGAIN'].includes(code) || /ENOTFOUND|EAI_AGAIN/i.test(raw)) {
        return {
            reason: 'dns-failed',
            badge: 'Adresse introuvable / Réseau',
            message: 'Impossible de résoudre l\'adresse du serveur. Vérifiez votre connexion Internet ou l\'adresse configurée.',
            detail: code || raw
        };
    }

    if (/getSftpChannel|Packet length|Subsystem/i.test(raw)) {
        return {
            reason: 'sftp-failed',
            badge: 'Service SFTP en erreur',
            message: 'L\'authentification SSH a réussi, mais le service SFTP du serveur a renvoyé une erreur de configuration.',
            detail: raw
        };
    }

    return {
        reason: 'unknown',
        badge: 'Erreur de connexion SSH',
        message: raw || 'Impossible de joindre le serveur SSH.',
        detail: code
    };
}

ipcMain.handle('check-ssh-status', async () => {
    const cfg = loadConfig();
    if (!cfg) {
        if (wasLegacyPasswordConfigPurged) {
            return {
                connected: false,
                reason: 'legacy-purged',
                badge: 'Mise à jour de sécurité',
                message: 'Vos anciens identifiants par mot de passe ont été supprimés automatiquement. Chargez le nouveau fichier de configuration (.kore) avec clé SSH fourni par votre administrateur.',
                detail: ''
            };
        }
        return {
            connected: false,
            reason: 'no-config',
            badge: 'Aucune configuration',
            message: 'Aucun fichier de configuration SSH n\'est enregistré. Chargez votre fichier .kore ou config.json.',
            detail: ''
        };
    }

    try {
        await shsp.testConnection(cfg, 7000);
        return { connected: true };
    } catch (err) {
        const info = classifySshError(err);
        return {
            connected: false,
            ...info
        };
    }
});

ipcMain.handle('check-lock-status', async () => {
    if (!loadConfig()) {
        return { locked: true, isHost: false, sshError: true };
    }
    // If Server is processing, we know it's locked (by us).
    // Return a special object so UI knows WE are the host
    if (isServerProcessing) return { locked: true, isHost: true, isSyncing: isFinalizingServer || isStoppingServer };
    
    // If client is busy downloading mods, we might not want to spam SFTP checks.
    if (isClientProcessing) return { locked: lastLockState, isHost: false };
    
    try {
        const locked = await shsp.checkLock();
        lastLockState = locked;
        return { locked, isHost: false };
    } catch (e) {
        return { locked: true, isHost: false, sshError: true };
    }
});

// MODPACK HANDLING
ipcMain.handle('list-modpacks', async () => {
    try {
        await shsp.ensureConnection();
        return await shsp.listModpacks();
    } catch(e) {
        console.error(e);
        return [];
    }
});

// Check if a modpack is locally installed (by checking the marker file)
ipcMain.handle('check-modpack-installed', async (event, name) => {
    if (!name) return false;
    try {
        // Check if the modpack directory exists
        const packPath = shsp.getLocalModpackPath(name);
        const markerPath = path.join(packPath, 'installed_pack.txt');
        // Simple existence check of the folder or marker
        return fs.existsSync(packPath) && fs.existsSync(markerPath);
    } catch (e) {}
    return false;
});

ipcMain.handle('open-modpack-folder', async (event, name) => {
    if (!name) return { success: false, message: 'Aucun modpack sélectionné.' };
    try {
        const minecraftPath = shsp.getLocalMinecraftPath(name);
        if (!fs.existsSync(minecraftPath)) {
            // Create if it doesn't exist yet to avoid error
            fs.mkdirSync(minecraftPath, { recursive: true });
        }
        shell.openPath(minecraftPath);
        return { success: true };
    } catch(e) {
        log('Erreur ouverture dossier: ' + e.message);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('delete-local-modpack', async (event, name) => {
    if (!name) return { success: false, message: 'Aucun modpack sélectionné.' };
    log(`Tentative de suppression locale du modpack: ${name}`);

    const packPath = shsp.getLocalModpackPath(name);

    if (!fs.existsSync(packPath)) {
        log(`Modpack "${name}" introuvable localement. Rien à faire.`);
        return { success: true, message: 'Déjà désinstallé ou non présent.' };
    }

    // Installed -> Wipe content
    try {
        // Delete the entire modpack folder
        fs.rmSync(packPath, { recursive: true, force: true });

        log(`Modpack "${name}" supprimé localement.`);
        return { success: true };

    } catch (e) {
        log(`Erreur suppression modpack: ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('set-modpack', (event, name) => {
    shsp.setModpack(name);
    log(`Modpack actif: ${shsp.currentModpack || 'Aucun'}`);
    return { success: true };
});

ipcMain.handle('create-modpack', async (event, { name, loader }) => {
    try {
        await shsp.createModpack(name, loader);
        return { success: true };
    } catch(e) {
        return { success: false, message: e.message };
    }
});

ipcMain.handle('force-unlock-modpack', async (event, modpackName) => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    const target = (typeof modpackName === 'string' && modpackName.trim())
        ? modpackName.trim()
        : shsp.currentModpack;
    if (!target) {
        return { success: false, message: 'Aucun modpack sélectionné.' };
    }
    if (isServerProcessing && activeServerModpack === target) {
        return { success: false, message: 'Ce PC héberge actuellement ce modpack. Utilisez « Arrêter & sauvegarder ».' };
    }
    try {
        const res = await shsp.forceUnlockModpack(target);
        log(`ADMIN: Déblocage session "${target}" (${res.removedFiles.length > 0 ? res.removedFiles.join(', ') : 'aucun verrou trouvé'}).`);
        return { success: true, modpack: target, hadLock: res.hadLock, removedFiles: res.removedFiles };
    } catch (e) {
        log(`ADMIN: Erreur suppression verrou "${target}": ${e.message}`);
        return { success: false, message: e.message };
    }
});


ipcMain.handle('get-modpack-version', async () => {
    if (!shsp.currentModpack) return '—';
    try {
        await shsp.ensureConnection();
        const ver = await shsp.getModpackVersion();
        // Persistent connection: do not disconnect
        return ver;
    } catch (e) {
        console.error("Failed to get modpack version:", e);
        return "Inconnu";
    }
});

ipcMain.handle('get-all-versions', async () => {
    if (!shsp.currentModpack) return { mc: '', forge: '', modpack: '', loader: 'forge' };
    try {
        await shsp.ensureConnection();
        const mc = await shsp.getRemoteMcVersion();
        const forge = await shsp.getRemoteForgeFilename(); // This is the content of f_ver.txt
        const modpack = await shsp.getModpackVersion();
        const loader = await shsp.getRemoteLoaderType();
        return { mc, forge, modpack, loader };
    } catch(e) {
        return { mc: '', forge: '', modpack: '', loader: 'forge' };
    }
});

ipcMain.handle('kill-client', async () => {
    if (clientProcess) {
        log('Arrêt forcé du jeu demandé...');
        try {
            treeKill(clientProcess.pid, 'SIGKILL', (err) => {
                if (err) log('Erreur lors de l\'arrêt du processus: ' + err.message);
                else log('Processus de jeu terminé.');
            });
        } catch (e) {
            log('Erreur tree-kill: ' + e.message);
            // Fallback
            clientProcess.kill(); 
        }
        clientProcess = null;
        currentJoinedAddress = null; // Clear address on kill
        if (clientNetworkClient) {
            clientNetworkClient.stop().catch(e => log('Erreur arrêt tunnel client: ' + e.message));
            clientNetworkClient = null;
        }
        return { success: true };
    }
    return { success: false, message: 'Aucun processus client actif.' };
});

ipcMain.handle('login-ms', async () => {
    try {
        const xboxManager = await authManager.launch("electron");
        const token = await xboxManager.getMinecraft();
        userProfile = {
            name: token.mclc().name,
            uuid: token.mclc().uuid,
            access_token: token.mclc().access_token,
            user_properties: token.mclc().user_properties,
            meta: token.mclc().meta,
            raw: token
        };
        return { success: true, profile: userProfile };
    } catch (e) {
        console.error(e);
        return { success: false, error: e.message };
    }
});

ipcMain.handle('login-offline', async (event, pseudo) => {
    try {
        userProfile = {
            name: pseudo,
            uuid: Authenticator.getAuth(pseudo).uuid,
            access_token: "access_token",
            user_properties: {},
            meta: { type: 'offline', demo: false },
            isOffline: true 
        };
        return { success: true, profile: userProfile };
    } catch (e) {
        console.error(e);
        return { success: false, error: e.message };
    }
});

ipcMain.handle('logout', () => {
    userProfile = null;
    isAdminUnlocked = false;
    return { success: true };
});

// START LOCAL SERVER
ipcMain.handle('start-local-server', async (event, { serverRam }) => {
    if (!userProfile) {
        return { success: false, message: 'Veuillez vous connecter (en bas à gauche) avant d\'héberger une session.' };
    }
    if (isServerProcessing) return { success: false, message: 'Serveur déjà en cours.' };
    if (!shsp.currentModpack) {
        return { success: false, message: 'Aucun modpack encore créé. Créez-en un depuis le panneau d\'administration.' };
    }

    // Vérification SSH préalable avant de verrouiller ou démarrer quoi que ce soit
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

    isServerProcessing = true;

    // Lock context
    activeServerModpack = shsp.currentModpack;
    localServerLogLines = [];
    localServerLogDirty = false;
    log(`Server Context Locked: ${activeServerModpack}`);

    // Get Local Server Path dynamically using LOCKED context
    const localServerDir = shsp.getLocalServerPath(activeServerModpack);

    try {
        log('Initialisation du serveur local...');
        await shsp.ensureConnection();

        log('Verrouillage...');
        await shsp.createLock();

        log('Vérification & Téléchargement (SFTP sécurisé)...');
        currentSaveID = await shsp.syncDownServer();
        log(`Serveur prêt (v${currentSaveID}).`);
        
        // --- RÉSEAU HÔTE : P2P HYPERSWARM + RELAIS REVERSE SSH ---
        hostNetworkClient = new NetworkClient((msg) => serverLog(msg));
        let p2pStarted = false;
        let sshRelayStarted = false;

        // 1. Démarrage P2P direct (Hyperswarm)
        try {
            const randomSuffix = crypto.randomBytes(4).toString('hex');
            const topic = `kore-${activeServerModpack.substring(0,8)}-${randomSuffix}`;
            log(`Démarrage de l'hôte P2P avec le topic : ${topic}`);
            await hostNetworkClient.host(topic);

            // Publish the code to SFTP for clients
            await shsp.publishP2PCode(activeServerModpack, topic);
            p2pStarted = true;

            // Notify UI with the generated topic
            safeSend('p2p-host-ready', topic);
        } catch (p2pErr) {
            log(`Avertissement P2P Host : ${p2pErr.message}`);
        }

        // 2. Démarrage du relais de secours Reverse SSH sur le VPS SFTP existant
        try {
            const sshConfig = loadConfig();
            log('Ouverture du relais de secours Reverse SSH sur le serveur SFTP...');
            const sshTunnel = await hostNetworkClient.startSshReverseTunnel(sshConfig, {
                onPortChanged: (newPort) => {
                    shsp.publishSshTunnelPort(activeServerModpack, newPort)
                        .then(() => log(`Port relais SSH mis à jour sur le SFTP : ${newPort}`))
                        .catch(e => log(`Erreur mise à jour port relais SSH : ${e.message}`));
                }
            });

            await shsp.publishSshTunnelPort(activeServerModpack, sshTunnel.port);
            sshRelayStarted = true;
            log(`Relais Reverse SSH prêt (port loopback VPS : ${sshTunnel.port}).`);
        } catch (sshErr) {
            log(`Avertissement Relais Reverse SSH indisponible : ${sshErr.message}`);
            serverLog(`[SSH Relay] Indisponible (${sshErr.message}). Seul le P2P direct sera utilisé.`);
        }

        if (!p2pStarted && !sshRelayStarted) {
            throw new Error('Impossible d\'ouvrir le P2P direct ni le relais Reverse SSH.');
        }
        // ---------------------------------------------------------

        // Ensure Eula/Args in SERVER_DIR
        if (!fs.existsSync(localServerDir)) fs.mkdirSync(localServerDir, { recursive: true });
        const eulaPath = path.join(localServerDir, 'eula.txt');
        if (!fs.existsSync(eulaPath)) fs.writeFileSync(eulaPath, 'eula=true\n');
        
        const argsPath = path.join(localServerDir, 'user_jvm_args.txt');
        let content = fs.existsSync(argsPath) ? fs.readFileSync(argsPath, 'utf8') : "# Auto-gen\n";
        content = content.replace(/-Xms\S+/g, '').replace(/-Xmx\S+/g, '').replace(/^\s*[\r\n]/gm, '');
        const ram = serverRam ? serverRam.toUpperCase() : "4G";
        fs.writeFileSync(argsPath, content.trim() + `\n-Xms${ram}\n-Xmx${ram}\n`);

        log('Démarrage du processus serveur (run.bat)...');
        
        const detectedServerJava = resolveJavaPath();
        if (detectedServerJava) {
            log(`Java détecté pour le serveur: ${detectedServerJava}`);
        }

        serverProcess = spawn('cmd.exe', ['/c', 'run.bat', 'nogui'], {
            cwd: localServerDir,
            env: process.env,
            windowsHide: true
        });

        if (serverProcess.stdin) {
            serverProcess.stdin.on('error', (err) => {
                console.error('SRV STDIN ERR:', err.message);
            });
        }

        serverProcess.stdout.on('data', (data) => {
            const str = data.toString();
            console.log('SRV: ' + str);
            serverLog(str);
        });

        serverProcess.stderr.on('data', (data) => {
            const str = data.toString();
            console.error('SRV ERR: ' + str);
            serverLog(str);
        });

        serverProcess.on('error', (err) => {
            log(`ERREUR PROCESSUS SERVEUR: ${err.message}`);
        });

        serverProcess.on('close', (code) => {
            log(`Serveur local arrêté (Code ${code}).`);
            serverProcess = null;
            finalizeServerSession().catch((err) => {
                console.error('finalizeServerSession fatal error:', err);
                log('Erreur finalisation session : ' + err.message);
            });
        });

        // Start Remote Command Monitoring & Live Console Log Publisher (Background)
        startRemoteCommandLoop();
        startLiveLogPublisher(activeServerModpack);

        return { success: true, message: 'Serveur démarré.' };

    } catch (error) {
        console.error(error);
        log('ERREUR FATALE: ' + error.message);
        stopLiveLogPublisher();
        isServerProcessing = false;
        if (hostNetworkClient) {
            await hostNetworkClient.stop().catch(() => {});
            hostNetworkClient = null;
        }
        try {
            await shsp.ensureConnection();
            await shsp.deleteP2PCode(activeServerModpack);
            await shsp.deleteSshTunnelPort(activeServerModpack);
            await shsp.deleteLiveServerLog(activeServerModpack);
            await shsp.deleteLock(activeServerModpack);
            // Do not disconnect
        } catch(e) {}
        activeServerModpack = null;
        throw error;
    }
});

// LAUNCH CLIENT
// SERVER COMMAND INPUT
ipcMain.on('server-command', (event, command) => {
    if (command && writeServerCommand(command)) {
        log(`CMD > ${command}`);
    }
});

ipcMain.handle('launch-client', async (event, { clientRam }) => {
    if (!userProfile) {
        return { success: false, message: 'Veuillez vous connecter (en bas à gauche) avant de lancer le jeu.' };
    }
    if (isClientProcessing) return { success: false, message: 'Client déjà en cours de lancement.' };
    if (!shsp.currentModpack) {
        return { success: false, message: 'Aucun modpack encore créé. Créez-en un depuis le panneau d\'administration.' };
    }

    // Vérification SSH préalable avant toute synchro ou lancement du jeu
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

    isClientProcessing = true; 
    
    try {
        log('Préparation du Client Minecraft...');
        
        // Resolve Java path from encrypted config, JAVA_HOME, or standard Windows JDK directories
        const javaPath = resolveJavaPath();

        // Fetch dynamic version
        let remoteVersion = null;
        try {
            log('Vérification de la version...');
            await shsp.ensureConnection();
            remoteVersion = await shsp.getRemoteMcVersion();
            
            if (!remoteVersion) {
                throw new Error("Version distante non trouvée ou vide.");
            }
            log(`Version détectée : ${remoteVersion}`);

            log('Synchronisation des mods...');
            await shsp.syncMods();
            
            // Wait a bit to ensure file handles are closed (prevents first-run crash)
            // Increased to 5s for slower disks/antivirus scanning
            await new Promise(r => setTimeout(r, 5000));

        } catch (e) {
            console.error(e);
            // Only fallback if version check failed, NOT if sync failed
            if (!remoteVersion) {
                remoteVersion = "1.16.5"; 
                log(`Erreur/Absence version.txt. Fallback sur : ${remoteVersion}`);
            } else {
                log(`Erreur Sync Mods: ${e.message}. Le jeu continue avec la version ${remoteVersion}.`);
            }
        }

        const launcher = new Client();
        
        const forgePath = await ensureForgeInstaller();

        const localMinecraftDir = shsp.getLocalMinecraftPath();

        let opts = {
            clientPackage: null,
            authorization: userProfile && userProfile.isOffline 
                ? Authenticator.getAuth(userProfile.name) 
                : (userProfile ? userProfile.raw.mclc() : require('msmc').getMCLC().getAuth(userProfile)),
            root: localMinecraftDir, // Client runs in modpack specific minecraft folder
            version: {
                number: remoteVersion,
                type: "release"
            },
            forge: forgePath,
            memory: {
                max: clientRam || "4G",
                min: "2G"
            },
            server: {
                host: "localhost",
                port: 25565
            },
            overrides: {
                checkFiles: true // Force integrity check to fix "bad files" error
            }
        };

        if (javaPath) {
            log(`Utilisation Java personnalisé: ${javaPath}`);
            opts.javaPath = javaPath;
        }
        
        if (!opts.authorization) {
             opts.authorization = {
                 access_token: "cc", client_token: "cc", uuid: "user_uuid", name: "Player", user_properties: "{}"
             };
        }

        launcher.on('debug', e => console.log(e));
        launcher.on('data', e => console.log(e));
        
        // Detailed Progress Listener
        launcher.on('progress', (e) => {
            const percentage = (e.task / e.total) * 100;
            const stepName = e.type || "Chargement";
            
            safeSend('client-progress', {
                percentage: percentage,
                step: stepName,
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

        // Ensure servers.dat is clean or set to the currently joined address
        const currentModpack = shsp.currentModpack;
        // Either we joined someone else (or ourselves manually), or we haven't joined anyone (will clear)
        updateServersDat(currentModpack, currentJoinedAddress);

        log('Lancement du Client...');
        launcher.launch(opts).then(proc => {
            log('Client lancé.');
            isClientProcessing = false; // Unlock loop once game starts properly
            clientProcess = proc;
            safeSend('client-launched');
            if (clientProcess) {
                 clientProcess.on('close', (code) => {
                     log(`Client fermé (Code ${code})`);
                     safeSend('client-closed');
                     clientProcess = null;
                     currentJoinedAddress = null; // Clear address so next launch is clean if not joined
                     if (clientNetworkClient) {
                         clientNetworkClient.stop().catch(e => log('Erreur arrêt tunnel client: ' + e.message));
                         clientNetworkClient = null;
                     }
                 });
            }
        }).catch(err => {
            log('Erreur Processus Client: ' + err.message);
            isClientProcessing = false; // Unlock if launch fails
            safeSend('client-closed');
            currentJoinedAddress = null; // Clear on error
        });

        return { success: true };
    } catch (error) {
        log('Erreur Client: ' + error.message);
        isClientProcessing = false; // Unlock on sync/setup error
        currentJoinedAddress = null; // Clear on error
        throw error;
    }
});

// STOP AND SYNC
ipcMain.handle('stop-and-sync', async () => {
    try {
        log('Arrêt demandé...');
        if (serverProcess) {
            if (!isStoppingServer) {
                isStoppingServer = true;
                log('Envoi de la commande stop...');
                const sent = writeServerCommand("stop");
                if (!sent) {
                    log('Flux serveur déjà fermé, lancement de la finalisation...');
                    serverProcess = null;
                    await finalizeServerSession();
                }
            }
            // The 'close' listener on serverProcess will handle the sync via finalizeServerSession
        } else {
            // If no process, maybe we are stuck? Force cleanup
            await finalizeServerSession();
        }
        return { success: true };
    } catch (error) {
        log('Erreur lors de la fermeture: ' + error.message);
        throw error;
    }
});

// --- ADMIN HANDLERS ---

ipcMain.on('admin-session-lock', () => {
    isAdminUnlocked = false;
});

ipcMain.handle('import-new-config', async () => {
    try {
        const filePaths = dialog.showOpenDialogSync(mainWindow, {
            title: 'Sélectionner un fichier de configuration KORE (.kore ou config.json)',
            filters: [{ name: 'Configuration KORE', extensions: ['kore', 'json'] }],
            properties: ['openFile']
        });

        if (!filePaths || filePaths.length === 0) {
            return { success: false, cancelled: true };
        }

        const selectedPath = filePaths[0];
        const res = await importConfigFromFile(selectedPath, mainWindow);
        if (res.cancelled) return { success: false, cancelled: true };

        log(`Configuration SSH importée (${res.authMethod === 'ssh-key' ? 'Clé SSH' : 'Mot de passe'}, coffre DPAPI).`);
        return { success: true, authMethod: res.authMethod, wasSealed: res.wasSealed };

    } catch (e) {
        return { success: false, message: e.message };
    }
});

ipcMain.handle('get-config', () => {
    // Ne renvoie JAMAIS la clé privée, la passphrase ni le mot de passe SSH au processus de rendu
    return getPublicConfig(loadConfig());
});

ipcMain.handle('get-app-version', () => {
    return app.getVersion();
});

ipcMain.handle('verify-admin-pass', async (event, payload) => {
    const isObj = payload && typeof payload === 'object';
    const inputPass = isObj ? String(payload.pass || '') : String(payload || '');
    const localOnly = isObj ? Boolean(payload.localOnly) : false;

    // 1. Try remote password first (Centralized) unless localOnly bypass is requested
    let remotePass = null;
    if (!localOnly && loadConfig()) {
        try {
            await shsp.ensureConnection();
            remotePass = await shsp.getRemoteAdminPassword();
        } catch(e) {
            console.error("Failed to check remote admin password:", e);
        }
    }

    let isValid = false;
    if (remotePass) {
        isValid = inputPass === remotePass;
    } else {
        // 2. Fallback to local config
        const conf = loadConfig();
        let pass = "admin"; // Default
        if (conf && conf.adminPassword) pass = conf.adminPassword;
        isValid = inputPass === pass;
    }

    if (isValid) isAdminUnlocked = true;
    return isValid;
});

ipcMain.handle('save-config', async (event, partialConfig) => {
    if (!isAdminUnlocked) {
        throw new Error('Accès administrateur requis pour modifier la configuration.');
    }
    const existing = loadConfig();
    if (!existing) {
        throw new Error('Aucune configuration existante trouvée.');
    }

    // Fusionner uniquement les champs non sensibles autorisés depuis l'interface
    const updated = { ...existing };
    if (partialConfig && typeof partialConfig.adminPassword === 'string') {
        updated.adminPassword = partialConfig.adminPassword;
    }
    if (partialConfig && typeof partialConfig.javaPath === 'string') {
        updated.javaPath = partialConfig.javaPath;
    }

    saveConfig(updated);
    log('Configuration mise à jour via Admin Panel.');
    
    // Reload KORE config in memory
    shsp.reloadConfig();
    return { success: true };
});

ipcMain.handle('export-sealed-config', async (event, { activationCode = '' } = {}) => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    try {
        const current = loadConfig();
        if (!current) {
            return { success: false, message: 'Aucune configuration chargée.' };
        }
        if (!current.privateKey) {
            return {
                success: false,
                message: 'La configuration actuelle utilise encore un mot de passe. Utilisez le formulaire ci-dessous pour sceller une configuration avec une clé SSH.'
            };
        }

        const sealed = sealConfigBundle(current, activationCode, { requireKeyOnly: true });
        const saveRes = await dialog.showSaveDialog(mainWindow, {
            title: 'Enregistrer la configuration scellée KORE',
            defaultPath: 'kore-config.kore',
            filters: [
                { name: 'Configuration scellée KORE', extensions: ['kore'] },
                { name: 'JSON scellé', extensions: ['json'] }
            ]
        });

        if (saveRes.canceled || !saveRes.filePath) {
            return { success: false, cancelled: true };
        }

        fs.writeFileSync(saveRes.filePath, JSON.stringify(sealed, null, 2), 'utf8');
        log(`ADMIN: Configuration SSH scellée exportée (${path.basename(saveRes.filePath)}).`);
        return {
            success: true,
            filePath: saveRes.filePath,
            requiresCode: sealed.requiresCode
        };
    } catch (e) {
        return { success: false, message: e.message };
    }
});

ipcMain.handle('save-remote-admin-pass', async (event, newPass) => {
    try {
        log('Mise à jour du mot de passe admin distant...');
        await shsp.ensureConnection();
        await shsp.updateRemoteAdminPassword(newPass);
        return { success: true };
    } catch(e) {
        log('Erreur MAJ mot de passe distant: ' + e.message);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('upload-custom-save', async (event, sourcePath) => {
    if (!shsp.currentModpack) throw new Error('Aucun modpack sélectionné. Créez d\'abord un modpack.');
    if (isProcessing) return { success: false, message: 'Occupé.' };
    isProcessing = true;
    try {
        log(`ADMIN: Upload Sauvegarde Manuelle depuis ${sourcePath}...`);
        await shsp.ensureConnection();
        await shsp.uploadCustomSave(sourcePath);
        isProcessing = false;
        return { success: true };
    } catch (e) {
        isProcessing = false;
        throw e;
    }
});

// --- MINECRAFT SERVERS.DAT INJECTION ---
function updateServersDat(modpackName, address) {
    try {
        const localMinecraftDir = shsp.getLocalMinecraftPath(modpackName);
        if (!fs.existsSync(localMinecraftDir)) {
            fs.mkdirSync(localMinecraftDir, { recursive: true });
        }

        const serversDatPath = path.join(localMinecraftDir, 'servers.dat');

        // We recreate the file from scratch to prevent duplicates
        const data = {
            name: '',
            type: 'compound',
            value: {
                servers: {
                    type: 'list',
                    value: {
                        type: 'compound',
                        value: address ? [
                            {
                                name: { type: 'string', value: 'Serveur KORE' },
                                ip: { type: 'string', value: address }
                            }
                        ] : []
                    }
                }
            }
        };

        const buffer = nbt.writeUncompressed(data);
        fs.writeFileSync(serversDatPath, buffer);
        if (address) {
            log(`[Injection] L'adresse ${address} a été écrite dans servers.dat`);
        } else {
            log(`[Injection] servers.dat nettoyé (liste vide)`);
        }
    } catch (e) {
        console.error("Erreur écriture servers.dat:", e);
        log(`[Erreur] Impossible d'injecter l'adresse dans servers.dat: ${e.message}`);
    }
}

// --- P2P & Reverse SSH Network Handlers ---
ipcMain.handle('check-p2p-status', async (event, modpackName) => {
    if (!shsp || !modpackName) return null;
    try {
        // Si on est l'hôte, on autorise le bypass localhost SAUF si le relais Reverse SSH est forcé (pour tester sur un seul PC)
        if (isServerProcessing && activeServerModpack === modpackName) {
            const forceSshRelay = await shsp.checkForceSshRelay();
            if (!forceSshRelay) {
                return "localhost-bypass";
            }
        }
        const p2pCode = await shsp.checkP2PCode(modpackName);
        if (p2pCode) return p2pCode;

        // Si le P2P a échoué côté hôte mais que le relais Reverse SSH est actif, autoriser la connexion
        const sshPort = await shsp.checkSshTunnelPort(modpackName);
        if (sshPort) return "ssh-relay-only";

        return null;
    } catch(e) {
        return null;
    }
});

ipcMain.handle('start-p2p-join', async (event, modpackName) => {
    if (!modpackName) throw new Error('Aucun modpack sélectionné.');
    try {
        const forceSshRelay = await shsp.checkForceSshRelay();

        // Si ce processus héberge le serveur pour ce modpack, on rejoint en localhost SAUF si le relais SSH est forcé
        if (isServerProcessing && activeServerModpack === modpackName && !forceSshRelay) {
            log(`L'hôte rejoint sa propre session: localhost:25565`);
            const addressToInject = 'localhost:25565';
            currentJoinedAddress = addressToInject;
            updateServersDat(modpackName, addressToInject);
            return { host: 'localhost', port: '25565', method: 'Localhost' };
        }

        const topicCode = await shsp.checkP2PCode(modpackName);
        const sshTunnelPort = await shsp.checkSshTunnelPort(modpackName);

        if (forceSshRelay) {
            if (!sshTunnelPort) {
                throw new Error("Mode relais Reverse SSH forcé actif, mais aucun tunnel SSH n'est disponible sur l'hôte.");
            }
            log('Mode relais Reverse SSH forcé par l\'administrateur : contournement du P2P direct et du bypass localhost.');
        } else if (!topicCode && !sshTunnelPort) {
            throw new Error("Aucune session active trouvée. Le serveur n'est probablement pas lancé.");
        }

        if (!clientNetworkClient) {
            // Logs for the client side should show in the global log (DEBUG CONSOLE)
            clientNetworkClient = new NetworkClient((msg) => log(msg));
        }

        const sshConfig = loadConfig();
        const effectiveTopic = forceSshRelay ? null : topicCode;
        log(`Tentative de connexion réseau (Mode: ${forceSshRelay ? 'Relais SSH forcé' : 'P2P + secours SSH'}, P2P: ${effectiveTopic || 'ignoré'}, Relais SSH: ${sshTunnelPort || 'indisponible'})`);

        const result = await clientNetworkClient.join(effectiveTopic, {
            sshConfig,
            sshTunnelPort
        });

        log(`Connexion réseau réussie : ${result.host}:${result.port} (${result.method})`);

        const addressToInject = result.port ? `${result.host}:${result.port}` : result.host;
        currentJoinedAddress = addressToInject;
        updateServersDat(modpackName, addressToInject);

        return { host: result.host, port: result.port, method: result.method, forced: forceSshRelay };
    } catch (err) {
        log(`Erreur connexion réseau : ${err.message}`);
        throw err;
    }
});

let pendingUpdateFilename = null;

ipcMain.handle('check-update', async () => {
    try {
        const updateInfo = await shsp.checkUpdate();
        if (!updateInfo) return null;

        const remoteVersion = updateInfo.version;
        const targetFilename = updateInfo.filename;
        const localVersion = app.getVersion();

        log(`Update check: local=${localVersion}, remote=${remoteVersion} (file: ${targetFilename})`);

        const semver = require('semver');
        if (semver.valid(localVersion) && semver.valid(remoteVersion)) {
            if (semver.gt(remoteVersion, localVersion)) {
                pendingUpdateFilename = targetFilename;
                return remoteVersion;
            }
        } else if (remoteVersion !== localVersion) {
            // Fallback string comparison
            pendingUpdateFilename = targetFilename;
            return remoteVersion;
        }
        return null;
    } catch (e) {
        log(`Erreur check-update: ${e.message}`);
        return null;
    }
});

ipcMain.handle('perform-update', async (event) => {
    try {
        if (!pendingUpdateFilename) throw new Error("Aucune mise à jour en attente.");

        const updatePath = path.join(app.getPath('temp'), 'KORE-Setup.exe');
        if (fs.existsSync(updatePath)) fs.unlinkSync(updatePath);

        await shsp.downloadUpdate(updatePath, pendingUpdateFilename, (transferred, total) => {
            safeSend('update-progress', { transferred, total });
        });

        log("Mise à jour téléchargée. Lancement de l'installation...");

        const installer = spawn(updatePath, [], {
            detached: true,
            stdio: 'ignore'
        });
        installer.unref();

        app.quit();
        return { success: true };
    } catch (e) {
        log(`Erreur perform-update: ${e.message}`);
        throw e;
    }
});

let isUploadingLauncherUpdate = false;

ipcMain.handle('list-launcher-updates', async () => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    try {
        const res = await shsp.listLauncherUpdates();
        return { success: true, ...res };
    } catch (e) {
        log(`ADMIN: Erreur lecture launcher_update: ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('upload-launcher-update', async (event, localPath) => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    if (isUploadingLauncherUpdate) {
        return { success: false, message: 'Un envoi d\'exécutable est déjà en cours.' };
    }
    if (!localPath || typeof localPath !== 'string' || !fs.existsSync(localPath)) {
        return { success: false, message: 'Fichier introuvable sur cet ordinateur.' };
    }
    const filename = path.basename(localPath);
    if (!filename.toLowerCase().endsWith('.exe')) {
        return { success: false, message: 'Seuls les fichiers .exe sont acceptés.' };
    }

    isUploadingLauncherUpdate = true;
    const totalSize = fs.statSync(localPath).size;
    const startedAt = Date.now();
    let lastEmitAt = 0;

    try {
        log(`ADMIN: Envoi de la mise à jour launcher "${filename}"...`);
        safeSend('launcher-update-upload-progress', {
            filename,
            transferred: 0,
            total: totalSize,
            percent: 0,
            speedBytesPerSec: 0
        });

        await shsp.uploadLauncherUpdate(localPath, (transferred, total) => {
            const now = Date.now();
            if (transferred < total && now - lastEmitAt < 120) return;
            lastEmitAt = now;
            const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
            const speedBytesPerSec = transferred / elapsedSec;
            const percent = total > 0 ? Math.min(100, Math.round((transferred / total) * 100)) : 0;
            safeSend('launcher-update-upload-progress', {
                filename,
                transferred,
                total,
                percent,
                speedBytesPerSec
            });
        });

        const totalElapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
        safeSend('launcher-update-upload-progress', {
            filename,
            transferred: totalSize,
            total: totalSize,
            percent: 100,
            speedBytesPerSec: totalSize / totalElapsedSec
        });

        log(`ADMIN: Exécutable "${filename}" envoyé dans launcher_update/.`);
        return { success: true, filename };
    } catch (e) {
        log(`ADMIN: Erreur envoi mise à jour launcher: ${e.message}`);
        return { success: false, message: e.message };
    } finally {
        isUploadingLauncherUpdate = false;
    }
});

ipcMain.handle('delete-launcher-update', async (event, filename) => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    if (!filename || typeof filename !== 'string') {
        return { success: false, message: 'Nom de fichier manquant.' };
    }
    try {
        const res = await shsp.deleteLauncherUpdate(filename);
        log(`ADMIN: Exécutable supprimé de launcher_update/: ${res.filename}`);
        return { success: true, filename: res.filename };
    } catch (e) {
        log(`ADMIN: Erreur suppression "${filename}": ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('list-remote-mods', async () => {
    if (!shsp.currentModpack) return [];
    try {
        await shsp.ensureConnection();
        const list = await shsp.listRemoteMods();
        return list;
    } catch(e) { throw e; }
});

ipcMain.handle('delete-remote-mod', async (event, filename) => {
    if (!shsp.currentModpack) throw new Error('Aucun modpack sélectionné. Créez d\'abord un modpack.');
    try {
        log(`ADMIN: Suppression mod ${filename}...`);
        await shsp.ensureConnection();
        await shsp.deleteRemoteMod(filename);
        return { success: true };
    } catch(e) { throw e; }
});

ipcMain.handle('update-modpack-info', async (event, { mc, forge, modpack, loader }) => {
    if (!shsp.currentModpack) throw new Error('Aucun modpack sélectionné. Créez d\'abord un modpack.');
    try {
        log('ADMIN: Mise à jour versions...');
        await shsp.ensureConnection();
        await shsp.updateVersions(mc, forge, modpack, loader || null);
    } catch(e) { 
        log('Erreur update versions: ' + e.message);
        throw e;
    }
    return { success: true };
});

ipcMain.handle('delete-remote-modpack', async (event, modpackName) => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    const target = (typeof modpackName === 'string' && modpackName.trim())
        ? modpackName.trim()
        : shsp.currentModpack;
    if (!target) {
        return { success: false, message: 'Aucun modpack sélectionné.' };
    }
    if (isServerProcessing && activeServerModpack === target) {
        return { success: false, message: 'Ce PC héberge actuellement ce modpack. Arrêtez d\'abord la session.' };
    }
    try {
        const res = await shsp.deleteRemoteModpack(target);
        log(`ADMIN: Modpack supprimé sur le serveur : "${res.name}".`);
        return { success: true, name: res.name };
    } catch (e) {
        log(`ADMIN: Erreur suppression modpack "${target}": ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('get-remote-disk-space', async () => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    try {
        const res = await shsp.getRemoteDiskSpace();
        return { success: true, ...res };
    } catch (e) {
        log(`ADMIN: Erreur lecture espace disque VM: ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('list-remote-saves', async () => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    if (!shsp.currentModpack) {
        return { success: true, activeVersion: 0, saves: [] };
    }
    try {
        const res = await shsp.listRemoteSaves();
        return { success: true, ...res };
    } catch (e) {
        log(`ADMIN: Erreur lecture sauvegardes: ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('rollback-remote-save', async (event, saveId) => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    if (!shsp.currentModpack) {
        return { success: false, message: 'Aucun modpack sélectionné.' };
    }
    if (isServerProcessing && activeServerModpack === shsp.currentModpack) {
        return { success: false, message: 'Arrêtez la session en cours avant de restaurer une sauvegarde.' };
    }
    try {
        const res = await shsp.rollbackRemoteSave(saveId);
        log(`ADMIN: Rollback effectué sur "${shsp.currentModpack}" -> sauvegarde${res.activeVersion}.`);
        return res;
    } catch (e) {
        log(`ADMIN: Erreur rollback sauvegarde${saveId}: ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('delete-remote-save', async (event, saveId) => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    if (!shsp.currentModpack) {
        return { success: false, message: 'Aucun modpack sélectionné.' };
    }
    if (isServerProcessing && activeServerModpack === shsp.currentModpack) {
        return { success: false, message: 'Arrêtez la session en cours avant de supprimer une sauvegarde.' };
    }
    try {
        const res = await shsp.deleteRemoteSave(saveId);
        log(`ADMIN: Sauvegarde supprimée sur "${shsp.currentModpack}" : sauvegarde${res.deletedId}.`);
        return res;
    } catch (e) {
        log(`ADMIN: Erreur suppression sauvegarde${saveId}: ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('read-server-properties', async () => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    if (!shsp.currentModpack) {
        return { success: true, saveVersion: 0, exists: false, content: '' };
    }
    try {
        const res = await shsp.readServerProperties();
        return { success: true, ...res };
    } catch (e) {
        log(`ADMIN: Erreur lecture server.properties: ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('save-server-properties', async (event, content) => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    if (!shsp.currentModpack) {
        return { success: false, message: 'Aucun modpack sélectionné.' };
    }
    if (isServerProcessing && activeServerModpack === shsp.currentModpack) {
        return { success: false, message: 'Arrêtez la session en cours avant de modifier server.properties.' };
    }
    try {
        const res = await shsp.saveServerProperties(content);
        log(`ADMIN: server.properties enregistré sur "${shsp.currentModpack}" (sauvegarde${res.saveVersion}).`);
        return res;
    } catch (e) {
        log(`ADMIN: Erreur sauvegarde server.properties: ${e.message}`);
        return { success: false, message: e.message };
    }
});

ipcMain.handle('upload-mods', async (event, filePaths) => {
    if (!shsp.currentModpack) throw new Error('Aucun modpack sélectionné. Créez d\'abord un modpack.');
    if (isProcessing) return { success: false, message: 'Occupé.' };
    isProcessing = true;
    try {
        log(`ADMIN: Upload de ${filePaths.length} mods client...`);
        await shsp.ensureConnection();
        await shsp.uploadMods(filePaths);
        isProcessing = false;
        return { success: true };
    } catch (e) {
        isProcessing = false;
        throw e;
    }
});

ipcMain.handle('list-remote-server-mods', async () => {
    if (!shsp.currentModpack) return { mods: [], saveVersion: 0 };
    try {
        await shsp.ensureConnection();
        return await shsp.listRemoteServerMods();
    } catch (e) { throw e; }
});

ipcMain.handle('delete-remote-server-mod', async (event, filename) => {
    if (!shsp.currentModpack) throw new Error('Aucun modpack sélectionné. Créez d\'abord un modpack.');
    try {
        log(`ADMIN: Suppression mod serveur ${filename}...`);
        await shsp.ensureConnection();
        await shsp.deleteRemoteServerMod(filename);
        return { success: true };
    } catch (e) { throw e; }
});

ipcMain.handle('upload-server-mods', async (event, filePaths) => {
    if (!shsp.currentModpack) throw new Error('Aucun modpack sélectionné. Créez d\'abord un modpack.');
    if (isProcessing) return { success: false, message: 'Occupé.' };
    isProcessing = true;
    try {
        log(`ADMIN: Upload de ${filePaths.length} mods serveur...`);
        await shsp.ensureConnection();
        await shsp.uploadServerMods(filePaths);
        isProcessing = false;
        return { success: true };
    } catch (e) {
        isProcessing = false;
        throw e;
    }
});

ipcMain.on('open-logs-folder', () => {
    if (!shsp.currentModpack) return;
    const localMinecraftDir = shsp.getLocalMinecraftPath();
    const logsPath = path.join(localMinecraftDir, 'logs'); // Assuming vanilla logs location
    if (!fs.existsSync(logsPath)) {
        // Fallback to minecraft root if logs don't exist yet
        shell.openPath(localMinecraftDir);
    } else {
        shell.openPath(logsPath);
    }
});

ipcMain.handle('get-remote-console-logs', async () => {
    if (!isAdminUnlocked) {
        return { success: false, message: 'Accès administrateur requis.' };
    }
    if (!shsp.currentModpack) {
        return { success: true, status: 'no-modpack', modpack: null, content: '' };
    }
    if (isServerProcessing && activeServerModpack === shsp.currentModpack) {
        return {
            success: true,
            status: 'local-host',
            modpack: shsp.currentModpack,
            content: localServerLogLines.join('\n')
        };
    }
    try {
        const res = await shsp.readLiveServerLog(shsp.currentModpack);
        return { success: true, modpack: shsp.currentModpack, ...res };
    } catch (e) {
        return { success: false, message: e.message };
    }
});

ipcMain.handle('send-remote-command', async (event, cmd) => {
    if (!shsp.currentModpack) throw new Error('Aucun modpack sélectionné. Créez d\'abord un modpack.');
    if (isServerProcessing && activeServerModpack === shsp.currentModpack && serverProcess) {
        if (!writeServerCommand(cmd)) {
            throw new Error('Console locale indisponible.');
        }
        serverLog(`> ${cmd}`);
        return { success: true, mode: 'local' };
    }
    try {
        log(`ADMIN: Envoi commande distante "${cmd}"...`);
        await shsp.ensureConnection();
        await shsp.sendRemoteCommand(cmd);
        return { success: true, mode: 'remote' };
    } catch(e) {
        throw e;
    }
});

async function startRemoteCommandLoop() {
    log('Démarrage écoute commandes distantes...');
    
    const loop = async () => {
        if (!serverProcess) return; // Stop if server stopped

        try {
            // Persistent connection
            await shsp.ensureConnection();
            const cmd = await shsp.checkRemoteCommand(activeServerModpack);
            if (cmd) {
                log(`CMD DISTANTE REÇUE: ${cmd}`);
                if (writeServerCommand(cmd)) {
                    serverLog(`[REMOTE] ${cmd}`);
                }
            }
        } catch (e) {
            // log('Erreur check cmd distante: ' + e.message);
        }
        
        setTimeout(loop, 5000);
    };
    loop();
}

async function finalizeServerSession() {
    if (!isServerProcessing || isFinalizingServer) return; // Prevent double run
    isFinalizingServer = true;
    stopLiveLogPublisher();
    safeSend('server-syncing', { phase: 'uploading' });

    // Use the locked context
    const contextModpack = activeServerModpack;
    log(`Finalizing Session for Modpack: ${contextModpack}`);

    // --- ARRÊT RÉSEAU HÔTE (P2P + RELAIS REVERSE SSH) ---
    if (hostNetworkClient) {
        log('Arrêt des tunnels réseau hôte (P2P & Reverse SSH)...');
        await hostNetworkClient.stop().catch(e => log('Erreur arrêt réseau hôte : ' + e.message));
        hostNetworkClient = null;
    }
    // ----------------------------------------------------

    // Laisser le temps à java.exe de relâcher les fichiers verrouillés (ex: session.lock, régions .mca)
    await new Promise(r => setTimeout(r, 2000));

    try {
        log('Début synchronisation post-arrêt...');

        // Re-connect sequentially to avoid concurrent SFTP operations on mainSftp
        await shsp.ensureConnection();

        // Nettoyage séquentiel des fichiers de signalisation réseau sur le SFTP
        await shsp.deleteP2PCode(contextModpack).catch(e => log('Erreur suppression P2P code: ' + e.message));
        await shsp.deleteSshTunnelPort(contextModpack).catch(e => log('Erreur suppression port relais SSH: ' + e.message));
        await shsp.deleteLiveServerLog(contextModpack).catch(() => {});

        // Only sync if we have a valid save ID (safety check)
        if (currentSaveID > 0) {
            await shsp.syncUp(currentSaveID, contextModpack);
        }

        log('Session terminée.');
    } catch (error) {
        console.error(error);
        log('Erreur Sync Post-Arrêt: ' + error.message);
    } finally {
        // Toujours libérer le verrou distant et réinitialiser l'état local même en cas d'erreur d'upload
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

        isServerProcessing = false;
        isStoppingServer = false;
        isFinalizingServer = false;
        activeServerModpack = null; // Release lock

        safeSend('server-stopped');
    }
}
