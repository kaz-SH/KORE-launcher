#!/usr/bin/env node
// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Script autonome (zéro dépendance npm) exécuté au 1er démarrage du conteneur Docker KORE
 * pour sceller la clé privée SSH générée dans /output/kore-config.kore (format AES-256-GCM v2
 * strictement identique à security.js).
 */
const crypto = require('crypto');
const fs = require('fs');

const SEAL_ALGORITHM = 'aes-256-gcm';
const GCM_IV_LENGTH = 12;
const SEAL_SALT_LENGTH = 16;

function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (!token.startsWith('--')) continue;
        const eq = token.indexOf('=');
        if (eq !== -1) {
            args[token.slice(2, eq)] = token.slice(eq + 1);
        } else {
            const key = token.slice(2);
            const next = argv[i + 1];
            if (!next || next.startsWith('--')) {
                args[key] = true;
            } else {
                args[key] = next;
                i++;
            }
        }
    }
    return args;
}

function getSealDomainMaterial() {
    if (process.env.KORE_SEAL_SECRET && process.env.KORE_SEAL_SECRET.trim().length >= 16) {
        return process.env.KORE_SEAL_SECRET.trim();
    }
    const parts = ['KORE', 'RUNTIME', 'SEAL', 'V2', 'ED25519', 'SHSP', '2026'];
    return crypto.createHash('sha256').update(parts.join('::')).digest('hex');
}

function deriveSealKey(saltBuf, activationCode = '') {
    const code = typeof activationCode === 'string' ? activationCode.trim() : '';
    const material = `${getSealDomainMaterial()}::${code}`;
    return crypto.scryptSync(material, saltBuf, 32, { N: 16384, r: 8, p: 1 });
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    const host = (args.host || '').trim();
    const port = Number(args.port) || 2222;
    const username = (args.username || 'kore_sftp').trim();
    const remoteRoot = (args['remote-root'] || '/serveur').trim();
    const keyFile = args['key-file'];
    const activationCode = typeof args.code === 'string' ? args.code.trim() : '';
    const outPath = args.out || '/output/kore-config.kore';

    if (!host || !keyFile || !fs.existsSync(keyFile)) {
        console.error('[seal-kore] Arguments requis manquants (--host, --key-file).');
        process.exit(1);
    }

    const privateKey = fs.readFileSync(keyFile, 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim() + '\n';
    const payloadObj = {
        host,
        port,
        username,
        remoteRoot,
        javaPath: '',
        privateKey
    };

    const requiresCode = activationCode.length > 0;
    const salt = crypto.randomBytes(SEAL_SALT_LENGTH);
    const iv = crypto.randomBytes(GCM_IV_LENGTH);
    const key = deriveSealKey(salt, activationCode);
    const aad = Buffer.from(`kore-sealed-config-v2:${requiresCode ? 'code' : 'auto'}`);

    const cipher = crypto.createCipheriv(SEAL_ALGORITHM, key, iv);
    cipher.setAAD(aad);
    const plaintext = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    key.fill(0);
    plaintext.fill(0);

    const sealed = {
        koreSealed: true,
        v: 2,
        alg: SEAL_ALGORITHM,
        requiresCode,
        salt: salt.toString('hex'),
        iv: iv.toString('hex'),
        tag: tag.toString('hex'),
        payload: encrypted.toString('base64')
    };

    fs.writeFileSync(outPath, JSON.stringify(sealed, null, 2) + '\n', { mode: 0o644 });
}

main();
