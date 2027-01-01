// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const NetworkClient = require('../src/network/NetworkClient');

test('_hashTopic produces a deterministic 32-byte SHA-256 buffer', () => {
    const nc = new NetworkClient(() => {});
    const topic = 'kore-alpha-1234abcd';
    const hashed = nc._hashTopic(topic);
    const expected = crypto.createHash('sha256').update(topic).digest();

    assert.ok(Buffer.isBuffer(hashed));
    assert.equal(hashed.length, 32);
    assert.deepEqual(hashed, expected);
});

test('join rejects cleanly when neither P2P topic nor SSH relay is provided', async () => {
    const nc = new NetworkClient(() => {});
    await assert.rejects(() => nc.join(null, {}));
});

test('connectViaSshRelay validates remote port before attempting SSH connection', async () => {
    const nc = new NetworkClient(() => {});
    await assert.rejects(() => nc.connectViaSshRelay({}, 'bad'));
    await assert.rejects(() => nc.connectViaSshRelay({}, 0));
    await assert.rejects(() => nc.connectViaSshRelay({}, 70000));
});

test('stop() is idempotent and resets isStopping flag', async () => {
    const nc = new NetworkClient(() => {});
    await nc.stop();
    assert.equal(nc.isStopping, false);
    await nc.stop();
    assert.equal(nc.isStopping, false);
});
