// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { utils: sshUtils } = require('ssh2');

const security = require('../src/security');

function makeTempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'kore-sec-test-'));
}

function generateTestKeyPair(opts = {}) {
    return sshUtils.generateKeyPairSync('ed25519', { comment: 'kore-unit-test', ...opts });
}

test('normalizeConfig & validateConfig accept valid Ed25519 key and reject missing/password-only configs', () => {
    const pair = generateTestKeyPair();

    assert.throws(() => security.validateConfig({}), /Champs de configuration manquants/);
    assert.throws(() => security.validateConfig({
        host: '127.0.0.1',
        port: 2222,
        username: 'kore_sftp',
        remoteRoot: '/serveur',
        password: 'secret'
    }), /mot de passe n'est plus autorisée/i);

    const validated = security.validateConfig({
        host: '  example.test  ',
        port: '2222',
        username: 'kore_sftp',
        remoteRoot: '/serveur',
        privateKey: pair.private
    });

    assert.equal(validated.host, 'example.test');
    assert.equal(validated.port, 2222);
    assert.ok(validated.privateKey.endsWith('\n'));
    assert.equal(validated.password, undefined);
});

test('validateConfig enforces passphrase on encrypted Ed25519 private keys', () => {
    const encryptedPair = generateTestKeyPair({
        passphrase: 'StrongKeyPassphrase!',
        cipher: 'aes256-ctr'
    });
    const base = {
        host: 'enc.kore.test',
        port: 2222,
        username: 'kore_sftp',
        remoteRoot: '/serveur',
        privateKey: encryptedPair.private
    };

    assert.throws(() => security.validateConfig(base), /passphrase/i);
    assert.throws(() => security.validateConfig({ ...base, passphrase: 'wrong' }), /passphrase/i);

    const valid = security.validateConfig({ ...base, passphrase: 'StrongKeyPassphrase!' });
    assert.equal(valid.passphrase, 'StrongKeyPassphrase!');
});

test('sealConfigBundle / unsealConfigBundle round-trip without and with activation code + tamper detection', () => {
    const pair = generateTestKeyPair();
    const baseCfg = {
        host: 'srv.kore.test',
        port: 2222,
        username: 'kore_sftp',
        remoteRoot: '/serveur',
        privateKey: pair.private
    };

    const autoSealed = security.sealConfigBundle(baseCfg, '');
    assert.equal(autoSealed.koreSealed, true);
    assert.equal(autoSealed.requiresCode, false);
    const autoOpened = security.unsealConfigBundle(autoSealed, '');
    assert.equal(autoOpened.host, 'srv.kore.test');
    assert.equal(autoOpened.privateKey, security.normalizeConfig(baseCfg).privateKey);

    const codeSealed = security.sealConfigBundle(baseCfg, 'MonCode42!');
    assert.equal(codeSealed.requiresCode, true);

    assert.throws(
        () => security.unsealConfigBundle(codeSealed, ''),
        (err) => err.code === 'ACTIVATION_CODE_REQUIRED'
    );
    assert.throws(
        () => security.unsealConfigBundle(codeSealed, 'MauvaisCode'),
        (err) => err.code === 'INVALID_ACTIVATION_CODE'
    );

    const codeOpened = security.parseImportedConfig(JSON.stringify(codeSealed), 'MonCode42!');
    assert.equal(codeOpened.wasSealed, true);
    assert.equal(codeOpened.requiresCode, true);
    assert.equal(codeOpened.config.username, 'kore_sftp');

    const tampered = { ...autoSealed };
    const buf = Buffer.from(tampered.payload, 'base64');
    buf[0] = buf[0] ^ 0xff;
    tampered.payload = buf.toString('base64');
    assert.throws(
        () => security.unsealConfigBundle(tampered, ''),
        (err) => err.code === 'UNSEAL_FAILED'
    );
});

test('custom KORE_SEAL_SECRET isolates sealed bundles from the default domain key', () => {
    const prevSecret = process.env.KORE_SEAL_SECRET;
    try {
        const pair = generateTestKeyPair();
        const cfg = {
            host: 'secret.kore.test',
            port: 2222,
            username: 'kore_sftp',
            remoteRoot: '/serveur',
            privateKey: pair.private
        };

        process.env.KORE_SEAL_SECRET = 'custom-domain-secret-at-least-16-chars';
        const sealed = security.sealConfigBundle(cfg, '');

        delete process.env.KORE_SEAL_SECRET;
        assert.throws(
            () => security.unsealConfigBundle(sealed, ''),
            (err) => err.code === 'UNSEAL_FAILED'
        );

        process.env.KORE_SEAL_SECRET = 'custom-domain-secret-at-least-16-chars';
        const opened = security.unsealConfigBundle(sealed, '');
        assert.equal(opened.host, 'secret.kore.test');
    } finally {
        if (prevSecret === undefined) delete process.env.KORE_SEAL_SECRET;
        else process.env.KORE_SEAL_SECRET = prevSecret;
    }
});

test('docker/seal-kore.js produces a bundle compatible with src/security/index.js', () => {
    const dir = makeTempDir();
    try {
        const pair = generateTestKeyPair();
        const keyFile = path.join(dir, 'id_ed25519');
        const outFile = path.join(dir, 'kore-config.kore');
        fs.writeFileSync(keyFile, pair.private, 'utf8');

        const dockerSealScript = path.resolve(__dirname, '..', 'docker', 'seal-kore.js');
        execFileSync(process.execPath, [
            dockerSealScript,
            '--host', 'docker.kore.test',
            '--port', '2222',
            '--username', 'kore_sftp',
            '--remote-root', '/serveur',
            '--key-file', keyFile,
            '--code', 'DockerSecret',
            '--out', outFile
        ]);

        const rawBundle = fs.readFileSync(outFile, 'utf8');
        const parsed = security.parseImportedConfig(rawBundle, 'DockerSecret');
        assert.equal(parsed.wasSealed, true);
        assert.equal(parsed.requiresCode, true);
        assert.equal(parsed.config.host, 'docker.kore.test');
        assert.equal(parsed.config.port, 2222);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('scripts/seal-config.js --generate-key produces valid .pub and .kore files', () => {
    const dir = makeTempDir();
    try {
        const cliScript = path.resolve(__dirname, '..', 'scripts', 'seal-config.js');
        const pubOut = path.join(dir, 'kore_ed25519.pub');
        const koreOut = path.join(dir, 'cli-config.kore');

        execFileSync(process.execPath, [
            cliScript,
            '--host', 'cli.kore.test',
            '--port', '2222',
            '--username', 'kore_sftp',
            '--remote-root', '/serveur',
            '--generate-key',
            '--pub-out', pubOut,
            '--code', 'CliSecret99',
            '--out', koreOut
        ]);

        assert.ok(fs.existsSync(pubOut));
        assert.ok(fs.readFileSync(pubOut, 'utf8').startsWith('ssh-ed25519 '));
        assert.ok(fs.existsSync(koreOut));

        const opened = security.parseImportedConfig(fs.readFileSync(koreOut, 'utf8'), 'CliSecret99');
        assert.equal(opened.wasSealed, true);
        assert.equal(opened.requiresCode, true);
        assert.equal(opened.config.host, 'cli.kore.test');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('saveConfig / loadConfig / getPublicConfig / purgeLegacyPasswordConfig / shredAndDeleteFile', () => {
    const dir = makeTempDir();
    try {
        const pair = generateTestKeyPair();
        const cfg = {
            host: 'my-secret-server.example',
            port: 2222,
            username: 'kore_sftp',
            remoteRoot: '/serveur',
            privateKey: pair.private,
            passphrase: ''
        };

        assert.equal(security.saveConfig(cfg, dir), true);
        const rawDisk = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
        assert.equal(rawDisk.includes('OPENSSH PRIVATE KEY'), false);
        assert.equal(rawDisk.includes('my-secret-server.example'), false);

        const loaded = security.loadConfig(dir);
        assert.equal(loaded.host, 'my-secret-server.example');
        assert.equal(loaded.username, 'kore_sftp');

        const pub = security.getPublicConfig(loaded);
        assert.equal(pub.authMethod, 'ssh-key');
        assert.equal(pub.hasPrivateKey, true);
        assert.equal(pub.privateKey, undefined);
        assert.equal(pub.passphrase, undefined);
        assert.equal(pub.hostMasked.includes('***'), true);
        assert.equal(pub.hostMasked.includes('secret'), false);

        // shredAndDeleteFile removes existing file and returns false for missing file
        const secretFile = path.join(dir, 'temp-secret.txt');
        fs.writeFileSync(secretFile, 'super-sensitive-token');
        assert.equal(security.shredAndDeleteFile(secretFile), true);
        assert.equal(fs.existsSync(secretFile), false);
        assert.equal(security.shredAndDeleteFile(secretFile), false);

        // Legacy v1 config must be purged automatically
        fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ host: 'old', password: 'pw' }));
        fs.writeFileSync(path.join(dir, 'master.key'), 'oldkey');
        const purgeRes = security.purgeLegacyPasswordConfig(dir);
        assert.equal(purgeRes.purged, true);
        assert.equal(fs.existsSync(path.join(dir, 'config.json')), false);
        assert.equal(fs.existsSync(path.join(dir, 'master.key')), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
