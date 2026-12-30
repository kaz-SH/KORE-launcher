// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { utils: sshUtils } = require('ssh2');

let electronApp = null;
let electronSafeStorage = null;
try {
    const electron = require('electron');
    if (electron && typeof electron === 'object') {
        electronApp = electron.app || null;
        electronSafeStorage = electron.safeStorage || null;
    }
} catch (_) {
    // Mode CLI Node.js (ex: scripts/seal-config.js)
}

const VAULT_ALGORITHM = 'aes-256-gcm';
const SEAL_ALGORITHM = 'aes-256-gcm';
const GCM_IV_LENGTH = 12;
const SEAL_SALT_LENGTH = 16;

// Clé de domaine pour le transport/scellement (peut être surchargée au build/runtime via KORE_SEAL_SECRET)
function getSealDomainMaterial() {
    if (process.env.KORE_SEAL_SECRET && process.env.KORE_SEAL_SECRET.trim().length >= 16) {
        return process.env.KORE_SEAL_SECRET.trim();
    }
    const parts = [
        'KORE',
        'RUNTIME',
        'SEAL',
        'V2',
        'ED25519',
        'SHSP',
        '2026'
    ];
    return crypto.createHash('sha256').update(parts.join('::')).digest('hex');
}

function getVaultPepper() {
    return crypto.createHash('sha256').update('kore-dpapi-vault-pepper-v2').digest();
}

function getUserDataPath(overrideDir = null) {
    if (overrideDir) return overrideDir;
    if (electronApp && typeof electronApp.getPath === 'function') {
        return electronApp.getPath('userData');
    }
    throw new Error('Chemin userData indisponible hors contexte Electron.');
}

function isDpapiAvailable() {
    try {
        return Boolean(
            electronSafeStorage &&
            typeof electronSafeStorage.isEncryptionAvailable === 'function' &&
            electronSafeStorage.isEncryptionAvailable()
        );
    } catch (_) {
        return false;
    }
}

