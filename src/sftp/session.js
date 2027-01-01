// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const i18n = require('../i18n');

const sessionMethods = {
    // --- MAINTENANCE LOGIC ---

    async checkMaintenanceMode() {
        if (!(await this.ensureMonitor())) return { active: false };
        try {
            const maintenancePath = this.remoteRoot + '/maintenance.txt';
            if (await this.monitorSftp.exists(maintenancePath)) {
                const temp = path.join(app.getPath('userData'), 'temp_maintenance.txt');
                await this.monitorSftp.get(maintenancePath, temp);
                const content = fs.readFileSync(temp, 'utf8').trim();
                fs.unlinkSync(temp);
                return { active: true, time: content };
            }
            return { active: false };
        } catch (err) {
            console.error('Check Maintenance Error:', err);
            return { active: false };
        }
    },

    async setMaintenanceMode(active, time = "") {
        await this.ensureMain();
        const maintenancePath = this.remoteRoot + '/maintenance.txt';
        try {
            if (active) {
                const content = time.trim() || "";
                await this.mainSftp.put(Buffer.from(content), maintenancePath);
            } else {
                if (await this.mainSftp.exists(maintenancePath)) {
                    await this.mainSftp.delete(maintenancePath);
                }
            }
        } catch (err) {
            console.error('Set Maintenance Error:', err);
            throw err;
        }
    },

    // --- FORCE REVERSE SSH RELAY LOGIC ---

    async checkForceSshRelay() {
        try {
            await this.ensureMain();
            const flagPath = this.remoteRoot + '/force_ssh_relay.txt';
            return Boolean(await this.mainSftp.exists(flagPath));
        } catch (err) {
            console.error('Check Force SSH Relay Error:', err);
            return false;
        }
    },

    async setForceSshRelay(active) {
        await this.ensureMain();
        const flagPath = this.remoteRoot + '/force_ssh_relay.txt';
        try {
            if (active) {
                await this.mainSftp.put(Buffer.from('1'), flagPath);
            } else {
                if (await this.mainSftp.exists(flagPath)) {
                    await this.mainSftp.delete(flagPath);
                }
            }
        } catch (err) {
            console.error('Set Force SSH Relay Error:', err);
            throw err;
        }
    },

    // --- LOCKING LOGIC ---

    async checkLock() {
        if (!(await this.ensureMonitor())) {
            throw new Error(i18n.t('errors.monitorFailed'));
        }
        try {
            if (!this.currentModpack) {
                await this.monitorSftp.cwd();
                return false;
            }
            const lockPath = this.modpackRoot + '/start.txt';
            return await this.monitorSftp.exists(lockPath);
        } catch (err) {
            this.isMonitorConnected = false;
            console.error('Check Lock Error:', err);
            throw err;
        }
    },

    async publishP2PCode(modpackName, code) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const codePath = root + '/p2p.txt';
        await this.mainSftp.put(Buffer.from(code), codePath);
    },

    async deleteP2PCode(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const codePath = root + '/p2p.txt';
        try {
            if (await this.mainSftp.exists(codePath)) {
                await this.mainSftp.delete(codePath);
            }
        } catch (e) {
            console.error('Erreur suppression p2p.txt:', e);
        }
    },

    async checkP2PCode(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const codePath = root + '/p2p.txt';
        try {
            if (await this.mainSftp.exists(codePath)) {
                const buffer = await this.mainSftp.get(codePath);
                return buffer.toString('utf8').trim();
            }
        } catch (e) {
            console.error('Erreur lecture p2p.txt:', e);
        }
        return null;
    },

    async publishSshTunnelPort(modpackName, port) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const portPath = root + '/ssh_tunnel.txt';
        await this.mainSftp.put(Buffer.from(String(port)), portPath);
    },

    async deleteSshTunnelPort(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const portPath = root + '/ssh_tunnel.txt';
        try {
            if (await this.mainSftp.exists(portPath)) {
                await this.mainSftp.delete(portPath);
            }
        } catch (e) {
            console.error('Erreur suppression ssh_tunnel.txt:', e);
        }
    },

    async checkSshTunnelPort(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const portPath = root + '/ssh_tunnel.txt';
        try {
            if (await this.mainSftp.exists(portPath)) {
                const buffer = await this.mainSftp.get(portPath);
                const rawPort = buffer.toString('utf8').trim();
                const parsed = parseInt(rawPort, 10);
                if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
                    return parsed;
                }
            }
        } catch (e) {
            console.error('Erreur lecture ssh_tunnel.txt:', e);
        }
        return null;
    },

    async createLock() {
        await this.ensureMain();
        const lockPath = this.modpackRoot + '/start.txt';
        if (!(await this.mainSftp.exists(this.modpackRoot))) {
            throw new Error(i18n.t('modpack.notFoundRemote', { name: this.currentModpack }));
        }
        const exists = await this.mainSftp.exists(lockPath);
        if (exists) {
            throw new Error(i18n.t('errors.lockExists'));
        }
        await this.mainSftp.put(Buffer.from("VERROU LAUNCHER"), lockPath);
        fs.writeFileSync(path.join(app.getPath('userData'), 'start.txt'), "VERROU LAUNCHER");
    },

    async deleteLock(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const lockPath = root + '/start.txt';
        try {
            await this.mainSftp.delete(lockPath);
        } catch (e) {
            console.log('Remote lock not found or already deleted');
        }
        const localLock = path.join(app.getPath('userData'), 'start.txt');
        if (fs.existsSync(localLock)) {
            fs.unlinkSync(localLock);
        }
    },

    async forceUnlockModpack(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const candidates = ['start.txt', 'p2p.txt', 'ssh_tunnel.txt', 'live_console.log'];
        const removedFiles = [];
        let hadLock = false;

        for (const filename of candidates) {
            const remotePath = `${root}/${filename}`;
            if (await this.mainSftp.exists(remotePath)) {
                await this.mainSftp.delete(remotePath);
                removedFiles.push(filename);
                if (filename === 'start.txt') hadLock = true;
            }
        }

        const localLock = path.join(app.getPath('userData'), 'start.txt');
        if (fs.existsSync(localLock)) {
            try { fs.unlinkSync(localLock); } catch (_) {}
        }

        return { hadLock, removedFiles };
    },

    // --- REMOTE COMMANDS ---

    async checkRemoteCommand(modpackName = null) {
        if (!(await this.ensureMonitor())) return null;
        const cmdPath = this.getModpackRoot(modpackName) + '/cmd_remote.txt';
        try {
            if (await this.monitorSftp.exists(cmdPath)) {
                const temp = path.join(app.getPath('userData'), 'temp_cmd.txt');
                await this.monitorSftp.get(cmdPath, temp);
                const cmd = fs.readFileSync(temp, 'utf8').trim();
                fs.unlinkSync(temp);
                await this.monitorSftp.delete(cmdPath);
                return cmd;
            }
        } catch (e) { /* ignore */ }
        return null;
    },

    async sendRemoteCommand(cmd) {
        await this.ensureMain();
        const cmdPath = this.modpackRoot + '/cmd_remote.txt';
        await this.mainSftp.put(Buffer.from(cmd), cmdPath);
    },

    async publishLiveServerLog(modpackName, content) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const logPath = `${root}/live_console.log`;
        const maxBytes = 32768;
        let buf = Buffer.from(String(content ?? ''), 'utf8');
        if (buf.length > maxBytes) {
            buf = buf.subarray(buf.length - maxBytes);
        }
        await this.mainSftp.put(buf, logPath);
    },

    async deleteLiveServerLog(modpackName) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const logPath = `${root}/live_console.log`;
        try {
            if (await this.mainSftp.exists(logPath)) {
                await this.mainSftp.delete(logPath);
            }
        } catch (e) {
            console.warn('Erreur suppression live_console.log:', e.message);
        }
    },

    async readLiveServerLog(modpackName = null) {
        await this.ensureMain();
        const root = this.getModpackRoot(modpackName);
        const logPath = `${root}/live_console.log`;
        if (await this.mainSftp.exists(logPath)) {
            const buf = await this.mainSftp.get(logPath);
            return { status: 'remote-host', content: buf.toString('utf8') };
        }
        if (await this.mainSftp.exists(`${root}/start.txt`)) {
            return { status: 'remote-no-logs', content: '' };
        }
        return { status: 'offline', content: '' };
    }
};

module.exports = { sessionMethods };
