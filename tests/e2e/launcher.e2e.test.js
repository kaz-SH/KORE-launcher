// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');
const electronPath = require('electron');

const { startLocalSftpServer } = require('./helpers/localSftpServer');
const { saveConfig } = require('../../src/security');

const repoRoot = path.resolve(__dirname, '..', '..');

function makeTempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeSeedFile(baseDir, relPath, content) {
    const target = path.join(baseDir, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
}

async function launchKoreApp(userDataDir) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_SKIP_BINARY_DOWNLOAD;

    const app = await electron.launch({
        executablePath: electronPath,
        args: [
            '.',
            '--no-sandbox',
            '--disable-gpu',
            '--disable-dev-shm-usage',
            `--user-data-dir=${userDataDir}`
        ],
        cwd: repoRoot,
        env
    });

    const page = await app.firstWindow();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
    page.on('dialog', (dialog) => {
        dialog.accept().catch(() => {});
    });

    await page.waitForLoadState('domcontentloaded');
    return { app, page, pageErrors };
}

async function installDialogRecorder(page) {
    await page.evaluate(() => {
        window.__e2eDialogs = [];
        window.alert = (msg) => {
            window.__e2eDialogs.push({ type: 'alert', message: String(msg ?? '') });
        };
        window.confirm = (msg) => {
            window.__e2eDialogs.push({ type: 'confirm', message: String(msg ?? '') });
            return true;
        };
    });
}

async function dismissSplash(page) {
    await page.locator('#splash-overlay').waitFor({ state: 'attached', timeout: 10000 });
    const isHidden = await page.evaluate(() => {
        const el = document.getElementById('splash-overlay');
        return !el || window.getComputedStyle(el).display === 'none';
    });
    if (!isHidden) {
        await page.locator('#splash-overlay').click({ force: true }).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
    }
    await page.waitForFunction(() => {
        const el = document.getElementById('splash-overlay');
        return !el || window.getComputedStyle(el).display === 'none';
    }, { timeout: 8000 });
}

async function closeAppAndClean(app, dirs = []) {
    if (app) {
        await Promise.race([
            app.close().catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 5000))
        ]);
    }
    for (const dir of dirs) {
        if (dir && fs.existsSync(dir)) {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        }
    }
}

test('E2E: unconfigured startup shows SSH gate, loads local assets, enforces preload isolation, and toggles language live', { timeout: 60000 }, async () => {
    const tmpUserDataDir = makeTempDir('kore-e2e-unconf-');
    let app;
    try {
        const launched = await launchKoreApp(tmpUserDataDir);
        app = launched.app;
        const { page, pageErrors } = launched;

        const contentSize = await app.evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows()[0];
            return win ? win.getContentSize() : null;
        });
        assert.deepEqual(contentSize, [900, 600]);

        const assetChecks = await page.evaluate(async () => {
            const scripts = [...document.querySelectorAll('script[src]')].map((s) => s.getAttribute('src') || '');
            const hasTailwindCdn = scripts.some((src) => src.includes('cdn.tailwindcss.com'));
            const stylesheets = [...document.styleSheets].map((s) => s.href || '');
            const hasLocalTailwind = stylesheets.some((href) => href.includes('tailwind.css'));
            const icons = [...document.querySelectorAll('img[src*="kore_icon.ico"]')];
            await Promise.all(icons.map((img) => {
                if (img.complete) return Promise.resolve();
                return new Promise((resolve) => {
                    img.addEventListener('load', resolve, { once: true });
                    img.addEventListener('error', resolve, { once: true });
                });
            }));
            const iconStatuses = icons.map((img) => ({
                src: img.getAttribute('src'),
                complete: img.complete,
                naturalWidth: img.naturalWidth
            }));
            return { hasTailwindCdn, hasLocalTailwind, iconStatuses };
        });

        assert.equal(assetChecks.hasTailwindCdn, false, 'Tailwind CDN ne doit jamais être chargé');
        assert.equal(assetChecks.hasLocalTailwind, true, 'La feuille CSS locale tailwind.css doit être chargée');
        assert.ok(assetChecks.iconStatuses.length >= 3, 'Au moins 3 icônes kore_icon.ico attendues');
        for (const icon of assetChecks.iconStatuses) {
            assert.equal(icon.complete, true, `Icône non chargée : ${icon.src}`);
            assert.ok(icon.naturalWidth > 0, `Icône invalide (largeur 0) : ${icon.src}`);
        }

        await dismissSplash(page);

        await page.waitForFunction(() => {
            const overlay = document.getElementById('ssh-required-view');
            return overlay && !overlay.classList.contains('hidden');
        }, { timeout: 10000 });

        const retryHidden = await page.locator('#btn-ssh-retry').evaluate((el) => el.classList.contains('hidden'));
        assert.equal(retryHidden, true, '#btn-ssh-retry doit être masqué sans configuration SSH');

        const isolation = await page.evaluate(async () => {
            let unauthError = '';
            try {
                await window.koreApi.invoke('unauthorized-channel');
            } catch (err) {
                unauthError = err && err.message ? err.message : String(err);
            }
            return {
                hasRequire: typeof window.require !== 'undefined',
                hasProcess: typeof window.process !== 'undefined',
                hasKoreUI: typeof window.KoreUI !== 'undefined',
                hasKoreI18n: typeof window.KoreI18n !== 'undefined',
                hasInvoke: typeof window.koreApi?.invoke === 'function',
                unauthError
            };
        });

        assert.equal(isolation.hasRequire, false);
        assert.equal(isolation.hasProcess, false);
        assert.equal(isolation.hasKoreUI, false);
        assert.equal(isolation.hasKoreI18n, false);
        assert.equal(isolation.hasInvoke, true);
        assert.match(isolation.unauthError, /non autoris/i);

        const initialLang = await page.evaluate(() => document.documentElement.lang);
        const initialTitle = await page.locator('#ssh-required-title').textContent();

        await page.locator('#btn-ssh-lang-toggle').click();
        await page.waitForFunction((prev) => document.documentElement.lang !== prev, initialLang, { timeout: 5000 });
        const toggledLang = await page.evaluate(() => document.documentElement.lang);
        const toggledTitle = await page.locator('#ssh-required-title').textContent();
        assert.notEqual(toggledLang, initialLang);
        assert.notEqual(toggledTitle, initialTitle);

        await page.locator('#btn-ssh-lang-toggle').click();
        await page.waitForFunction((expected) => document.documentElement.lang === expected, initialLang, { timeout: 5000 });

        assert.deepEqual(pageErrors, [], `Erreurs JS renderer inattendues : ${pageErrors.join(' | ')}`);
    } finally {
        await closeAppAndClean(app, [tmpUserDataDir]);
    }
});

