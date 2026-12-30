#!/usr/bin/env node
// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const { performance } = require('perf_hooks');
const { Worker, isMainThread, workerData } = require('worker_threads');

const CYCLE_MS = 1000;
const STATE_PAUSED = 0;
const STATE_STOP = 1;

function parseBoundedInt(raw, fallback, min, max) {
    const parsed = parseInt(String(raw ?? ''), 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

function isLauncherConnected(procDir = '/proc') {
    const myPid = String(process.pid);
    let entries;
    try {
        entries = fs.readdirSync(procDir);
    } catch (_) {
        return false;
    }

    for (const entry of entries) {
        if (!/^\d+$/.test(entry) || entry === myPid) continue;
        try {
            const cmd = fs.readFileSync(`${procDir}/${entry}/cmdline`);
            if (cmd.includes('kore_sftp') || cmd.includes('internal-sftp')) {
                return true;
            }
        } catch (_) {
            // Processus terminé entre readdir et readFile
        }
    }
    return false;
}

if (!isMainThread) {
    const { sab, targetLoad } = workerData;
    const state = new Int32Array(sab);
    let data = Buffer.from('kore-keepalive'.repeat(256));

    while (Atomics.load(state, STATE_STOP) === 0) {
        if (Atomics.load(state, STATE_PAUSED) === 1) {
            Atomics.wait(state, STATE_PAUSED, 1, 500);
            continue;
        }

        const workEnd = performance.now() + CYCLE_MS * targetLoad;
        while (
            Atomics.load(state, STATE_STOP) === 0 &&
            Atomics.load(state, STATE_PAUSED) === 0 &&
            performance.now() < workEnd
        ) {
            data = crypto.createHash('sha256').update(data).digest();
        }

        const sleepMs = Math.max(0, Math.round(CYCLE_MS * (1 - targetLoad)));
        if (sleepMs > 0 && Atomics.load(state, STATE_STOP) === 0) {
            Atomics.wait(state, STATE_STOP, 0, sleepMs);
        }
    }
    process.exit(0);
}

function startKeepalive() {
    const loadPct = parseBoundedInt(process.env.KORE_KEEPALIVE_LOAD, 30, 5, 80);
    const targetLoad = loadPct / 100;
    const intervalMs = parseBoundedInt(process.env.KORE_KEEPALIVE_INTERVAL_MS, 2000, 500, 30000);
    const procDir = process.env.KORE_KEEPALIVE_PROC_DIR || '/proc';

    const cpuCount = typeof os.availableParallelism === 'function'
        ? os.availableParallelism()
        : (os.cpus().length || 1);
    const numWorkers = parseBoundedInt(process.env.KORE_KEEPALIVE_WORKERS, Math.max(1, cpuCount), 1, 64);

    const sab = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 2);
    const state = new Int32Array(sab);
    const workers = [];

    for (let i = 0; i < numWorkers; i++) {
        const w = new Worker(__filename, { workerData: { sab, targetLoad } });
        w.on('error', (err) => {
            console.error('[Keepalive] Erreur worker:', err.message);
        });
        workers.push(w);
    }

    let lastPaused = null;
    const checkSessions = () => {
        if (Atomics.load(state, STATE_STOP) !== 0) return;
        const paused = isLauncherConnected(procDir) ? 1 : 0;
        if (paused !== lastPaused) {
            Atomics.store(state, STATE_PAUSED, paused);
            Atomics.notify(state, STATE_PAUSED);
            lastPaused = paused;
        }
    };

    checkSessions();
    const timer = setInterval(checkSessions, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();

    let stopping = false;
    const shutdown = () => {
        if (stopping) return;
        stopping = true;
        clearInterval(timer);
        Atomics.store(state, STATE_STOP, 1);
        Atomics.notify(state, STATE_STOP);
        Atomics.notify(state, STATE_PAUSED);

        Promise.allSettled(workers.map((w) => w.terminate())).finally(() => {
            process.exit(0);
        });
    };

    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);

    // Garde la boucle principale active jusqu'à SIGTERM/SIGINT
    const keepRef = setInterval(() => {}, 60000);
    process.on('exit', () => clearInterval(keepRef));
}

if (require.main === module) {
    startKeepalive();
}

module.exports = { isLauncherConnected, parseBoundedInt };
