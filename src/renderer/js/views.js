// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state } = ui;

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
            dom.btnPlayClient.title = 'Aucun modpack encore créé';
            return;
        }
        if (!state.isUserLoggedIn) {
            dom.btnPlayClient.disabled = true;
            dom.btnPlayClient.title = 'Connectez-vous pour lancer le jeu';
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
            dom.btnStartServer.title = 'Aucun modpack encore créé';
            return;
        }
        if (!state.isUserLoggedIn) {
            dom.btnStartServer.disabled = true;
            dom.btnStartServer.style.opacity = '0.5';
            dom.btnStartServer.title = 'Connectez-vous pour héberger une session';
            return;
        }
        if (state.isServerLockedRemote) {
            dom.btnStartServer.disabled = true;
            dom.btnStartServer.style.opacity = '0.5';
            dom.btnStartServer.title = 'Une session serveur est déjà en cours';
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
        state.isUserLoggedIn = Boolean(profile);

        if (profile) {
            const displayName = profile.isOffline ? `${profile.name} (Offline)` : profile.name;
            if (dom.profileName) dom.profileName.textContent = displayName;
            if (dom.profileStatusDot) {
                dom.profileStatusDot.className = 'absolute -bottom-0.5 -right-0.5 size-2.5 bg-emerald-400 rounded-full border-2 border-[#07090e]';
            }
            if (dom.profileStatusText) {
                dom.profileStatusText.textContent = 'En ligne';
                dom.profileStatusText.className = 'text-indigo-300 text-[11px] font-medium';
            }
            if (dom.btnSidebarLogin) dom.btnSidebarLogin.classList.add('hidden');
            if (dom.btnLogout) dom.btnLogout.classList.remove('hidden');
        } else {
            if (dom.profileName) dom.profileName.textContent = 'Non connecté';
            if (dom.profileStatusDot) {
                dom.profileStatusDot.className = 'absolute -bottom-0.5 -right-0.5 size-2.5 bg-slate-500 rounded-full border-2 border-[#07090e]';
            }
            if (dom.profileStatusText) {
                dom.profileStatusText.textContent = 'Connexion requise';
                dom.profileStatusText.className = 'text-slate-400 text-[11px] font-medium';
            }
            if (dom.btnSidebarLogin) dom.btnSidebarLogin.classList.remove('hidden');
            if (dom.btnLogout) dom.btnLogout.classList.add('hidden');
        }

        updatePlayButtonState();
        updateStartServerButtonState();
    }

    function showSshRequiredOverlay(info) {
        const isObj = info && typeof info === 'object';
        const reason = isObj ? (info.reason || 'unknown') : 'unknown';
        const badge = isObj && info.badge ? info.badge : 'Erreur de connexion SSH';
        const message = isObj ? (info.message || 'Impossible de joindre le serveur SSH.') : (String(info || '') || 'Impossible de joindre le serveur SSH.');
        const detail = isObj && info.detail ? String(info.detail) : '';

        if (dom.sshRequiredTitle && dom.sshRequiredSubtitle) {
            if (reason === 'legacy-purged') {
                dom.sshRequiredTitle.textContent = 'Mise à jour de sécurité requise';
                dom.sshRequiredSubtitle.textContent = 'L\'accès par mot de passe a été désactivé. Importez le nouveau fichier de configuration (.kore) fourni par votre administrateur.';
            } else if (reason === 'no-config') {
                dom.sshRequiredTitle.textContent = 'Configuration du launcher requise';
                dom.sshRequiredSubtitle.textContent = 'Aucune configuration n\'est encore enregistrée. Chargez le fichier fourni par votre administrateur pour commencer.';
            } else if (reason === 'auth-failed') {
                dom.sshRequiredTitle.textContent = 'Accès au serveur refusé';
                dom.sshRequiredSubtitle.textContent = 'Le serveur est bien en ligne, mais votre accès n\'est plus valide. Demandez le nouveau fichier de configuration à votre administrateur.';
            } else {
                dom.sshRequiredTitle.textContent = 'Erreur de connexion au serveur';
                dom.sshRequiredSubtitle.textContent = 'Le launcher n\'arrive pas à se connecter au serveur. Vérifiez votre connexion Internet, réessayez dans un instant ou contactez votre administrateur.';
            }
        }
        if (dom.sshRequiredBadge) dom.sshRequiredBadge.textContent = badge;
        if (dom.sshRequiredReason) dom.sshRequiredReason.textContent = message;
        if (dom.sshRequiredDetail) {
            if (detail && detail !== message) {
                dom.sshRequiredDetail.textContent = `Détail : ${detail}`;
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
            showSshRequiredOverlay(ssh || { badge: 'Erreur de connexion SSH', message: 'Impossible de joindre le serveur SSH.' });
            return false;
        } catch (e) {
            state.sshConnected = false;
            showSshRequiredOverlay({ reason: 'unknown', badge: 'Erreur de connexion SSH', message: e.message || 'Impossible de joindre le serveur SSH.' });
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
            showSshRequiredOverlay(ssh || { badge: 'Erreur de connexion SSH', message: 'Connexion SSH impossible.' });
            return false;
        } catch (e) {
            state.sshConnected = false;
            showSshRequiredOverlay({ reason: 'unknown', badge: 'Erreur de connexion SSH', message: e.message || 'Connexion SSH impossible.' });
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
                updateBannerText.textContent = `Version ${newVersion} disponible. Mettez à jour pour continuer !`;
                updateBanner.classList.remove('hidden');

                btnStartUpdate.addEventListener('click', async () => {
                    btnStartUpdate.disabled = true;
                    btnStartUpdate.innerHTML = 'Téléchargement...';
                    if (progressContainer) progressContainer.classList.remove('hidden');

                    try {
                        await ipc.invoke('perform-update');
                    } catch (e) {
                        btnStartUpdate.innerHTML = 'Erreur !';
                        setTimeout(() => {
                            btnStartUpdate.disabled = false;
                            btnStartUpdate.innerHTML = 'Réessayer';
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
                    dom.btnUninstallPack.title = 'Désinstaller ce modpack localement';
                }
                if (dom.btnOpenFolder) {
                    dom.btnOpenFolder.classList.remove('hidden', 'opacity-20', 'cursor-not-allowed');
                    dom.btnOpenFolder.title = 'Ouvrir le dossier du jeu';
                }
            } else {
                if (dom.btnUninstallPack) {
                    dom.btnUninstallPack.classList.remove('hidden');
                    dom.btnUninstallPack.classList.add('opacity-20', 'cursor-not-allowed');
                    dom.btnUninstallPack.title = "Ce modpack n'est pas installé localement (ou a été remplacé par un autre)";
                }
                if (dom.btnOpenFolder) {
                    dom.btnOpenFolder.classList.remove('hidden');
                    dom.btnOpenFolder.classList.add('opacity-20', 'cursor-not-allowed');
                    dom.btnOpenFolder.title = "Ce modpack n'est pas encore installé";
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
                opt.textContent = 'Aucun modpack encore créé';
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
                if (btnText) btnText.textContent = 'Aucun modpack disponible';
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
            if (!confirm(`Voulez-vous vraiment désinstaller le modpack "${current}" de cet ordinateur ?\n\nCela supprimera TOUS les fichiers locaux (Sauvegardes, Mods, Configs).`)) return;

            const originalIcon = dom.btnUninstallPack.innerHTML;
            dom.btnUninstallPack.innerHTML = '<span class="animate-spin text-xs">...</span>';

            try {
                const res = await ipc.invoke('delete-local-modpack', current);
                if (res.success) {
                    alert(`Le modpack "${current}" a été supprimé.`);
                    updateUninstallState();
                } else {
                    alert('Erreur: ' + res.message);
                }
            } catch (e) {
                alert('Erreur: ' + e.message);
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