test('E2E: connected session with local Ed25519 SFTP server covers login, tabs, settings, admin panel, server.properties save, and logout', { timeout: 90000 }, async () => {
    const sftpRoot = makeTempDir('kore-e2e-sftp-');
    const tmpUserDataDir = makeTempDir('kore-e2e-data-');
    let localSftpServer;
    let app;

    try {
        writeSeedFile(sftpRoot, 'serveur/mdp.txt', 'secret-admin-42');
        writeSeedFile(sftpRoot, 'serveur/modpacks/AeroTest/version.txt', '1.20.1');
        writeSeedFile(sftpRoot, 'serveur/modpacks/AeroTest/f_ver.txt', '47.2.0');
        writeSeedFile(sftpRoot, 'serveur/modpacks/AeroTest/m_ver.txt', '2.5');
        writeSeedFile(sftpRoot, 'serveur/modpacks/AeroTest/type.txt', 'forge');
        writeSeedFile(sftpRoot, 'serveur/modpacks/AeroTest/mods/sodium-e2e.jar', 'dummy-jar-bytes');
        writeSeedFile(
            sftpRoot,
            'serveur/modpacks/AeroTest/saves/sauvegarde1/server.properties',
            'difficulty=normal\ngamemode=survival\nmax-players=8\npvp=true\nmotd=KORE E2E World\n'
        );
        writeSeedFile(sftpRoot, 'serveur/modpacks/AeroTest/saves/sauvegarde1/checksums.json', '{}');
        writeSeedFile(sftpRoot, 'serveur/launcher_update/KORE-Setup-10.6.2.exe', 'dummy-exe');

        localSftpServer = await startLocalSftpServer(sftpRoot);
        const saved = saveConfig({
            host: localSftpServer.host,
            port: localSftpServer.port,
            username: localSftpServer.username,
            remoteRoot: '/serveur',
            privateKey: localSftpServer.privateKey
        }, tmpUserDataDir);
        assert.equal(saved, true);

        const launched = await launchKoreApp(tmpUserDataDir);
        app = launched.app;
        const { page, pageErrors } = launched;

        await installDialogRecorder(page);
        await dismissSplash(page);

        await page.waitForFunction(() => {
            const sshView = document.getElementById('ssh-required-view');
            const select = document.getElementById('main-modpack-select');
            return sshView && sshView.classList.contains('hidden') && select && select.value === 'AeroTest';
        }, { timeout: 15000 });

        assert.equal(await page.locator('#btn-play-client').isDisabled(), true);

        const storedConfigRaw = fs.readFileSync(path.join(tmpUserDataDir, 'config.json'), 'utf8');
        assert.equal(storedConfigRaw.includes('PRIVATE KEY'), false, 'La clé privée ne doit jamais être stockée en clair');

        // Connexion hors-ligne
        await page.locator('#btn-sidebar-login').click();
        await page.waitForFunction(() => !document.getElementById('login-view').classList.contains('hidden'));
        await page.locator('#toggle-offline').check({ force: true });
        await page.locator('#offline-pseudo').fill('SteveE2E');
        await page.locator('#btn-login-offline').click();

        await page.waitForFunction(() => document.getElementById('login-view').classList.contains('hidden'));
        assert.equal(await page.locator('#profile-name').textContent(), 'SteveE2E (Offline)');
        assert.equal(await page.locator('#btn-play-client').isDisabled(), false);

        // Navigation Jouer / Serveur hôte
        await page.locator('#nav-server').click();
        await page.waitForFunction(() => {
            const srv = document.getElementById('section-server');
            const play = document.getElementById('section-play');
            return srv && !srv.classList.contains('hidden') && play && play.classList.contains('hidden');
        });
        await page.waitForFunction(() => !document.getElementById('btn-start-server').disabled, { timeout: 10000 });

        await page.locator('#nav-play').click();
        await page.waitForFunction(() => !document.getElementById('section-play').classList.contains('hidden'));

        // Réglages (RAM & langue)
        await page.locator('#nav-settings').click();
        await page.waitForFunction(() => !document.getElementById('settings-modal').classList.contains('hidden'));
        const badgeText = (await page.locator('#settings-ssh-badge').textContent() || '').trim();
        assert.ok(badgeText.length > 0 && badgeText !== '…', `Badge SSH vide : "${badgeText}"`);

        await page.locator('#slider-ram-client').fill('6');
        await page.locator('#slider-ram-client').dispatchEvent('input');
        assert.equal(await page.locator('#val-ram-client').textContent(), '6G');

        await page.locator('#btn-lang-en').click();
        await page.waitForFunction(() => document.documentElement.lang === 'en', { timeout: 5000 });
        await page.locator('#btn-lang-fr').click();
        await page.waitForFunction(() => document.documentElement.lang === 'fr', { timeout: 5000 });

        await page.locator('#btn-close-settings').click();
        await page.waitForFunction(() => document.getElementById('settings-modal').classList.contains('hidden'));

        // Panel Admin
        await page.locator('#btn-profile').click();
        await page.locator('#btn-open-admin').click();
        await page.waitForFunction(() => !document.getElementById('admin-auth-view').classList.contains('hidden'));

        await page.locator('#admin-password-input').fill('mauvais-mdp');
        await page.locator('#btn-admin-auth-confirm').click();
        await page.waitForFunction(() => window.__e2eDialogs.length >= 1, { timeout: 10000 });
        assert.equal(
            await page.locator('#admin-view').evaluate((el) => el.classList.contains('hidden')),
            true,
            'Un mauvais mot de passe ne doit pas ouvrir le panel admin'
        );

        await page.locator('#admin-password-input').fill('secret-admin-42');
        await page.locator('#btn-admin-auth-confirm').click();
        await page.waitForFunction(() => !document.getElementById('admin-view').classList.contains('hidden'), { timeout: 10000 });

        // Onglet Mods
        await page.waitForFunction(() => {
            const list = document.getElementById('mp-mods-list');
            return list && list.textContent.includes('sodium-e2e.jar');
        }, { timeout: 10000 });

        // Onglet Sauvegardes
        await page.locator('.admin-tab-btn[data-tab="admin-maint"]').click();
        await page.waitForFunction(() => {
            const list = document.getElementById('adm-saves-list');
            return list && list.textContent.includes('sauvegarde1');
        }, { timeout: 10000 });

        // Onglet Config serveur
        await page.locator('.admin-tab-btn[data-tab="admin-config"]').click();
        await page.waitForFunction(() => {
            const editor = document.getElementById('srv-props-editor');
            return editor && editor.value.includes('KORE E2E World');
        }, { timeout: 10000 });

        const dialogsBeforeSave = await page.evaluate(() => window.__e2eDialogs.length);
        await page.locator('#sp-max-players').fill('12');
        const updatedEditorValue = await page.locator('#srv-props-editor').inputValue();
        assert.match(updatedEditorValue, /^max-players=12$/m);

        await page.locator('#btn-save-server-props').click();
        await page.waitForFunction((prevCount) => window.__e2eDialogs.length > prevCount, dialogsBeforeSave, { timeout: 10000 });

        const savedPropsOnDisk = fs.readFileSync(
            path.join(sftpRoot, 'serveur/modpacks/AeroTest/saves/sauvegarde1/server.properties'),
            'utf8'
        );
        assert.match(savedPropsOnDisk, /^max-players=12$/m);

        // Onglet Modpack
        await page.locator('.admin-tab-btn[data-tab="admin-modpack"]').click();
        await page.waitForFunction(() => document.getElementById('mp-mc-ver').value === '1.20.1', { timeout: 10000 });
        assert.equal(await page.locator('#mp-forge-ver').inputValue(), '47.2.0');
        assert.equal(await page.locator('#mp-modpack-ver').inputValue(), '2.5');

        await page.locator('#btn-admin-close').click();
        await page.waitForFunction(() => document.getElementById('admin-view').classList.contains('hidden'));

        // Déconnexion
        await page.locator('#btn-profile').click();
        await page.locator('#btn-logout').click();
        await page.waitForFunction(() => !document.getElementById('btn-sidebar-login').classList.contains('hidden'), { timeout: 10000 });
        assert.equal(await page.locator('#btn-play-client').isDisabled(), true);

        assert.deepEqual(pageErrors, [], `Erreurs JS renderer inattendues : ${pageErrors.join(' | ')}`);
    } finally {
        await closeAppAndClean(app, []);
        if (localSftpServer) {
            await localSftpServer.stop();
        }
        await closeAppAndClean(null, [sftpRoot, tmpUserDataDir]);
    }
});
