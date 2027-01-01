// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state, t } = ui;

    function loadSettings() {
        const sRam = localStorage.getItem('kore_ram_server') || '4';
        const cRam = localStorage.getItem('kore_ram_client') || '4';
        if (dom.sliderServer) dom.sliderServer.value = sRam;
        if (dom.valServer) dom.valServer.textContent = sRam + 'G';
        if (dom.sliderClient) dom.sliderClient.value = cRam;
        if (dom.valClient) dom.valClient.textContent = cRam + 'G';
    }

    async function refreshSshSecurityBadges() {
        try {
            const config = await ipc.invoke('get-config');
            const badges = [
                document.getElementById('settings-ssh-badge'),
                document.getElementById('adm-ssh-auth-badge')
            ].filter(Boolean);

            badges.forEach((badge) => {
                if (!config) {
                    badge.textContent = t('ssh.badgeUnconfigured');
                    badge.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white/10 text-slate-300';
                } else if (config.authMethod === 'ssh-key') {
                    badge.textContent = config.dpapiProtected ? t('ssh.badgeKeyDpapi') : t('ssh.badgeKeyEncrypted');
                    badge.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
                } else {
                    badge.textContent = t('ssh.badgePasswordLegacy');
                    badge.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300';
                }
            });
        } catch (_) {}
    }

    function resetLoginModalState() {
        if (dom.loginLoader) dom.loginLoader.classList.add('hidden');
        if (dom.toggleOffline && dom.toggleOffline.checked) {
            if (dom.btnLogin) dom.btnLogin.classList.add('hidden');
            if (dom.offlineForm) dom.offlineForm.classList.remove('hidden');
        } else {
            if (dom.btnLogin) dom.btnLogin.classList.remove('hidden');
            if (dom.offlineForm) dom.offlineForm.classList.add('hidden');
        }
    }

    function closeLoginModal() {
        if (!dom.viewLogin || dom.viewLogin.classList.contains('hidden')) return;
        if (dom.loginLoader && !dom.loginLoader.classList.contains('hidden')) return;
        dom.viewLogin.classList.add('hidden');
        resetLoginModalState();
        ui.syncModalBodyClass();
    }

    if (dom.sliderServer) {
        dom.sliderServer.addEventListener('input', (e) => {
            dom.valServer.textContent = e.target.value + 'G';
            localStorage.setItem('kore_ram_server', e.target.value);
        });
    }
    if (dom.sliderClient) {
        dom.sliderClient.addEventListener('input', (e) => {
            dom.valClient.textContent = e.target.value + 'G';
            localStorage.setItem('kore_ram_client', e.target.value);
        });
    }

    if (dom.navSettings) {
        dom.navSettings.addEventListener('click', () => {
            dom.modalSettings.classList.remove('hidden');
            ui.syncModalBodyClass();
            refreshSshSecurityBadges();
        });
    }
    if (dom.btnCloseSettings) {
        dom.btnCloseSettings.addEventListener('click', () => {
            dom.modalSettings.classList.add('hidden');
            ui.syncModalBodyClass();
        });
    }

    loadSettings();

    if (dom.btnLoadConfig) {
        dom.btnLoadConfig.addEventListener('click', async () => {
            const originalText = dom.btnLoadConfig.innerHTML;
            dom.btnLoadConfig.disabled = true;
            dom.btnLoadConfig.innerHTML = '<span class="animate-spin text-white">...</span>';

            try {
                const res = await ipc.invoke('import-new-config');
                if (res.success) {
                    const authLabel = res.authMethod === 'ssh-key'
                        ? t('ssh.importSuccessDpapi')
                        : t('ssh.importSuccessLegacy');
                    alert(t('ssh.importSuccess', { authLabel }));
                    await refreshSshSecurityBadges();
                    state.sshConnected = true;
                    state.consecutiveSshErrors = 0;
                    ui.hideSshRequiredOverlay();
                    dom.modalSettings.classList.add('hidden');
                    ui.syncModalBodyClass();
                    ui.startDashboardServices(true);
                } else if (!res.cancelled) {
                    alert(t('common.errorPrefix', { message: res.message }));
                }
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
            } finally {
                dom.btnLoadConfig.disabled = false;
                dom.btnLoadConfig.innerHTML = originalText;
            }
        });
    }

    if (dom.btnSidebarLogin) {
        dom.btnSidebarLogin.addEventListener('click', () => {
            resetLoginModalState();
            dom.viewLogin.classList.remove('hidden');
            ui.syncModalBodyClass();
        });
    }

    if (dom.btnLoginClose) {
        dom.btnLoginClose.addEventListener('click', closeLoginModal);
    }

    if (dom.viewLogin) {
        dom.viewLogin.addEventListener('click', (e) => {
            if (e.target === dom.viewLogin) closeLoginModal();
        });
    }

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeLoginModal();
    });

    if (dom.toggleOffline) {
        dom.toggleOffline.addEventListener('change', (e) => {
            if (e.target.checked) {
                dom.btnLogin.classList.add('hidden');
                dom.offlineForm.classList.remove('hidden');
            } else {
                dom.btnLogin.classList.remove('hidden');
                dom.offlineForm.classList.add('hidden');
            }
        });
    }

    if (dom.btnLoginOffline) {
        dom.btnLoginOffline.addEventListener('click', async () => {
            const pseudo = dom.inputOfflinePseudo.value.trim();
            if  (!pseudo) return alert(t('login.enterUsername'));

            dom.offlineForm.classList.add('hidden');
            dom.loginLoader.classList.remove('hidden');

            const res = await ipc.invoke('login-offline', pseudo);
            if (res.success) {
                ui.updateAuthUI(res.profile);
                dom.viewLogin.classList.add('hidden');
                resetLoginModalState();
                ui.syncModalBodyClass();
            } else {
                alert(t('common.errorPrefix', { message: res.error }));
                dom.offlineForm.classList.remove('hidden');
                dom.loginLoader.classList.add('hidden');
            }
        });
    }

    if (dom.btnLogin) {
        dom.btnLogin.addEventListener('click', async () => {
            dom.btnLogin.classList.add('hidden');
            dom.loginLoader.classList.remove('hidden');

            const res = await ipc.invoke('login-ms');
            if (res.success) {
                ui.updateAuthUI(res.profile);
                dom.viewLogin.classList.add('hidden');
                resetLoginModalState();
                ui.syncModalBodyClass();
            } else {
                alert(t('login.errorPrefix', { message: res.error }));
                dom.btnLogin.classList.remove('hidden');
                dom.loginLoader.classList.add('hidden');
            }
        });
    }

    if (dom.btnSshLoadConfig) {
        dom.btnSshLoadConfig.addEventListener('click', async () => {
            const originalHtml = dom.btnSshLoadConfig.innerHTML;
            dom.btnSshLoadConfig.disabled = true;
            dom.btnSshLoadConfig.innerHTML = `<span class="animate-pulse">${t('common.checking')}</span>`;

            try {
                const res = await ipc.invoke('import-new-config');
                if (res.success) {
                    const authLabel = res.authMethod === 'ssh-key'
                        ? t('ssh.importSuccessDpapi')
                        : t('ssh.importSuccessLegacy');
                    alert(t('ssh.importSuccess', { authLabel }));
                    state.sshConnected = true;
                    state.consecutiveSshErrors = 0;
                    ui.hideSshRequiredOverlay();
                    ui.startDashboardServices(true);
                } else if (!res.cancelled) {
                    if (dom.sshRequiredReason) dom.sshRequiredReason.textContent = res.message || t('ssh.importFailed');
                    alert(t('common.errorPrefix', { message: res.message }));
                }
            } catch (e) {
                if (dom.sshRequiredReason) dom.sshRequiredReason.textContent = e.message;
                alert('Erreur : ' + e.message);
            } finally {
                dom.btnSshLoadConfig.disabled = false;
                dom.btnSshLoadConfig.innerHTML = originalHtml;
            }
        });
    }

    if (dom.btnSshRetry) {
        dom.btnSshRetry.addEventListener('click', async () => {
            const originalText = dom.btnSshRetry.textContent;
            dom.btnSshRetry.disabled = true;
            dom.btnSshRetry.textContent = t('common.testing');
            try {
                await ui.checkAndApplySshGate();
            } finally {
                dom.btnSshRetry.disabled = false;
                dom.btnSshRetry.textContent = originalText;
            }
        });
    }

    if (dom.btnProfile && dom.profileDropdown) {
        dom.btnProfile.addEventListener('click', (e) => {
            e.stopPropagation();
            dom.profileDropdown.classList.toggle('hidden');
        });

        document.addEventListener('click', (e) => {
            if (!dom.profileDropdown.classList.contains('hidden') && !dom.btnProfile.contains(e.target) && !dom.profileDropdown.contains(e.target)) {
                dom.profileDropdown.classList.add('hidden');
            }
        });
    }

    if (dom.btnLogout) {
        dom.btnLogout.addEventListener('click', async () => {
            if (!confirm(t('profile.logoutConfirm'))) return;
            await ipc.invoke('logout').catch(() => {});
            if (dom.profileDropdown) dom.profileDropdown.classList.add('hidden');
            ui.updateAuthUI(null);
        });
    }

    ui.loadSettings = loadSettings;
    ui.refreshSshSecurityBadges = refreshSshSecurityBadges;
    ui.resetLoginModalState = resetLoginModalState;
    ui.closeLoginModal = closeLoginModal;
})(window.KoreUI);
