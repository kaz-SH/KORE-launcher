// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
    formatSize,
    hashFileMd5,
    computeDirectoryChecksums,
    diffChecksums
} = require('../src/sftp/checksums');

function makeTempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'kore-chk-test-'));
}

test('formatSize formats bytes cleanly', () => {
    assert.equal(formatSize(0), '0 B');
    assert.equal(formatSize(512), '512 B');
    assert.equal(formatSize(1024), '1 KB');
    assert.equal(formatSize(1024 * 1024 * 2.5), '2.5 MB');
});

test('hashFileMd5 matches crypto md5 digest', async () => {
    const dir = makeTempDir();
    try {
        const filePath = path.join(dir, 'mod.jar');
        const content = Buffer.from('kore-mod-payload-test');
        fs.writeFileSync(filePath, content);

        const expected = crypto.createHash('md5').update(content).digest('hex');
        const res = await hashFileMd5(filePath);
        assert.equal(res.hash, expected);
        assert.equal(res.size, content.length);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('computeDirectoryChecksums ignores metadata/lock files, uses cache, and invalidates on change', async () => {
    const dir = makeTempDir();
    const cacheDir = makeTempDir();
    try {
        fs.mkdirSync(path.join(dir, 'mods'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'mods', 'a.jar'), 'alpha');
        fs.writeFileSync(path.join(dir, 'server.properties'), 'pvp=true');
        fs.writeFileSync(path.join(dir, 'checksums.json'), '{}');
        fs.writeFileSync(path.join(dir, 'version_manifest.json'), '{}');
        fs.writeFileSync(path.join(dir, 'session.lock'), 'lock');
        fs.writeFileSync(path.join(dir, 'world.lck'), 'lock');

        const cachePath = path.join(cacheDir, 'cache.json');

        // First pass: hashes both valid files
        const run1 = await computeDirectoryChecksums(dir, { cachePath });
        assert.equal(run1.totalFiles, 2);
        assert.equal(run1.hashedCount, 2);
        assert.equal(run1.cacheHits, 0);
        assert.ok(run1.checksums['mods/a.jar']);
        assert.ok(run1.checksums['server.properties']);
        assert.equal(run1.checksums['checksums.json'], undefined);
        assert.equal(run1.checksums['session.lock'], undefined);
        assert.equal(run1.checksums['world.lck'], undefined);

        // Second pass: full cache hit
        const run2 = await computeDirectoryChecksums(dir, { cachePath });
        assert.equal(run2.cacheHits, 2);
        assert.equal(run2.hashedCount, 0);
        assert.deepEqual(run2.checksums, run1.checksums);

        // Modify one file (change content & size)
        fs.writeFileSync(path.join(dir, 'mods', 'a.jar'), 'alpha-modified-longer');
        const run3 = await computeDirectoryChecksums(dir, { cachePath });
        assert.equal(run3.cacheHits, 1);
        assert.equal(run3.hashedCount, 1);
        assert.notEqual(run3.checksums['mods/a.jar'].hash, run1.checksums['mods/a.jar'].hash);
        assert.equal(run3.checksums['server.properties'].hash, run1.checksums['server.properties'].hash);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(cacheDir, { recursive: true, force: true });
    }
});

test('diffChecksums identifies toAdd, toUpdate, unchanged, and toDelete', () => {
    const localMap = {
        'same.jar': { hash: 'aaa', size: 10 },
        'changed.jar': { hash: 'bbb2', size: 22 },
        'added.jar': { hash: 'ccc', size: 30 }
    };
    const remoteMap = {
        'same.jar': { hash: 'aaa', size: 10 },
        'changed.jar': { hash: 'bbb1', size: 20 },
        'removed.jar': { hash: 'ddd', size: 40 }
    };

    const diff = diffChecksums(localMap, remoteMap);
    assert.deepEqual(diff.toAdd.map((f) => f.relPath), ['added.jar']);
    assert.deepEqual(diff.toUpdate.map((f) => f.relPath), ['changed.jar']);
    assert.deepEqual(diff.unchanged.map((f) => f.relPath), ['same.jar']);
    assert.deepEqual(diff.toDelete, ['removed.jar']);
});
