// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state, t } = ui;

    function syncModalBodyClass() {
        const anyModalOpen = [
            dom.adminView,
            dom.adminAuthView,
            dom.modalSettings,
            dom.maintenanceView,
            dom.sshRequiredView,
            dom.viewLogin
        ].some((el) => el && !el.classList.contains('hidden'));
        document.body.classList.toggle('modal-open', anyModalOpen);
    }

    function updatePlayButtonState() {
        if (!dom.btnPlayClient || state.isGameRunning) return;
        if (!state.hasAvailableModpack) {
            dom.btnPlayClient.disabled = true;
            dom.btnPlayClient.title = t('play.launchBtnTitleNoPack');
            return;
        }
        if (!state.isUserLoggedIn) {
            dom.btnPlayClient.disabled = true;
            dom.btnPlayClient.title = t('play.launchBtnTitleLogin');
        } else {
            dom.btnPlayClient.disabled = false;
            dom.btnPlayClient.title = '';
        }
    }

    function updateStartServerButtonState() {
        if (!dom.btnStartServer) return;
        if (!state.hasAvailableModpack) {
            dom.btnStartServer.disabled = true;
            dom.btnStartServer.style.opacity = '0.5';
            dom.btnStartServer.title = t('play.launchBtnTitleNoPack');
            return;
        }
        if (!state.isUserLoggedIn) {
            dom.btnStartServer.disabled = true;
            dom.btnStartServer.style.opacity = '0.5';
            dom.btnStartServer.title = t('server.hostTitleLogin');
            return;
        }
        if (state.isServerLockedRemote) {
            dom.btnStartServer.disabled = true;
            dom.btnStartServer.style.opacity = '0.5';
            dom.btnStartServer.title = t('server.hostTitleRunning');
        } else {
            dom.btnStartServer.disabled = false;
            dom.btnStartServer.style.opacity = '1';
            dom.btnStartServer.title = '';
        }
    }

    function updateAdminModpackControls() {
        const disabled = !state.hasAvailableModpack;
        if (dom.btnUpdateVersions) dom.btnUpdateVersions.disabled = disabled;
        if (dom.btnUploadMods) dom.btnUploadMods.disabled = disabled;
        if (dom.btnRefreshMods) dom.btnRefreshMods.disabled = disabled;
        if (dom.btnUploadCustomSave) dom.btnUploadCustomSave.disabled = disabled;
        if (dom.btnForceUnlockModpack) dom.btnForceUnlockModpack.disabled = disabled;
        if (dom.btnDeleteRemoteModpack) dom.btnDeleteRemoteModpack.disabled = disabled;
        if (dom.mpLoaderSelect) dom.mpLoaderSelect.disabled = disabled;
        if (disabled) {
            if (dom.mpMcVer) dom.mpMcVer.value = '';
            if (dom.mpForgeVer) dom.mpForgeVer.value = '';
            if (dom.mpModpackVer) dom.mpModpackVer.value = '';
        }
    }

    function updateAuthUI(profile = null) {
        state.currentProfile = profile;
        state.isUserLoggedIn = Boolean(profile);

        if (profile) {
            const displayName = profile.isOffline ? `${profile.name} (Offline)` : profile.name;
            if (dom.profileName) dom.profileName.textContent = displayName;
            if (dom.profileStatusDot) {
                dom.profileStatusDot.className = 'absolute -bottom-0.5 -right-0.5 size-2.5 bg-emerald-400 rounded-full border-2 border-[#07090e]';
            }
            if (dom.profileStatusText) {
                dom.profileStatusText.textContent = t('profile.online');
                dom.profileStatusText.className = 'text-indigo-300 text-[11px] font-medium';
            }
            if (dom.btnSidebarLogin) dom.btnSidebarLogin.classList.add('hidden');
            if (dom.btnLogout) dom.btnLogout.classList.remove('hidden');
        } else {
            if (dom.profileName) dom.profileName.textContent = t('profile.notConnected');
            if (dom.profileStatusDot) {
                dom.profileStatusDot.className = 'absolute -bottom-0.5 -right-0.5 size-2.5 bg-slate-500 rounded-full border-2 border-[#07090e]';
            }
            if (dom.profileStatusText) {
                dom.profileStatusText.textContent = t('profile.loginRequired');
                dom.profileStatusText.className = 'text-slate-400 text-[11px] font-medium';
            }
            if (dom.btnSidebarLogin) dom.btnSidebarLogin.classList.remove('hidden');
            if (dom.btnLogout) dom.btnLogout.classList.add('hidden');
        }

        updatePlayButtonState();
        updateStartServerButtonState();
    }

    function showSshRequiredOverlay(info) {
        state.lastSshOverlayInfo = info;
        const isObj = info && typeof info === 'object';
        const reason = isObj ? (info.reason || 'unknown') : 'unknown';
        const badge = isObj && info.badge ? info.badge : t('ssh.errorBadge');
        const message = isObj ? (info.message || 'Impossible de joindre le serveur SSH.') : (String(info || '') || 'Impossible de joindre le serveur SSH.');
        const detail = isObj && info.detail ? String(info.detail) : '';

        if (dom.sshRequiredTitle && dom.sshRequiredSubtitle) {
            if (reason === 'legacy-purged') {
                dom.sshRequiredTitle.textContent = t('ssh.securityUpgradeTitle');
                dom.sshRequiredSubtitle.textContent = t('ssh.securityUpgradeSubtitle');
            } else if (reason === 'no-config') {
                dom.sshRequiredTitle.textContent = t('ssh.noConfigTitle');
                dom.sshRequiredSubtitle.textContent = t('ssh.noConfigSubtitle');
            } else if (reason === 'auth-failed') {
                dom.sshRequiredTitle.textContent = t('ssh.authFailedTitle');
                dom.sshRequiredSubtitle.textContent = t('ssh.authFailedSubtitle');
            } else {
                dom.sshRequiredTitle.textContent = t('ssh.defaultTitle');
                dom.sshRequiredSubtitle.textContent = t('ssh.errorSubtitle');
            }
        }
        if (dom.sshRequiredBadge) dom.sshRequiredBadge.textContent = badge;
        if (dom.sshRequiredReason) dom.sshRequiredReason.textContent = message;
        if (dom.sshRequiredDetail) {
            if (detail && detail !== message) {
                dom.sshRequiredDetail.textContent = t('ssh.detailPrefix', { detail });
                dom.sshRequiredDetail.title = detail;
                dom.sshRequiredDetail.classList.remove('hidden');
            } else {
                dom.sshRequiredDetail.textContent = '';
                dom.sshRequiredDetail.title = '';
                dom.sshRequiredDetail.classList.add('hidden');
            }
        }
        if (dom.btnSshRetry) {
            if (reason === 'no-config' || reason === 'legacy-purged') dom.btnSshRetry.classList.add('hidden');
            else dom.btnSshRetry.classList.remove('hidden');
        }
        if (dom.sshRequiredView) dom.sshRequiredView.classList.remove('hidden');
        syncModalBodyClass();
    }

    function hideSshRequiredOverlay() {
        if (dom.sshRequiredView) dom.sshRequiredView.classList.add('hidden');
        syncModalBodyClass();
    }

    function startDashboardServices(forceReload = false) {
        if (!state.dashboardServicesStarted || forceReload) {
            loadModpacks();
            if (typeof ui.refreshSshSecurityBadges === 'function') ui.refreshSshSecurityBadges();
        }
        if (!state.dashboardServicesStarted) {
            state.dashboardServicesStarted = true;
            checkForUpdates();
            if (typeof ui.startMonitoring === 'function') ui.startMonitoring();
            if (typeof ui.startP2PPolling === 'function') ui.startP2PPolling();
        }
    }

    async function ensureSshBeforeAction() {
        try {
            const ssh = await ipc.invoke('check-ssh-status');
            if (ssh && ssh.connected) {
                state.sshConnected = true;
                state.consecutiveSshErrors = 0;
                return true;
            }
            state.sshConnected = false;
            showSshRequiredOverlay(ssh || { badge: t('ssh.errorBadge'), message: t('ssh.unreachable') });
            return false;
        } catch (e) {
            state.sshConnected = false;
            showSshRequiredOverlay({ reason: 'unknown', badge: t('ssh.errorBadge'), message: e.message || t('ssh.unreachable') });
            return false;
        }
    }

    async function checkAndApplySshGate() {
        try {
            const ssh = await ipc.invoke('check-ssh-status');
            if (ssh && ssh.connected) {
                state.sshConnected = true;
                state.consecutiveSshErrors = 0;
                hideSshRequiredOverlay();
                startDashboardServices();
                return true;
            }
            state.sshConnected = false;
            showSshRequiredOverlay(ssh || { badge: t('ssh.errorBadge'), message: t('ssh.impossible') });
            return false;
        } catch (e) {
            state.sshConnected = false;
            showSshRequiredOverlay({ reason: 'unknown', badge: t('ssh.errorBadge'), message: e.message || t('ssh.impossible') });
            return false;
        }
    }

    function switchView(viewName) {
        if (viewName === 'dashboard') {
            if (dom.viewLogin) dom.viewLogin.classList.add('hidden');
            if (dom.viewDashboard) dom.viewDashboard.classList.remove('hidden');
            startDashboardServices();
        } else {
            if (typeof ui.resetLoginModalState === 'function') ui.resetLoginModalState();
            if (dom.viewLogin) dom.viewLogin.classList.remove('hidden');
        }
        syncModalBodyClass();
    }

    async function loadAppVersion() {
        try {
            const version = await ipc.invoke('get-app-version');
            const display = document.getElementById('app-version-display');
            if (display) display.textContent = `v${version}`;
        } catch (e) { console.error(e); }
    }

    async function checkForUpdates() {
        const updateBanner = document.getElementById('update-banner');
        const updateBannerText = document.getElementById('update-banner-text');
        const btnStartUpdate = document.getElementById('btn-start-update');
        const progressContainer = document.getElementById('update-progress-container');

        if (!updateBanner || !btnStartUpdate) return;

        try {
            const newVersion = await ipc.invoke('check-update');
            if (newVersion) {
                updateBannerText.textContent = t('update.available', { version: newVersion });
                updateBanner.classList.remove('hidden');

                btnStartUpdate.addEventListener('click', async () => {
                    btnStartUpdate.disabled = true;
                    btnStartUpdate.innerHTML = t('update.downloading');
                    if (progressContainer) progressContainer.classList.remove('hidden');

                    try {
                        await ipc.invoke('perform-update');
                    } catch (e) {
                        btnStartUpdate.innerHTML = t('update.error');
                        setTimeout(() => {
                            btnStartUpdate.disabled = false;
                            btnStartUpdate.innerHTML = t('common.retry');
                        }, 2000);
                    }
                });
            }
        } catch (e) {
            console.error('Update check failed', e);
        }
    }

    async function updateModpackVersion() {
        try {
            const ver = await ipc.invoke('get-modpack-version');
            if (dom.modpackVersionElement) dom.modpackVersionElement.textContent = ver;
        } catch (e) {}
    }

    async function selectModpack(name) {
        if (!name) {
            localStorage.removeItem('selected_modpack');
            await ipc.invoke('set-modpack', null);
            if (dom.modpackVersionElement) dom.modpackVersionElement.textContent = '—';
            return;
        }
        localStorage.setItem('selected_modpack', name);
        await ipc.invoke('set-modpack', name);
        updateModpackVersion();
        if (typeof ui.checkP2PStatus === 'function') ui.checkP2PStatus();
    }

    async function updateUninstallState() {
        const current = dom.mainModpackSelect ? dom.mainModpackSelect.value : '';
        if (!current) {
            if (dom.btnUninstallPack) dom.btnUninstallPack.classList.add('hidden');
            if (dom.btnOpenFolder) dom.btnOpenFolder.classList.add('hidden');
            return;
        }

        try {
            const isInstalled = await ipc.invoke('check-modpack-installed', current);
            if (isInstalled) {
                if (dom.btnUninstallPack) {
                    dom.btnUninstallPack.classList.remove('hidden', 'opacity-20', 'cursor-not-allowed');
                    dom.btnUninstallPack.title = t('play.uninstallTitle');
                }
                if (dom.btnOpenFolder) {
                    dom.btnOpenFolder.classList.remove('hidden', 'opacity-20', 'cursor-not-allowed');
                    dom.btnOpenFolder.title = t('play.openFolderAria');
                }
            } else {
                if (dom.btnUninstallPack) {
                    dom.btnUninstallPack.classList.remove('hidden');
                    dom.btnUninstallPack.classList.add('opacity-20', 'cursor-not-allowed');
                    dom.btnUninstallPack.title = t('play.uninstallNotInstalled');
                }
                if (dom.btnOpenFolder) {
                    dom.btnOpenFolder.classList.remove('hidden');
                    dom.btnOpenFolder.classList.add('opacity-20', 'cursor-not-allowed');
                    dom.btnOpenFolder.title = t('play.openFolderNotInstalled');
                }
            }
        } catch (e) { console.error(e); }
    }

    async function loadModpacks() {
        try {
            const packs = await ipc.invoke('list-modpacks');

            const populateEmptySelect = (selectEl) => {
                if (!selectEl) return;
                selectEl.innerHTML = '';
                const opt = document.createElement('option');
                opt.value = '';
                opt.textContent = t('modpack.noneCreated');
                opt.disabled = true;
                opt.selected = true;
                selectEl.appendChild(opt);
                selectEl.disabled = true;
            };

            if (!Array.isArray(packs) || packs.length === 0) {
                state.hasAvailableModpack = false;
                populateEmptySelect(dom.mainModpackSelect);
                populateEmptySelect(dom.adminModpackSelect);
                await selectModpack(null);
                if (dom.btnP2pJoin) dom.btnP2pJoin.disabled = true;
                const btnText = document.getElementById('p2p-join-btn-text');
                if (btnText) btnText.textContent = t('modpack.noneAvailable');
            } else {
                state.hasAvailableModpack = true;
                const populateSelect = (selectEl) => {
                    if (!selectEl) return;
                    selectEl.disabled = false;
                    selectEl.innerHTML = '';
                    packs.forEach((pack) => {
                        const opt = document.createElement('option');
                        opt.value = pack;
                        opt.textContent = pack;
                        selectEl.appendChild(opt);
                    });
                };
                populateSelect(dom.mainModpackSelect);
                populateSelect(dom.adminModpackSelect);

                const saved = localStorage.getItem('selected_modpack');
                const selected = (saved && packs.includes(saved)) ? saved : packs[0];
                if (dom.mainModpackSelect) dom.mainModpackSelect.value = selected;
                if (dom.adminModpackSelect) dom.adminModpackSelect.value = selected;
                await selectModpack(selected);
            }

            updatePlayButtonState();
            updateStartServerButtonState();
            updateUninstallState();
            updateAdminModpackControls();
            if (typeof ui.checkP2PStatus === 'function') ui.checkP2PStatus();
        } catch (e) {
            console.error('Failed to load modpacks:', e);
        }
    }

    function switchTab(tab) {
        dom.navPlay.classList.remove('nav-active');
        dom.navServer.classList.remove('nav-active');
        dom.navSettings.classList.remove('nav-active');

        dom.sectionPlay.classList.add('hidden');
        dom.sectionServer.classList.add('hidden');

        dom.sectionPlay.classList.remove('animate-slide-up');
        dom.sectionServer.classList.remove('animate-slide-up');

        void dom.sectionPlay.offsetWidth;
        void dom.sectionServer.offsetWidth;

        if (tab === 'play') {
            dom.navPlay.classList.add('nav-active');
            dom.sectionPlay.classList.remove('hidden');
            dom.sectionPlay.classList.add('animate-slide-up');
        } else if (tab === 'server') {
            dom.navServer.classList.add('nav-active');
            dom.sectionServer.classList.remove('hidden');
            dom.sectionServer.classList.add('animate-slide-up');
        }
    }

    if (dom.mainModpackSelect) {
        dom.mainModpackSelect.addEventListener('change', async (e) => {
            await selectModpack(e.target.value);
            if (dom.adminModpackSelect) dom.adminModpackSelect.value = e.target.value;
            updateUninstallState();
        });
    }

    if (dom.btnOpenFolder) {
        dom.btnOpenFolder.addEventListener('click', async () => {
            if (dom.btnOpenFolder.classList.contains('cursor-not-allowed')) return;
            const current = dom.mainModpackSelect.value;
            if (!current) return;
            try {
                await ipc.invoke('open-modpack-folder', current);
            } catch (e) {
                console.error('Failed to open modpack folder:', e);
            }
        });
    }

    if (dom.btnUninstallPack) {
        dom.btnUninstallPack.addEventListener('click', async () => {
            if (dom.btnUninstallPack.classList.contains('cursor-not-allowed')) return;

            const current = dom.mainModpackSelect.value;
            if (!confirm(t('play.uninstallConfirm', { name: current }))) return;

            const originalIcon = dom.btnUninstallPack.innerHTML;
            dom.btnUninstallPack.innerHTML = '<span class="animate-spin text-xs">...</span>';

            try {
                const res = await ipc.invoke('delete-local-modpack', current);
                if (res.success) {
                    alert(t('play.uninstallDone', { name: current }));
                    updateUninstallState();
                } else {
                    alert(t('common.errorPrefix', { message: res.message }));
                }
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
            }
            dom.btnUninstallPack.innerHTML = originalIcon;
        });
    }

    if (dom.navPlay) dom.navPlay.addEventListener('click', () => switchTab('play'));
    if (dom.navServer) dom.navServer.addEventListener('click', () => switchTab('server'));

    ui.syncModalBodyClass = syncModalBodyClass;
    ui.updatePlayButtonState = updatePlayButtonState;
    ui.updateStartServerButtonState = updateStartServerButtonState;
    ui.updateAdminModpackControls = updateAdminModpackControls;
    ui.updateAuthUI = updateAuthUI;
    ui.showSshRequiredOverlay = showSshRequiredOverlay;
    ui.hideSshRequiredOverlay = hideSshRequiredOverlay;
    ui.startDashboardServices = startDashboardServices;
    ui.ensureSshBeforeAction = ensureSshBeforeAction;
    ui.checkAndApplySshGate = checkAndApplySshGate;
    ui.switchView = switchView;
    ui.switchTab = switchTab;
    ui.loadAppVersion = loadAppVersion;
    ui.checkForUpdates = checkForUpdates;
    ui.loadModpacks = loadModpacks;
    ui.selectModpack = selectModpack;
    ui.updateModpackVersion = updateModpackVersion;
    ui.updateUninstallState = updateUninstallState;
})(window.KoreUI);
