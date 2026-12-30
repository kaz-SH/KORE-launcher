// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseBoundedInt, isLauncherConnected } = require('../docker/keepalive');

test('parseBoundedInt clamps values and falls back on invalid inputs', () => {
    assert.equal(parseBoundedInt('30', 10, 5, 80), 30);
    assert.equal(parseBoundedInt('1', 10, 5, 80), 5);
    assert.equal(parseBoundedInt('200', 10, 5, 80), 80);
    assert.equal(parseBoundedInt('abc', 25, 5, 80), 25);
    assert.equal(parseBoundedInt(undefined, 25, 5, 80), 25);
});

test('isLauncherConnected detects active internal-sftp / kore_sftp sessions in fake /proc', () => {
    const fakeProc = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-proc-test-'));
    try {
        // Only unrelated processes
        fs.mkdirSync(path.join(fakeProc, '100'));
        fs.writeFileSync(path.join(fakeProc, '100', 'cmdline'), '/usr/sbin/sshd\0-D\0');
        assert.equal(isLauncherConnected(fakeProc), false);

        // Add active SFTP session
        fs.mkdirSync(path.join(fakeProc, '200'));
        fs.writeFileSync(path.join(fakeProc, '200', 'cmdline'), 'sshd: kore_sftp@notty\0');
        assert.equal(isLauncherConnected(fakeProc), true);

        // Verify missing dir returns false safely
        assert.equal(isLauncherConnected(path.join(fakeProc, 'does-not-exist')), false);
    } finally {
        fs.rmSync(fakeProc, { recursive: true, force: true });
    }
});
