#!/usr/bin/env node
// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Outil CLI Administrateur KORE — Scellement de configuration SSH (.kore)
 *
 * Permet de créer un fichier de configuration chiffré (AES-256-GCM) embarquant une clé privée SSH
 * sans jamais exposer cette clé en clair dans le fichier distribué aux joueurs.
 *
 * Exemples :
 *   npm run seal-config
 *   npm run seal-config -- --host 1.2.3.4 --port 22 --username kore --remote-root /home/kore/storage --key ./id_ed25519 --out kore-config.kore
 *   npm run seal-config -- --host 1.2.3.4 --username kore --remote-root /home/kore/storage --generate-key --code MONCODE --out kore-config.kore
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { utils: sshUtils } = require('ssh2');
const { sealConfigBundle, validateConfig } = require('../src/security');

function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (!token.startsWith('--')) continue;
        const eqIdx = token.indexOf('=');
        if (eqIdx !== -1) {
            args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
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

function askQuestion(rl, label, defaultValue = '') {
    const suffix = defaultValue ? ` [${defaultValue}]` : '';
    return new Promise((resolve) => {
        rl.question(`${label}${suffix} : `, (answer) => {
            const trimmed = answer.trim();
            resolve(trimmed || defaultValue);
        });
    });
}

function printHelp() {
    console.log(`
KORE Launcher — Générateur de configuration SSH scellée (.kore)

Utilisation :
  npm run seal-config -- [options]

Options :
  --host <hôte>            Adresse IP ou nom de domaine du serveur SSH/SFTP
  --port <port>            Port SSH (défaut : 22)
  --username <user>        Nom d'utilisateur SSH dédié au launcher
  --remote-root <chemin>   Dossier racine KORE sur le serveur (ex: /home/kore/kore_storage)
  --key <chemin>           Chemin vers une clé privée SSH existante (OpenSSH / PEM)
  --generate-key           Génère une nouvelle paire Ed25519 EN MÉMOIRE (clé privée jamais écrite en clair)
  --pub-out <fichier>      Fichier de sortie pour la clé publique générée (défaut : kore_ed25519.pub)
  --passphrase <secret>    Passphrase de la clé privée (si votre clé --key est chiffrée)
  --code <code_activation> Code d'activation optionnel demandé aux joueurs à l'import
  --out <fichier>          Fichier scellé de sortie (défaut : kore-config.kore)
  --help                   Affiche cette aide
`);
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        printHelp();
        process.exit(0);
    }

    const interactive = !args.host || !args.username || !args['remote-root'] || (!args.key && !args['generate-key']);
    const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;

    try {
        console.log('\n=== KORE Launcher — Scellement de configuration SSH (.kore) ===\n');

        const host = args.host || await askQuestion(rl, 'Hôte / IP du VPS');
        const portStr = args.port ? String(args.port) : (interactive ? await askQuestion(rl, 'Port SSH', '22') : '22');
        const port = Number(portStr) || 22;
        const username = args.username || await askQuestion(rl, 'Utilisateur SSH');
        const remoteRoot = args['remote-root'] || await askQuestion(rl, 'Dossier distant (remoteRoot)', `/home/${username}/kore_storage`);

        let generateKey = Boolean(args['generate-key']);
        let keyPath = typeof args.key === 'string' ? args.key : '';
        let passphrase = typeof args.passphrase === 'string' ? args.passphrase : '';

        if (!generateKey && !keyPath) {
            const mode = await askQuestion(rl, 'Clé SSH : (1) Générer une nouvelle Ed25519 en mémoire, (2) Importer une clé existante', '1');
            if (mode === '1') {
                generateKey = true;
            } else {
                keyPath = await askQuestion(rl, 'Chemin vers la clé privée SSH');
                passphrase = await askQuestion(rl, 'Passphrase de la clé (laisser vide si aucune)', '');
            }
        }

        const activationCode = typeof args.code === 'string'
            ? args.code
            : (interactive ? await askQuestion(rl, 'Code d\'activation à l\'import (optionnel, recommandé)', '') : '');

        const outPath = path.resolve(
            typeof args.out === 'string'
                ? args.out
                : (interactive ? await askQuestion(rl, 'Fichier de sortie scellé', 'kore-config.kore') : 'kore-config.kore')
        );

        let privateKeyContent = '';
        let generatedPublicKey = '';

        if (generateKey) {
            console.log('\nGénération d\'une paire SSH Ed25519 directement en mémoire...');
            const keyPair = sshUtils.generateKeyPairSync('ed25519', {
                comment: `kore-launcher-${username}@${host}`
            });
            privateKeyContent = keyPair.private;
            generatedPublicKey = keyPair.public.trim();

            const pubOutPath = path.resolve(typeof args['pub-out'] === 'string' ? args['pub-out'] : 'kore_ed25519.pub');
            fs.writeFileSync(pubOutPath, generatedPublicKey + '\n', 'utf8');
            console.log(`Clé publique enregistrée : ${pubOutPath}`);
        } else {
            const resolvedKeyPath = path.resolve(keyPath);
            if (!fs.existsSync(resolvedKeyPath)) {
                throw new Error(`Clé privée introuvable : ${resolvedKeyPath}`);
            }
            privateKeyContent = fs.readFileSync(resolvedKeyPath, 'utf8');
        }

        const configToSeal = validateConfig({
            host,
            port,
            username,
            remoteRoot,
            privateKey: privateKeyContent,
            passphrase: passphrase || undefined
        }, { requireKeyOnly: true });

        const sealed = sealConfigBundle(configToSeal, activationCode, { requireKeyOnly: true });
        fs.writeFileSync(outPath, JSON.stringify(sealed, null, 2), 'utf8');

        console.log('\n==============================================================');
        console.log(' Configuration scellée générée avec succès !');
        console.log(` Fichier à distribuer : ${outPath}`);
        console.log(` Code d'activation    : ${sealed.requiresCode ? 'OUI (requis à l\'import)' : 'NON (import direct)'}`);
        console.log('==============================================================');

        if (generatedPublicKey) {
            console.log('\n[ACTION SERVEUR] Ajoutez la ligne ci-dessous dans ~/.ssh/authorized_keys de l\'utilisateur sur le VPS :');
            console.log('(Les options restrictives bloquent le shell interactif PTY, X11 et l\'agent forwarding)\n');
            console.log(`no-pty,no-agent-forwarding,no-X11-forwarding,permitlisten="127.0.0.1:*",permitopen="127.0.0.1:*" ${generatedPublicKey}\n`);
        }
    } finally {
        if (rl) rl.close();
    }
}

main().catch((err) => {
    console.error('\n[ERREUR]', err.message);
    process.exit(1);
});
