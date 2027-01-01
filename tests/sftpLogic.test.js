// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { installMockElectron, setUserDataDir } = require('./helpers/mockElectron');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-sftp-test-'));
installMockElectron(tempRoot);

const { ShspManager } = require('../src/sftp/ShspManager');

function createMockSftp(initialFiles = {}, initialDirs = []) {
    const files = new Map();
    const dirs = new Set(initialDirs);
    const ops = [];

    for (const [p, v] of Object.entries(initialFiles)) {
        files.set(p, Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8'));
    }

    const client = {
        files,
        dirs,
        ops,
        async cwd() { return '/'; },
        async end() {},
        async exists(p) {
            if (dirs.has(p)) return 'd';
            if (files.has(p)) return '-';
            return false;
        },
        async get(p, dest) {
            ops.push({ op: 'get', path: p });
            if (!files.has(p)) throw new Error(`ENOENT: ${p}`);
            const buf = files.get(p);
            if (dest) {
                fs.writeFileSync(dest, buf);
                return dest;
            }
            return buf;
        },
        async put(src, dest) {
            ops.push({ op: 'put', path: dest });
            const buf = Buffer.isBuffer(src) ? src : fs.readFileSync(src);
            files.set(dest, buf);
        },
        async delete(p) {
            ops.push({ op: 'delete', path: p });
            files.delete(p);
        },
        async rmdir(p) {
            ops.push({ op: 'rmdir', path: p });
            dirs.delete(p);
            for (const k of [...files.keys()]) {
                if (k.startsWith(p + '/')) files.delete(k);
            }
        },
        async list(dirPath) {
            const prefix = dirPath.endsWith('/') ? dirPath : dirPath + '/';
            const entries = new Map();
            for (const d of dirs) {
                if (d.startsWith(prefix)) {
                    const rest = d.slice(prefix.length);
                    if (rest && !rest.includes('/')) {
                        entries.set(rest, { name: rest, type: 'd', size: 0, modifyTime: 1000 });
                    }
                }
            }
            for (const [f, buf] of files.entries()) {
                if (f.startsWith(prefix)) {
                    const rest = f.slice(prefix.length);
                    if (rest && !rest.includes('/')) {
                        entries.set(rest, { name: rest, type: '-', size: buf.length, modifyTime: 1000 });
                    }
                }
            }
            return [...entries.values()];
        }
    };
    return client;
}

function makeManager(initialFiles = {}, initialDirs = []) {
    const mgr = new ShspManager();
    mgr._config = { remoteRoot: '/serveur' };
    mgr.currentModpack = 'Alpha';
    mgr.mainSftp = createMockSftp(initialFiles, initialDirs);
    mgr.monitorSftp = mgr.mainSftp;
    mgr.isMainConnected = true;
    mgr.isMonitorConnected = true;
    return mgr;
}

test('path traversal protection in getLocalModpackPath and deleteRemoteModpack', async () => {
    setUserDataDir(tempRoot);
    const mgr = makeManager({}, ['/serveur/modpacks/Alpha']);

    const safeLocal = mgr.getLocalModpackPath('../../etc');
    assert.equal(safeLocal, path.join(tempRoot, 'modpacks', 'etc'));

    await assert.rejects(() => mgr.deleteRemoteModpack('../evil'));
    await assert.rejects(() => mgr.deleteRemoteModpack('a/b'));
    await assert.rejects(() => mgr.deleteRemoteModpack('a\\b'));
    await assert.rejects(() => mgr.deleteRemoteModpack('..'));
    await assert.rejects(() => mgr.deleteRemoteModpack(''));
});

test('getRemoteVersion respects version_manifest.json rollback and falls back to max save', async () => {
    const mgr = makeManager(
        { '/serveur/modpacks/Alpha/version_manifest.json': JSON.stringify({ version: 2 }) },
        [
            '/serveur/modpacks/Alpha/saves',
            '/serveur/modpacks/Alpha/saves/sauvegarde1',
            '/serveur/modpacks/Alpha/saves/sauvegarde2',
            '/serveur/modpacks/Alpha/saves/sauvegarde5'
        ]
    );

    assert.equal(await mgr.getRemoteVersion(), 2);

    // Invalid manifest target -> falls back to highest existing save (5)
    mgr.mainSftp.files.set('/serveur/modpacks/Alpha/version_manifest.json', Buffer.from(JSON.stringify({ version: 99 })));
    assert.equal(await mgr.getRemoteVersion(), 5);

    // Missing saves directory -> 0
    const emptyMgr = makeManager({}, ['/serveur/modpacks/Alpha']);
    assert.equal(await emptyMgr.getRemoteVersion(), 0);
});

test('rollbackRemoteSave and deleteRemoteSave enforce ID validation, lock check, and active protection', async () => {
    const mgr = makeManager(
        { '/serveur/modpacks/Alpha/version_manifest.json': JSON.stringify({ version: 2 }) },
        [
            '/serveur/modpacks/Alpha/saves',
            '/serveur/modpacks/Alpha/saves/sauvegarde1',
            '/serveur/modpacks/Alpha/saves/sauvegarde2'
        ]
    );

    await assert.rejects(() => mgr.rollbackRemoteSave(0));
    await assert.rejects(() => mgr.rollbackRemoteSave(-3));
    await assert.rejects(() => mgr.rollbackRemoteSave('abc'));
    await assert.rejects(() => mgr.deleteRemoteSave('bad'));

    // Cannot delete active save
    await assert.rejects(() => mgr.deleteRemoteSave(2));

    // Lock active blocks rollback and delete
    mgr.mainSftp.files.set('/serveur/modpacks/Alpha/start.txt', Buffer.from('LOCK'));
    await assert.rejects(() => mgr.rollbackRemoteSave(1));
    await assert.rejects(() => mgr.deleteRemoteSave(1));

    // Once unlocked, rollback & delete work cleanly
    mgr.mainSftp.files.delete('/serveur/modpacks/Alpha/start.txt');
    const rb = await mgr.rollbackRemoteSave(1);
    assert.equal(rb.activeVersion, 1);
    assert.equal(await mgr.getRemoteVersion(), 1);

    const del = await mgr.deleteRemoteSave(2);
    assert.equal(del.deletedId, 2);
    assert.equal(mgr.mainSftp.dirs.has('/serveur/modpacks/Alpha/saves/sauvegarde2'), false);
});

test('saveServerProperties unlinks before put (hardlink safety) and updates checksums.json', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-props-'));
    setUserDataDir(dir);
    try {
        const mgr = makeManager(
            {
                '/serveur/modpacks/Alpha/version_manifest.json': JSON.stringify({ version: 1 }),
                '/serveur/modpacks/Alpha/saves/sauvegarde1/server.properties': 'pvp=true\n',
                '/serveur/modpacks/Alpha/saves/sauvegarde1/checksums.json': JSON.stringify({
                    'server.properties': { hash: 'old', size: 9 }
                })
            },
            [
                '/serveur/modpacks/Alpha/saves',
                '/serveur/modpacks/Alpha/saves/sauvegarde1'
            ]
        );

        const nextContent = 'pvp=false\nmotd=KORE\n';
        const res = await mgr.saveServerProperties(nextContent);
        assert.equal(res.saveVersion, 1);

        const propsOps = mgr.mainSftp.ops.filter((o) => o.path.endsWith('server.properties'));
        assert.deepEqual(propsOps.map((o) => o.op), ['delete', 'put']);

        const chk = JSON.parse(mgr.mainSftp.files.get('/serveur/modpacks/Alpha/saves/sauvegarde1/checksums.json').toString('utf8'));
        const expectedHash = crypto.createHash('md5').update(Buffer.from(nextContent, 'utf8')).digest('hex');
        assert.equal(chk['server.properties'].hash, expectedHash);
        assert.equal(chk['server.properties'].size, Buffer.byteLength(nextContent, 'utf8'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('checkUpdate & listLauncherUpdates sort semver versions and flag invalid filenames', async () => {
    const mgr = makeManager(
        {
            '/serveur/launcher_update/KORE-Setup-10.6.2.exe': 'a',
            '/serveur/launcher_update/KORE-Setup-10.10.0.exe': 'b',
            '/serveur/launcher_update/KORE-Setup-10.6.5.exe': 'c',
            '/serveur/launcher_update/random-tool.exe': 'd'
        },
        ['/serveur/launcher_update']
    );

    const latest = await mgr.checkUpdate();
    assert.deepEqual(latest, { version: '10.10.0', filename: 'KORE-Setup-10.10.0.exe' });

    const listRes = await mgr.listLauncherUpdates();
    assert.equal(listRes.latestVersion, '10.10.0');
    assert.deepEqual(
        listRes.files.map((f) => f.name),
        ['KORE-Setup-10.10.0.exe', 'KORE-Setup-10.6.5.exe', 'KORE-Setup-10.6.2.exe', 'random-tool.exe']
    );
    assert.equal(listRes.files[3].isValidFormat, false);
});

test('publishLiveServerLog truncates to 32KB keeping the tail of the log', async () => {
    const mgr = makeManager({}, ['/serveur/modpacks/Alpha']);
    const head = 'A'.repeat(40000);
    const tail = 'END_OF_LOG_MARKER';
    await mgr.publishLiveServerLog('Alpha', head + tail);

    const stored = mgr.mainSftp.files.get('/serveur/modpacks/Alpha/live_console.log');
    assert.equal(stored.length, 32768);
    assert.ok(stored.toString('utf8').endsWith(tail));
});

test('forceUnlockModpack removes only existing session files and reports hadLock', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-unlock-'));
    setUserDataDir(dir);
    try {
        const localLock = path.join(dir, 'start.txt');
        fs.writeFileSync(localLock, 'LOCK');

        const mgr = makeManager(
            {
                '/serveur/modpacks/Alpha/start.txt': 'LOCK',
                '/serveur/modpacks/Alpha/p2p.txt': 'topic-123',
                '/serveur/modpacks/Alpha/live_console.log': 'logs'
            },
            ['/serveur/modpacks/Alpha']
        );

        const res = await mgr.forceUnlockModpack('Alpha');
        assert.equal(res.hadLock, true);
        assert.deepEqual(res.removedFiles, ['start.txt', 'p2p.txt', 'live_console.log']);
        assert.equal(fs.existsSync(localLock), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
});
