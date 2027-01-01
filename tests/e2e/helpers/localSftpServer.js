// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Server, utils: sshUtils } = require('ssh2');

const { STATUS_CODE, flagsToString } = sshUtils.sftp;

function mapFsError(err) {
    if (!err) return STATUS_CODE.FAILURE;
    if (err.code === 'ENOENT') return STATUS_CODE.NO_SUCH_FILE;
    if (err.code === 'EACCES' || err.code === 'EPERM') return STATUS_CODE.PERMISSION_DENIED;
    return STATUS_CODE.FAILURE;
}

function statToAttrs(st) {
    return {
        mode: st.isDirectory() ? 0o040755 : 0o100644,
        uid: 0,
        gid: 0,
        size: st.size,
        atime: Math.floor(st.atimeMs / 1000),
        mtime: Math.floor(st.mtimeMs / 1000)
    };
}

function formatLongname(name, st) {
    const perms = st.isDirectory() ? 'drwxr-xr-x' : '-rw-r--r--';
    return `${perms} 1 kore kore ${st.size} Jan 01 00:00 ${name}`;
}

function startLocalSftpServer(rootDir, { username = 'kore_sftp' } = {}) {
    const rootAbs = path.resolve(rootDir);
    fs.mkdirSync(rootAbs, { recursive: true });

    const hostKeyPair = sshUtils.generateKeyPairSync('ed25519', { comment: 'kore-e2e-host' });
    const clientKeyPair = sshUtils.generateKeyPairSync('ed25519', { comment: 'kore-e2e-client' });
    const parsedClientPub = sshUtils.parseKey(clientKeyPair.public);
    if (parsedClientPub instanceof Error) {
        throw parsedClientPub;
    }

    const resolveSafe = (virtualPath) => {
        const raw = String(virtualPath || '/').replace(/\\/g, '/');
        const norm = path.posix.normalize(raw.startsWith('/') ? raw : `/${raw}`);
        const rel = norm.replace(/^\/+/, '');
        const abs = path.resolve(rootAbs, rel);
        if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
            const err = new Error('Accès hors racine SFTP refusé');
            err.code = 'EACCES';
            throw err;
        }
        return { norm, abs };
    };

    const clients = new Set();

    const server = new Server({ hostKeys: [hostKeyPair.private] }, (client) => {
        clients.add(client);
        client.on('error', () => {});
        client.on('close', () => {
            clients.delete(client);
        });

        client.on('authentication', (ctx) => {
            if (ctx.method !== 'publickey' || ctx.username !== username) {
                return ctx.reject(['publickey']);
            }
            const pubSSH = parsedClientPub.getPublicSSH();
            if (ctx.key.algo !== parsedClientPub.type || !ctx.key.data.equals(pubSSH)) {
                return ctx.reject(['publickey']);
            }
            if (ctx.signature && parsedClientPub.verify(ctx.blob, ctx.signature, ctx.hashAlgo) !== true) {
                return ctx.reject(['publickey']);
            }
            return ctx.accept();
        });

        client.on('ready', () => {
            client.on('session', (accept) => {
                const session = accept();
                session.on('sftp', (acceptSftp) => {
                    const sftp = acceptSftp();
                    let nextHandleId = 1;
                    const openFiles = new Map();
                    const openDirs = new Map();

                    const allocHandle = () => {
                        const buf = Buffer.alloc(4);
                        buf.writeUInt32BE(nextHandleId++, 0);
                        return buf;
                    };

                    const closeAllHandles = () => {
                        for (const fd of openFiles.values()) {
                            try { fs.closeSync(fd); } catch (_) {}
                        }
                        openFiles.clear();
                        openDirs.clear();
                    };

                    sftp.on('end', closeAllHandles);
                    sftp.on('close', closeAllHandles);
                    client.on('close', closeAllHandles);

                    sftp.on('REALPATH', (reqid, reqPath) => {
                        try {
                            const target = reqPath === '' || reqPath === '.' ? '/' : reqPath;
                            const { norm } = resolveSafe(target);
                            sftp.name(reqid, [{ filename: norm, longname: norm, attrs: {} }]);
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    const handleStat = (reqid, reqPath, isLstat) => {
                        try {
                            const { abs } = resolveSafe(reqPath);
                            const st = isLstat ? fs.lstatSync(abs) : fs.statSync(abs);
                            sftp.attrs(reqid, statToAttrs(st));
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    };

                    sftp.on('STAT', (reqid, reqPath) => handleStat(reqid, reqPath, false));
                    sftp.on('LSTAT', (reqid, reqPath) => handleStat(reqid, reqPath, true));

                    sftp.on('FSTAT', (reqid, handle) => {
                        const key = handle.toString('hex');
                        const fd = openFiles.get(key);
                        if (fd === undefined) {
                            return sftp.status(reqid, STATUS_CODE.FAILURE);
                        }
                        try {
                            const st = fs.fstatSync(fd);
                            sftp.attrs(reqid, statToAttrs(st));
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('OPENDIR', (reqid, reqPath) => {
                        try {
                            const { abs } = resolveSafe(reqPath);
                            const st = fs.statSync(abs);
                            if (!st.isDirectory()) {
                                return sftp.status(reqid, STATUS_CODE.FAILURE);
                            }
                            const handle = allocHandle();
                            openDirs.set(handle.toString('hex'), { abs, done: false });
                            sftp.handle(reqid, handle);
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('READDIR', (reqid, handle) => {
                        const entry = openDirs.get(handle.toString('hex'));
                        if (!entry) {
                            return sftp.status(reqid, STATUS_CODE.FAILURE);
                        }
                        if (entry.done) {
                            return sftp.status(reqid, STATUS_CODE.EOF);
                        }
                        try {
                            const names = fs.readdirSync(entry.abs);
                            const list = names.map((name) => {
                                const st = fs.statSync(path.join(entry.abs, name));
                                return {
                                    filename: name,
                                    longname: formatLongname(name, st),
                                    attrs: statToAttrs(st)
                                };
                            });
                            entry.done = true;
                            sftp.name(reqid, list);
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('OPEN', (reqid, reqPath, flags) => {
                        try {
                            const { abs } = resolveSafe(reqPath);
                            const modeStr = flagsToString(flags);
                            if (!modeStr) {
                                return sftp.status(reqid, STATUS_CODE.FAILURE);
                            }
                            const fd = fs.openSync(abs, modeStr, 0o644);
                            const handle = allocHandle();
                            openFiles.set(handle.toString('hex'), fd);
                            sftp.handle(reqid, handle);
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('READ', (reqid, handle, offset, length) => {
                        const fd = openFiles.get(handle.toString('hex'));
                        if (fd === undefined) {
                            return sftp.status(reqid, STATUS_CODE.FAILURE);
                        }
                        try {
                            const buf = Buffer.allocUnsafe(length);
                            const bytesRead = fs.readSync(fd, buf, 0, length, offset);
                            if (bytesRead === 0) {
                                return sftp.status(reqid, STATUS_CODE.EOF);
                            }
                            sftp.data(reqid, buf.subarray(0, bytesRead));
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('WRITE', (reqid, handle, offset, data) => {
                        const fd = openFiles.get(handle.toString('hex'));
                        if (fd === undefined) {
                            return sftp.status(reqid, STATUS_CODE.FAILURE);
                        }
                        try {
                            fs.writeSync(fd, data, 0, data.length, offset);
                            sftp.status(reqid, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('CLOSE', (reqid, handle) => {
                        const key = handle.toString('hex');
                        if (openFiles.has(key)) {
                            const fd = openFiles.get(key);
                            openFiles.delete(key);
                            try { fs.closeSync(fd); } catch (_) {}
                            return sftp.status(reqid, STATUS_CODE.OK);
                        }
                        if (openDirs.has(key)) {
                            openDirs.delete(key);
                            return sftp.status(reqid, STATUS_CODE.OK);
                        }
                        return sftp.status(reqid, STATUS_CODE.FAILURE);
                    });

                    sftp.on('REMOVE', (reqid, reqPath) => {
                        try {
                            const { abs } = resolveSafe(reqPath);
                            fs.unlinkSync(abs);
                            sftp.status(reqid, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('MKDIR', (reqid, reqPath) => {
                        try {
                            const { abs } = resolveSafe(reqPath);
                            fs.mkdirSync(abs);
                            sftp.status(reqid, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('RMDIR', (reqid, reqPath) => {
                        try {
                            const { abs } = resolveSafe(reqPath);
                            fs.rmdirSync(abs);
                            sftp.status(reqid, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('RENAME', (reqid, oldPath, newPath) => {
                        try {
                            const oldRes = resolveSafe(oldPath);
                            const newRes = resolveSafe(newPath);
                            fs.renameSync(oldRes.abs, newRes.abs);
                            sftp.status(reqid, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqid, mapFsError(err));
                        }
                    });

                    sftp.on('SETSTAT', (reqid) => sftp.status(reqid, STATUS_CODE.OK));
                    sftp.on('FSETSTAT', (reqid) => sftp.status(reqid, STATUS_CODE.OK));
                });
            });
        });
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.removeListener('error', reject);
            const address = server.address();
            resolve({
                host: '127.0.0.1',
                port: address.port,
                username,
                privateKey: clientKeyPair.private,
                publicKey: clientKeyPair.public,
                rootDir: rootAbs,
                stop() {
                    return new Promise((done) => {
                        for (const client of clients) {
                            try { client.end(); } catch (_) {}
                            try {
                                if (client._sock && !client._sock.destroyed) {
                                    client._sock.destroy();
                                }
                            } catch (_) {}
                        }
                        clients.clear();
                        server.close(() => done());
                    });
                }
            });
        });
    });
}

module.exports = { startLocalSftpServer };
