// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const nbt = require('prismarine-nbt');

const { installMockElectron, setUserDataDir } = require('./helpers/mockElectron');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-nbt-test-'));
installMockElectron(tempRoot);

const { updateServersDat } = require('../src/main/serversDat');

test('updateServersDat writes valid Minecraft NBT entry and clears without duplicates', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-nbt-case-'));
    setUserDataDir(dir);
    try {
        updateServersDat('TestPack', '127.0.0.1:42424');
        const serversDatPath = path.join(dir, 'modpacks', 'TestPack', 'minecraft', 'servers.dat');
        assert.ok(fs.existsSync(serversDatPath));

        const { parsed } = await nbt.parse(fs.readFileSync(serversDatPath));
        const list = parsed.value.servers.value.value;
        assert.equal(list.length, 1);
        assert.equal(list[0].name.value, 'Serveur KORE');
        assert.equal(list[0].ip.value, '127.0.0.1:42424');

        // Overwrite with new address -> still exactly 1 entry (no duplicates)
        updateServersDat('TestPack', '127.0.0.1:55555');
        const second = await nbt.parse(fs.readFileSync(serversDatPath));
        const list2 = second.parsed.value.servers.value.value;
        assert.equal(list2.length, 1);
        assert.equal(list2[0].ip.value, '127.0.0.1:55555');

        // Clear address -> empty list
        updateServersDat('TestPack', null);
        const third = await nbt.parse(fs.readFileSync(serversDatPath));
        const list3 = third.parsed.value.servers.value.value;
        assert.equal(list3.length, 0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
});
