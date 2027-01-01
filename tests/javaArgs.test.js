// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { installMockElectron, setUserDataDir } = require('./helpers/mockElectron');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-java-test-'));
installMockElectron(tempRoot);

const shsp = require('../src/sftp/ShspManager');
const { ensureEula, updateUserJvmArgs, downloadFile } = require('../src/main/java');

test('ensureEula creates eula=true when missing and preserves existing content', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-eula-'));
    setUserDataDir(dir);
    shsp.setModpack('PackEula');
    try {
        const mcDir = shsp.getLocalMinecraftPath('PackEula');
        const eulaPath = path.join(mcDir, 'eula.txt');

        ensureEula();
        assert.equal(fs.readFileSync(eulaPath, 'utf8'), 'eula=true\n');

        fs.writeFileSync(eulaPath, '# custom\neula=false\n', 'utf8');
        ensureEula();
        assert.equal(fs.readFileSync(eulaPath, 'utf8'), '# custom\neula=false\n');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('updateUserJvmArgs replaces old Xms/Xmx cleanly while preserving other flags', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-jvm-'));
    setUserDataDir(dir);
    shsp.setModpack('PackJvm');
    try {
        const mcDir = shsp.getLocalMinecraftPath('PackJvm');
        fs.mkdirSync(mcDir, { recursive: true });
        const argsPath = path.join(mcDir, 'user_jvm_args.txt');
        fs.writeFileSync(argsPath, '# JVM settings\n-Xms2G\n-Xmx4G\n-XX:+UseG1GC\n', 'utf8');

        updateUserJvmArgs('8g');
        const content = fs.readFileSync(argsPath, 'utf8');
        assert.ok(content.includes('# JVM settings'));
        assert.ok(content.includes('-XX:+UseG1GC'));
        assert.equal((content.match(/-Xms\S+/g) || []).length, 1);
        assert.equal((content.match(/-Xmx\S+/g) || []).length, 1);
        assert.ok(content.includes('-Xms8G'));
        assert.ok(content.includes('-Xmx8G'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('downloadFile handles 200 OK, 302 redirect, 404 error, and redirect loop limit', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-dl-'));
    const server = http.createServer((req, res) => {
        if (req.url === '/ok') {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('installer-bytes');
        } else if (req.url === '/redir') {
            res.writeHead(302, { Location: '/ok' });
            res.end();
        } else if (req.url === '/loop') {
            res.writeHead(302, { Location: '/loop' });
            res.end();
        } else {
            res.writeHead(404);
            res.end('missing');
        }
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
        const destOk = path.join(dir, 'ok.jar');
        await downloadFile(`${base}/ok`, destOk);
        assert.equal(fs.readFileSync(destOk, 'utf8'), 'installer-bytes');

        const destRedir = path.join(dir, 'redir.jar');
        await downloadFile(`${base}/redir`, destRedir);
        assert.equal(fs.readFileSync(destRedir, 'utf8'), 'installer-bytes');

        const dest404 = path.join(dir, 'missing.jar');
        await assert.rejects(() => downloadFile(`${base}/missing`, dest404), /HTTP 404/);
        assert.equal(fs.existsSync(dest404), false);

        const destLoop = path.join(dir, 'loop.jar');
        await assert.rejects(() => downloadFile(`${base}/loop`, destLoop), /Too many redirects/);
    } finally {
        await new Promise((resolve) => server.close(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
});
