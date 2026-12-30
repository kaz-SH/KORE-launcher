// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const { Auth } = require('msmc');
const shsp = require('../sftp/ShspManager');

const MAX_LIVE_LOG_LINES = 300;

const state = {
    mainWindow: null,
    hostNetworkClient: null,
    clientNetworkClient: null,
    currentJoinedAddress: null,
    isClientProcessing: false,
    isServerProcessing: false,
    isStoppingServer: false,
    isFinalizingServer: false,
    isProcessing: false,
    isAdminUnlocked: false,
    wasLegacyPasswordConfigPurged: false,
    authManager: new Auth('select_account'),
    userProfile: null,
    serverProcess: null,
    clientProcess: null,
    currentSaveID: 0,
    activeServerModpack: null,
    localServerLogLines: [],
    localServerLogDirty: false,
    isPublishingLiveLog: false,
    liveLogTimer: null,
    lastLockState: false,
    pendingUpdateFilename: null,
    isUploadingLauncherUpdate: false
};

function safeSend(channel, ...args) {
    const win = state.mainWindow;
    if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        try {
            win.webContents.send(channel, ...args);
        } catch (e) {
            console.error(`safeSend(${channel}) failed:`, e.message);
        }
    }
}

function writeServerCommand(cmd) {
    const proc = state.serverProcess;
    if (!proc || proc.killed || !proc.stdin || proc.stdin.destroyed || !proc.stdin.writable) {
        return false;
    }
    try {
        proc.stdin.write(cmd + '\n');
        return true;
    } catch (e) {
        console.error('writeServerCommand failed:', e.message);
        return false;
    }
}

function log(message) {
    safeSend('log', message);
    console.log(message);
}

function appendLocalServerLog(rawChunk) {
    if (rawChunk === undefined || rawChunk === null) return;
    const parts = String(rawChunk).split(/\r?\n/);
    let added = false;
    for (const part of parts) {
        if (!part) continue;
        state.localServerLogLines.push(part);
        added = true;
    }
    if (state.localServerLogLines.length > MAX_LIVE_LOG_LINES) {
        state.localServerLogLines = state.localServerLogLines.slice(state.localServerLogLines.length - MAX_LIVE_LOG_LINES);
    }
    if (added) state.localServerLogDirty = true;
}

function stopLiveLogPublisher() {
    if (state.liveLogTimer) {
        clearInterval(state.liveLogTimer);
        state.liveLogTimer = null;
    }
    state.isPublishingLiveLog = false;
}

function startLiveLogPublisher(modpackName) {
    stopLiveLogPublisher();
    if (!modpackName) return;
    state.liveLogTimer = setInterval(async () => {
        if (!state.serverProcess || state.activeServerModpack !== modpackName) {
            stopLiveLogPublisher();
            return;
        }
        if (!state.localServerLogDirty || state.isPublishingLiveLog) return;
        state.localServerLogDirty = false;
        state.isPublishingLiveLog = true;
        try {
            await shsp.ensureConnection();
            await shsp.publishLiveServerLog(modpackName, state.localServerLogLines.join('\n'));
        } catch (_) {
            state.localServerLogDirty = true;
        } finally {
            state.isPublishingLiveLog = false;
        }
    }, 3000);
}

function serverLog(message) {
    appendLocalServerLog(message);
    safeSend('server-log', message);
}

module.exports = {
    state,
    safeSend,
    writeServerCommand,
    log,
    serverLog,
    appendLocalServerLog,
    startLiveLogPublisher,
    stopLiveLogPublisher
};