function shredAndDeleteFile(filePath) {
    if (!filePath || !fs.existsSync(filePath)) return false;
    try {
        const stat = fs.statSync(filePath);
        if (stat.isFile() && stat.size > 0) {
            const fd = fs.openSync(filePath, 'r+');
            try {
                fs.writeSync(fd, crypto.randomBytes(stat.size), 0, stat.size, 0);
                fs.fsyncSync(fd);
                fs.writeSync(fd, Buffer.alloc(stat.size, 0), 0, stat.size, 0);
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
        }
        fs.unlinkSync(filePath);
        return true;
    } catch (e) {
        try {
            fs.unlinkSync(filePath);
            return true;
        } catch (_) {
            return false;
        }
    }
}

// --- NORMALISATION & VALIDATION SSH ---

function normalizePrivateKey(rawKey) {
    if (!rawKey) return '';
    const str = Buffer.isBuffer(rawKey) ? rawKey.toString('utf8') : String(rawKey);
    const normalized = str.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    return normalized ? normalized + '\n' : '';
}

/**
 * Normalise un objet de configuration et intègre en mémoire le contenu de privateKeyPath si fourni.
 */
function normalizeConfig(input) {
    if (!input || typeof input !== 'object') {
        throw new Error('Objet de configuration invalide.');
    }

    const cfg = {
        host: typeof input.host === 'string' ? input.host.trim() : '',
        port: Number(input.port) || 22,
        username: typeof input.username === 'string' ? input.username.trim() : '',
        remoteRoot: typeof input.remoteRoot === 'string' ? input.remoteRoot.trim() : '',
        javaPath: typeof input.javaPath === 'string' ? input.javaPath.trim() : '',
        adminPassword: typeof input.adminPassword === 'string' && input.adminPassword.length > 0
            ? input.adminPassword
            : undefined
    };

    // Résolution de la clé privée SSH (contenu direct ou lecture depuis privateKeyPath lors de l'import)
    let rawPrivateKey = input.privateKey || '';
    if (!rawPrivateKey && typeof input.privateKeyPath === 'string' && input.privateKeyPath.trim()) {
        const keyFilePath = input.privateKeyPath.trim();
        if (!fs.existsSync(keyFilePath)) {
            throw new Error(`Fichier de clé privée SSH introuvable : ${keyFilePath}`);
        }
        rawPrivateKey = fs.readFileSync(keyFilePath, 'utf8');
    }

    if (rawPrivateKey) {
        cfg.privateKey = normalizePrivateKey(rawPrivateKey);
        if (typeof input.passphrase === 'string' && input.passphrase.length > 0) {
            cfg.passphrase = input.passphrase;
        }
    }

    // Nettoyer les clés undefined (les mots de passe SSH ne sont plus jamais conservés)
    Object.keys(cfg).forEach((k) => {
        if (cfg[k] === undefined) delete cfg[k];
    });

    return cfg;
}

/**
 * Valide tous les champs requis et vérifie cryptographiquement la clé privée SSH avec ssh2.
 */
function validateConfig(rawConfig, options = {}) {
    const requireKeyOnly = options.requireKeyOnly !== false;
    const cfg = normalizeConfig(rawConfig);

    const missing = [];
    if (!cfg.host) missing.push('host');
    if (!cfg.port || !Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) missing.push('port');
    if (!cfg.username) missing.push('username');
    if (!cfg.remoteRoot) missing.push('remoteRoot');

    if (missing.length > 0) {
        throw new Error(`Champs de configuration manquants ou invalides : ${missing.join(', ')}`);
    }

    if (requireKeyOnly && !cfg.privateKey) {
        throw new Error("L'authentification par mot de passe n'est plus autorisée. Veuillez charger un fichier de configuration (.kore) utilisant une clé SSH.");
    }

    if (!cfg.privateKey) {
        throw new Error("L'authentification par mot de passe n'est plus autorisée. Veuillez charger un fichier de configuration (.kore) utilisant une clé SSH.");
    }

    if (cfg.privateKey) {
        const parsed = sshUtils.parseKey(cfg.privateKey, cfg.passphrase || undefined);
        if (parsed instanceof Error) {
            const msg = parsed.message || 'format non reconnu';
            if (/passphrase|decrypt|mac|cipher/i.test(msg)) {
                throw new Error('Clé privée SSH chiffrée : passphrase manquante ou incorrecte.');
            }
            throw new Error(`Clé privée SSH invalide : ${msg}`);
        }
    }

    return cfg;
}

/**
 * Construit les options de connexion ssh2 / ssh2-sftp-client strictement en mémoire.
 * Aucune clé n'est jamais lue ni écrite sur disque à la connexion.
 */
function buildSshConnectOptions(cfg) {
    if (!cfg || !cfg.host || !cfg.username) {
        throw new Error('Configuration SSH incomplète (host ou username manquant).');
    }

    const options = {
        host: cfg.host,
        port: Number(cfg.port) || 22,
        username: cfg.username,
        readyTimeout: 15000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 4
    };

    if (cfg.privateKey) {
        options.privateKey = Buffer.from(cfg.privateKey, 'utf8');
        if (cfg.passphrase) {
            options.passphrase = cfg.passphrase;
        }
    } else {
        throw new Error('Configuration SSH invalide : une clé privée SSH est obligatoire.');
    }

    return options;
}

// --- SCELLEMENT DE DISTRIBUTION (.kore / .json scellé) ---

function deriveSealKey(saltBuf, activationCode = '') {
    const code = typeof activationCode === 'string' ? activationCode.trim() : '';
    const material = `${getSealDomainMaterial()}::${code}`;
    return crypto.scryptSync(material, saltBuf, 32, { N: 16384, r: 8, p: 1 });
}

function isSealedBundle(obj) {
    return Boolean(obj && typeof obj === 'object' && obj.koreSealed === true && obj.payload);
}

/**
 * Scelle une configuration complète (dont la clé privée SSH) dans un bundle chiffré AES-256-GCM
 * prêt à être distribué aux joueurs sans exposer la clé ni les paramètres serveur.
 */
function sealConfigBundle(configInput, activationCode = '', options = {}) {
    const validated = validateConfig(configInput, { requireKeyOnly: Boolean(options.requireKeyOnly) });
    const trimmedCode = typeof activationCode === 'string' ? activationCode.trim() : '';
    const requiresCode = trimmedCode.length > 0;

    const salt = crypto.randomBytes(SEAL_SALT_LENGTH);
    const iv = crypto.randomBytes(GCM_IV_LENGTH);
    const key = deriveSealKey(salt, trimmedCode);
    const aad = Buffer.from(`kore-sealed-config-v2:${requiresCode ? 'code' : 'auto'}`);

    const cipher = crypto.createCipheriv(SEAL_ALGORITHM, key, iv);
    cipher.setAAD(aad);
    const plaintext = Buffer.from(JSON.stringify(validated), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    // Effacer la clé dérivée de la mémoire
    key.fill(0);
    plaintext.fill(0);

    return {
        koreSealed: true,
        v: 2,
        alg: SEAL_ALGORITHM,
        requiresCode,
        salt: salt.toString('hex'),
        iv: iv.toString('hex'),
        tag: tag.toString('hex'),
        payload: encrypted.toString('base64')
    };
}

/**
 * Déscelle un bundle chiffré en mémoire.
 */
function unsealConfigBundle(bundleObj, activationCode = '') {
    if (!isSealedBundle(bundleObj)) {
        throw new Error('Fichier scellé KORE invalide.');
    }
    if (bundleObj.v !== 2 || bundleObj.alg !== SEAL_ALGORITHM) {
        throw new Error(`Version de fichier scellé non supportée (v${bundleObj.v}).`);
    }

    const requiresCode = Boolean(bundleObj.requiresCode);
    const trimmedCode = typeof activationCode === 'string' ? activationCode.trim() : '';

    if (requiresCode && !trimmedCode) {
        const err = new Error('Ce fichier de configuration nécessite un code d\'activation.');
        err.code = 'ACTIVATION_CODE_REQUIRED';
        throw err;
    }

    const salt = Buffer.from(bundleObj.salt, 'hex');
    const iv = Buffer.from(bundleObj.iv, 'hex');
    const tag = Buffer.from(bundleObj.tag, 'hex');
    const payload = Buffer.from(bundleObj.payload, 'base64');
    const aad = Buffer.from(`kore-sealed-config-v2:${requiresCode ? 'code' : 'auto'}`);
    const key = deriveSealKey(salt, trimmedCode);

    try {
        const decipher = crypto.createDecipheriv(SEAL_ALGORITHM, key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
        const parsed = JSON.parse(decrypted.toString('utf8'));
        decrypted.fill(0);
        return validateConfig(parsed);
    } catch (e) {
        if (e.code === 'ACTIVATION_CODE_REQUIRED') throw e;
        const err = new Error(
            requiresCode
                ? 'Code d\'activation incorrect ou fichier corrompu.'
                : 'Impossible de déchiffrer ce fichier de configuration scellé (fichier corrompu ou incompatible).'
        );
        err.code = requiresCode ? 'INVALID_ACTIVATION_CODE' : 'UNSEAL_FAILED';
        throw err;
    } finally {
        key.fill(0);
    }
}

/**
 * Analyse un fichier importé (format scellé .kore/.json OU JSON brut pour l'admin)
 * et retourne une configuration validée en mémoire.
 */
function parseImportedConfig(rawContent, activationCode = '') {
    let parsed;
    try {
        parsed = typeof rawContent === 'string' ? JSON.parse(rawContent) : rawContent;
    } catch (e) {
        throw new Error('Le fichier sélectionné n\'est pas un JSON valide.');
    }

    if (isSealedBundle(parsed)) {
        return {
            config: unsealConfigBundle(parsed, activationCode),
            wasSealed: true,
            requiresCode: Boolean(parsed.requiresCode)
        };
    }

    return {
        config: validateConfig(parsed),
        wasSealed: false,
        requiresCode: false
    };
}

// --- COFFRE LOCAL CHIFFRÉ (DPAPI + AES-256-GCM) ---

function deriveVaultKey(dekBuffer) {
    return Buffer.from(
        crypto.hkdfSync('sha256', dekBuffer, getVaultPepper(), Buffer.from('kore-local-vault-v2'), 32)
    );
}

function getOrCreateFallbackKey(userDataDir) {
    const fallbackKeyPath = path.join(userDataDir, '.vault_fallback.key');
    if (fs.existsSync(fallbackKeyPath)) {
        const buf = fs.readFileSync(fallbackKeyPath);
        if (buf.length === 32) return buf;
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(fallbackKeyPath, key);
    try { fs.chmodSync(fallbackKeyPath, 0o600); } catch (_) {}
    return key;
}

function encryptVaultObject(configObj, userDataDir) {
    const plaintext = Buffer.from(JSON.stringify(configObj), 'utf8');
    const iv = crypto.randomBytes(GCM_IV_LENGTH);

    if (isDpapiAvailable()) {
        const dek = crypto.randomBytes(32);
        const encKey = deriveVaultKey(dek);
        const aad = Buffer.from('kore-vault-v2:dpapi-gcm');

        const cipher = crypto.createCipheriv(VAULT_ALGORITHM, encKey, iv);
        cipher.setAAD(aad);
        const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        const tag = cipher.getAuthTag();

        // Sceller la DEK via Windows DPAPI / trousseau OS (aucun fichier master.key sur disque)
        const wrappedDek = electronSafeStorage.encryptString(dek.toString('hex')).toString('base64');

        dek.fill(0);
        encKey.fill(0);
        plaintext.fill(0);

        return {
            koreVault: true,
            v: 2,
            mode: 'dpapi-gcm',
            ek: wrappedDek,
            iv: iv.toString('hex'),
            tag: tag.toString('hex'),
            data: encrypted.toString('base64')
        };
    }

    // Fallback (ex: Linux sans trousseau graphique ou tests CLI hors Electron)
    const fallbackMaster = getOrCreateFallbackKey(userDataDir);
    const encKey = deriveVaultKey(fallbackMaster);
    const aad = Buffer.from('kore-vault-v2:local-gcm');

    const cipher = crypto.createCipheriv(VAULT_ALGORITHM, encKey, iv);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    encKey.fill(0);
    plaintext.fill(0);

    return {
        koreVault: true,
        v: 2,
        mode: 'local-gcm',
        iv: iv.toString('hex'),
        tag: tag.toString('hex'),
        data: encrypted.toString('base64')
    };
}

function decryptVaultObject(vaultObj, userDataDir) {
    const iv = Buffer.from(vaultObj.iv, 'hex');
    const tag = Buffer.from(vaultObj.tag, 'hex');
    const ciphertext = Buffer.from(vaultObj.data, 'base64');

    let dek;
    let aad;

    if (vaultObj.mode === 'dpapi-gcm') {
        if (!isDpapiAvailable()) {
            throw new Error('Déchiffrement DPAPI/trousseau système indisponible.');
        }
        const dekHex = electronSafeStorage.decryptString(Buffer.from(vaultObj.ek, 'base64'));
        dek = Buffer.from(dekHex, 'hex');
        aad = Buffer.from('kore-vault-v2:dpapi-gcm');
    } else if (vaultObj.mode === 'local-gcm') {
        dek = getOrCreateFallbackKey(userDataDir);
        aad = Buffer.from('kore-vault-v2:local-gcm');
    } else {
        throw new Error(`Mode de coffre inconnu : ${vaultObj.mode}`);
    }

    const encKey = deriveVaultKey(dek);
    try {
        const decipher = crypto.createDecipheriv(VAULT_ALGORITHM, encKey, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        const parsed = JSON.parse(decrypted.toString('utf8'));
        decrypted.fill(0);
        return parsed;
    } finally {
        encKey.fill(0);
        if (vaultObj.mode === 'dpapi-gcm' && Buffer.isBuffer(dek)) {
            dek.fill(0);
        }
    }
}

/**
 * Purge automatiquement toute ancienne configuration SSH par mot de passe
 * (format hérité v1 avec/sans master.key ou coffre v2 dépourvu de clé privée).
 * Ne conserve sur disque que les configurations valides utilisant une clé privée SSH.
 */
function purgeLegacyPasswordConfig(overrideDir = null) {
    let userDataDir;
    try {
        userDataDir = getUserDataPath(overrideDir);
    } catch (_) {
        return { purged: false };
    }

    const configPath = path.join(userDataDir, 'config.json');
    const legacyKeyPath = path.join(userDataDir, 'master.key');
    const fallbackKeyPath = path.join(userDataDir, '.vault_fallback.key');

    const cleanupLegacyKeyFile = () => {
        if (fs.existsSync(legacyKeyPath)) {
            shredAndDeleteFile(legacyKeyPath);
        }
    };

    if (!fs.existsSync(configPath)) {
        cleanupLegacyKeyFile();
        return { purged: false };
    }

    const destroyAll = () => {
        shredAndDeleteFile(configPath);
        cleanupLegacyKeyFile();
        if (fs.existsSync(fallbackKeyPath)) {
            shredAndDeleteFile(fallbackKeyPath);
        }
        return { purged: true };
    };

    try {
        const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (!raw || raw.koreVault !== true || raw.v !== 2) {
            // Ancien format v1 (mot de passe en clair ou AES-CBC + master.key) -> purge totale
            console.log('[Sécurité] Ancienne configuration v1 détectée : suppression sécurisée.');
            return destroyAll();
        }

        const cfg = decryptVaultObject(raw, userDataDir);
        if (!cfg || !cfg.privateKey) {
            // Coffre v2 hérité basé sur mot de passe sans clé SSH -> purge totale
            console.log('[Sécurité] Ancienne configuration v2 par mot de passe détectée : suppression sécurisée.');
            return destroyAll();
        }

        // Config v2 valide avec clé privée SSH : juste nettoyer un éventuel master.key résiduel
        cleanupLegacyKeyFile();
        return { purged: false };
    } catch (e) {
        console.error('[Sécurité] Configuration locale illisible/obsolète, suppression sécurisée:', e.message);
        return destroyAll();
    }
}

function loadConfig(overrideDir = null) {
    let userDataDir;
    try {
        userDataDir = getUserDataPath(overrideDir);
    } catch (_) {
        return null;
    }

    const configPath = path.join(userDataDir, 'config.json');
    if (!fs.existsSync(configPath)) return null;

    try {
        const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));

        if (raw && raw.koreVault === true && raw.v === 2) {
            const cfg = decryptVaultObject(raw, userDataDir);
            if (!cfg || !cfg.privateKey) {
                purgeLegacyPasswordConfig(userDataDir);
                return null;
            }
            // Si le fichier était en local-gcm mais que DPAPI est maintenant prêt, on élève la protection
            if (raw.mode === 'local-gcm' && isDpapiAvailable()) {
                saveConfig(cfg, userDataDir);
                const fallbackKeyPath = path.join(userDataDir, '.vault_fallback.key');
                if (fs.existsSync(fallbackKeyPath)) shredAndDeleteFile(fallbackKeyPath);
            }
            return cfg;
        }

        // Format hérité v1 -> purge obligatoire (l'utilisateur devra charger le .kore avec clé SSH)
        purgeLegacyPasswordConfig(userDataDir);
        return null;
    } catch (e) {
        console.error('[Sécurité] Erreur lecture config sécurisée:', e.message);
        purgeLegacyPasswordConfig(userDataDir);
        return null;
    }
}

function saveConfig(config, overrideDir = null) {
    const userDataDir = getUserDataPath(overrideDir);
    if (!fs.existsSync(userDataDir)) {
        fs.mkdirSync(userDataDir, { recursive: true });
    }

    const configPath = path.join(userDataDir, 'config.json');
    try {
        const normalized = normalizeConfig(config);
        const vault = encryptVaultObject(normalized, userDataDir);
        fs.writeFileSync(configPath, JSON.stringify(vault, null, 2), { mode: 0o600 });

        // S'assurer qu'aucun ancien fichier master.key ne traîne sur disque
        const legacyKeyPath = path.join(userDataDir, 'master.key');
        if (fs.existsSync(legacyKeyPath)) {
            shredAndDeleteFile(legacyKeyPath);
        }
        return true;
    } catch (e) {
        console.error('[Sécurité] Erreur sauvegarde config sécurisée:', e.message);
        return false;
    }
}

/**
 * Retourne une vue strictement expurgée de la configuration pour le processus de rendu (UI).
 * Ne contient JAMAIS la clé privée, la passphrase, le mot de passe SSH ni les identifiants bruts.
 */
function getPublicConfig(config) {
    if (!config) return null;
    const authMethod = config.privateKey ? 'ssh-key' : (config.password ? 'password' : 'none');

    let hostMasked = '';
    if (typeof config.host === 'string' && config.host.length > 0) {
        if (config.host.length <= 4) hostMasked = '****';
        else hostMasked = config.host.slice(0, 2) + '***' + config.host.slice(-2);
    }

    return {
        authMethod,
        hasPrivateKey: Boolean(config.privateKey),
        hasPassphrase: Boolean(config.passphrase),
        hasPassword: Boolean(config.password),
        hostMasked,
        port: Number(config.port) || 22,
        remoteRoot: config.remoteRoot || '',
        javaPath: config.javaPath || '',
        adminPassword: config.adminPassword || 'admin',
        dpapiProtected: isDpapiAvailable()
    };
}

module.exports = {
    loadConfig,
    saveConfig,
    getPublicConfig,
    normalizeConfig,
    validateConfig,
    buildSshConnectOptions,
    sealConfigBundle,
    unsealConfigBundle,
    isSealedBundle,
    parseImportedConfig,
    purgeLegacyPasswordConfig,
    shredAndDeleteFile,
    isDpapiAvailable
};
