// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state, t } = ui;

    const btnOpenAdmin = document.getElementById('btn-open-admin');
    const btnAdminClose = document.getElementById('btn-admin-close');
    const btnAdminAuthCancel = document.getElementById('btn-admin-auth-cancel');
    const btnAdminAuthConfirm = document.getElementById('btn-admin-auth-confirm');
    const inputAdminPass = document.getElementById('admin-password-input');
    const admAdminPass = document.getElementById('adm-admin-pass');
    const btnAdmSave = document.getElementById('btn-adm-save');
    const btnToggleMaintenance = document.getElementById('btn-toggle-maintenance');
    const btnToggleForceSsh = document.getElementById('btn-toggle-force-ssh');
    const forceSshBadge = document.getElementById('force-ssh-badge');
    const adminVmDiskFree = document.getElementById('admin-vm-disk-free');
    const adminVmDiskBar = document.getElementById('admin-vm-disk-bar');
    const adminVmDiskDetail = document.getElementById('admin-vm-disk-detail');
    const adminVmDiskPct = document.getElementById('admin-vm-disk-pct');
    const btnRefreshVmDisk = document.getElementById('btn-refresh-vm-disk');
    const maintenancePassInput = document.getElementById('maintenance-password-input');
    const btnMaintenanceBypass = document.getElementById('btn-maintenance-bypass');
    const maintenanceTimeInput = document.getElementById('maintenance-time-input');
    const btnOpenNewModpack = document.getElementById('btn-open-new-modpack');
    const btnCancelNewModpack = document.getElementById('btn-cancel-new-modpack');
    const adminNewModpackModal = document.getElementById('admin-new-modpack-modal');
    const btnExportSealedConfig = document.getElementById('btn-export-sealed-config');
    const inputAdmExportCode = document.getElementById('adm-export-code');

    const adminTabs = document.querySelectorAll('.admin-tab-btn');
    const adminSections = document.querySelectorAll('.admin-section');

    let isMaintenanceActive = false;
    let isForceSshActive = false;

    function formatFileSizeBytes(bytes) {
        const val = Number(bytes) || 0;
        if (val >= 1024 * 1024 * 1024 * 1024) return `${(val / (1024 * 1024 * 1024 * 1024)).toFixed(2)} ${t('units.tb')}`;
        if (val >= 1024 * 1024 * 1024) return `${(val / (1024 * 1024 * 1024)).toFixed(1)} ${t('units.gb')}`;
        if (val >= 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(1)} ${t('units.mb')}`;
        if (val >= 1024) return `${Math.round(val / 1024)} ${t('units.kb')}`;
        return `${val} ${t('units.b')}`;
    }

    async function loadAdminDiskSpace() {
        if (!adminVmDiskFree || !adminVmDiskBar || !adminVmDiskDetail) return;
        if (btnRefreshVmDisk) btnRefreshVmDisk.disabled = true;
        adminVmDiskDetail.textContent = t('admin.diskRefreshing');
        try {
            const res = await ipc.invoke('get-remote-disk-space');
            if (!res || !res.success) {
                adminVmDiskFree.className = 'text-xs font-bold text-slate-300 tabular-nums';
                adminVmDiskFree.textContent = t('admin.diskUnavailable');
                if (adminVmDiskPct) adminVmDiskPct.textContent = '';
                adminVmDiskBar.className = 'h-full rounded-full bg-slate-500 transition-all duration-300';
                adminVmDiskBar.style.width = '0%';
                adminVmDiskDetail.textContent = t('admin.diskReadError');
                return;
            }
            if (!res.supported) {
                adminVmDiskFree.className = 'text-xs font-bold text-slate-300 tabular-nums';
                adminVmDiskFree.textContent = t('admin.diskUnsupported');
                if (adminVmDiskPct) adminVmDiskPct.textContent = '';
                adminVmDiskBar.className = 'h-full rounded-full bg-slate-500 transition-all duration-300';
                adminVmDiskBar.style.width = '0%';
                adminVmDiskDetail.textContent = t('admin.diskMissingExt');
                return;
            }

            const pct = Math.min(100, Math.max(0, Number(res.usedPercent) || 0));
            let barColor = 'bg-indigo-500';
            let freeColor = 'text-emerald-300';
            if (pct >= 90) {
                barColor = 'bg-red-500';
                freeColor = 'text-red-300';
            } else if (pct >= 75) {
                barColor = 'bg-amber-500';
                freeColor = 'text-amber-300';
            }

            adminVmDiskFree.className = `text-xs font-bold ${freeColor} tabular-nums`;
            adminVmDiskFree.textContent = `${formatFileSizeBytes(res.freeBytes)} ${t('common.free')}`;
            if (adminVmDiskPct) adminVmDiskPct.textContent = `${pct} %`;
            adminVmDiskBar.className = `h-full rounded-full ${barColor} transition-all duration-300`;
            adminVmDiskBar.style.width = `${pct}%`;
            adminVmDiskDetail.textContent = `${formatFileSizeBytes(res.usedBytes)} / ${formatFileSizeBytes(res.totalBytes)}`;
        } catch (_) {
            adminVmDiskFree.className = 'text-xs font-bold text-slate-300 tabular-nums';
            adminVmDiskFree.textContent = t('admin.diskUnavailable');
            if (adminVmDiskPct) adminVmDiskPct.textContent = '';
            adminVmDiskBar.className = 'h-full rounded-full bg-slate-500 transition-all duration-300';
            adminVmDiskBar.style.width = '0%';
            adminVmDiskDetail.textContent = t('admin.diskReadError');
        } finally {
            if (btnRefreshVmDisk) btnRefreshVmDisk.disabled = false;
        }
    }

    function getActiveAdminTabId() {
        const activeBtn = Array.from(adminTabs).find((b) => b.classList.contains('active'));
        return activeBtn ? activeBtn.dataset.tab : 'admin-mods';
    }

    function loadActiveAdminTabContent(tabId) {
        if (tabId === 'admin-mods') {
            if (typeof ui.updateModsTargetUI === 'function') ui.updateModsTargetUI();
            if (typeof ui.loadModsList === 'function') ui.loadModsList();
        } else if (tabId === 'admin-modpack') {
            loadVersions();
        } else if (tabId === 'admin-maint') {
            if (typeof ui.loadSavesList === 'function') ui.loadSavesList();
        } else if (tabId === 'admin-config') {
            if (typeof ui.loadServerProperties === 'function') ui.loadServerProperties();
        } else if (tabId === 'admin-updates') {
            if (typeof ui.loadLauncherUpdatesList === 'function') ui.loadLauncherUpdatesList();
        } else if (tabId === 'admin-console') {
            if (typeof ui.startAdminConsolePolling === 'function') ui.startAdminConsolePolling();
        }
    }

    async function loadAdminPanel() {
        try {
            const config = await ipc.invoke('get-config');
            if (config && admAdminPass) {
                admAdminPass.value = config.adminPassword || 'admin';
            }
            await ui.refreshSshSecurityBadges();
            await ui.loadModpacks();
            await refreshMaintenanceButton();
            await refreshForceSshButton();
        } catch (e) { console.error(e); }

        loadAdminDiskSpace().catch(() => {});
        dom.adminView.classList.remove('hidden');
        ui.syncModalBodyClass();
        loadActiveAdminTabContent(getActiveAdminTabId());
    }

    function applyLoaderLabel(loader) {
        const lblForgeVer = document.getElementById('lbl-forge-ver');
        if (!lblForgeVer) return;
        if (loader === 'neoforge') {
            lblForgeVer.textContent = t('admin.modpackNeoforgeVer');
            if (dom.mpForgeVer) dom.mpForgeVer.placeholder = 'Ex: 20.4.236';
        } else {
            lblForgeVer.textContent = t('admin.modpackForgeVer');
            if (dom.mpForgeVer) dom.mpForgeVer.placeholder = 'Ex: 47.1.0';
        }
    }

    async function loadVersions() {
        try {
            const versions = await ipc.invoke('get-all-versions');
            if (dom.mpMcVer) dom.mpMcVer.value = versions.mc || '';
            if (dom.mpForgeVer) dom.mpForgeVer.value = versions.forge || '';
            if (dom.mpModpackVer) dom.mpModpackVer.value = versions.modpack || '';
            const loader = versions.loader === 'neoforge' ? 'neoforge' : 'forge';
            if (dom.mpLoaderSelect) dom.mpLoaderSelect.value = loader;
            applyLoaderLabel(loader);
        } catch (e) { console.error(e); }
    }

    async function refreshMaintenanceButton() {
        if (!btnToggleMaintenance) return;
        const maintenanceStatus = await ipc.invoke('check-maintenance-status');
        isMaintenanceActive = maintenanceStatus && maintenanceStatus.active;
        if (isMaintenanceActive) {
            btnToggleMaintenance.textContent = t('admin.secMaintDisable');
            btnToggleMaintenance.classList.replace('bg-red-600', 'bg-green-600');
            btnToggleMaintenance.classList.replace('hover:bg-red-700', 'hover:bg-green-700');
            btnToggleMaintenance.classList.replace('shadow-red-500/20', 'shadow-green-500/20');
            if (maintenanceTimeInput) {
                maintenanceTimeInput.value = maintenanceStatus.time || '';
                maintenanceTimeInput.disabled = true;
                maintenanceTimeInput.classList.add('opacity-50');
            }
        } else {
            btnToggleMaintenance.textContent = t('admin.secMaintEnable');
            btnToggleMaintenance.classList.replace('bg-green-600', 'bg-red-600');
            btnToggleMaintenance.classList.replace('hover:bg-green-700', 'hover:bg-red-700');
            btnToggleMaintenance.classList.replace('shadow-green-500/20', 'shadow-red-500/20');
            if (maintenanceTimeInput) {
                maintenanceTimeInput.disabled = false;
                maintenanceTimeInput.classList.remove('opacity-50');
            }
        }
    }

    async function refreshForceSshButton() {
        if (!btnToggleForceSsh) return;
        try {
            const status = await ipc.invoke('check-force-ssh-relay');
            isForceSshActive = Boolean(status && status.active);
        } catch (e) {
            isForceSshActive = false;
        }

        if (isForceSshActive) {
            btnToggleForceSsh.textContent = t('admin.secRelayDisable');
            btnToggleForceSsh.classList.remove('bg-indigo-600', 'hover:bg-indigo-700', 'shadow-indigo-500/20');
            btnToggleForceSsh.classList.add('bg-amber-600', 'hover:bg-amber-700', 'shadow-amber-500/20');
            if (forceSshBadge) {
                forceSshBadge.textContent = t('admin.secRelayBadgeForced');
                forceSshBadge.className = 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300';
            }
        } else {
            btnToggleForceSsh.textContent = t('admin.secRelayEnable');
            btnToggleForceSsh.classList.remove('bg-amber-600', 'hover:bg-amber-700', 'shadow-amber-500/20');
            btnToggleForceSsh.classList.add('bg-indigo-600', 'hover:bg-indigo-700', 'shadow-indigo-500/20');
            if (forceSshBadge) {
                forceSshBadge.textContent = t('admin.secRelayBadgeAuto');
                forceSshBadge.className = 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-white/10 text-slate-300';
            }
        }
    }

    if (btnOpenAdmin) {
        btnOpenAdmin.addEventListener('click', () => {
            inputAdminPass.value = '';
            inputAdminPass.disabled = false;
            dom.adminAuthView.classList.remove('hidden');
            ui.syncModalBodyClass();
            inputAdminPass.focus();
        });
    }

    if (btnAdminAuthCancel) {
        btnAdminAuthCancel.addEventListener('click', () => {
            dom.adminAuthView.classList.add('hidden');
            ui.syncModalBodyClass();
            inputAdminPass.disabled = false;
        });
    }

    if (inputAdminPass && btnAdminAuthConfirm) {
        inputAdminPass.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') btnAdminAuthConfirm.click();
        });

        btnAdminAuthConfirm.addEventListener('click', async () => {
            const pass = inputAdminPass.value;
            inputAdminPass.disabled = true;
            btnAdminAuthConfirm.disabled = true;

            try {
                const isValid = await ipc.invoke('verify-admin-pass', pass);
                if (isValid) {
                    dom.adminAuthView.classList.add('hidden');
                    loadAdminPanel();
                } else {
                    alert(t('admin.wrongPassword'));
                    inputAdminPass.disabled = false;
                    inputAdminPass.focus();
                }
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
                inputAdminPass.disabled = false;
            }

            btnAdminAuthConfirm.disabled = false;
        });
    }

    if (btnRefreshVmDisk) {
        btnRefreshVmDisk.addEventListener('click', () => {
            loadAdminDiskSpace().catch(() => {});
        });
    }

    if (dom.adminModpackSelect) {
        dom.adminModpackSelect.addEventListener('change', async (e) => {
            await ui.selectModpack(e.target.value);
            if (dom.mainModpackSelect) dom.mainModpackSelect.value = e.target.value;
            loadVersions();
            if (typeof ui.loadModsList === 'function') ui.loadModsList();
            const maintSection = document.getElementById('admin-maint');
            if (maintSection && !maintSection.classList.contains('hidden') && typeof ui.loadSavesList === 'function') ui.loadSavesList();
            const cfgSection = document.getElementById('admin-config');
            if (cfgSection && !cfgSection.classList.contains('hidden') && typeof ui.loadServerProperties === 'function') ui.loadServerProperties();
            const consoleSection = document.getElementById('admin-console');
            if (consoleSection && !consoleSection.classList.contains('hidden') && typeof ui.refreshAdminConsoleLogs === 'function') {
                state.adminConsoleLastContent = null;
                ui.refreshAdminConsoleLogs();
            }
        });
    }

    if (btnOpenNewModpack && adminNewModpackModal) {
        btnOpenNewModpack.addEventListener('click', () => {
            adminNewModpackModal.classList.remove('hidden');
            if (dom.inputNewModpack) dom.inputNewModpack.focus();
        });
    }
    if (btnCancelNewModpack && adminNewModpackModal) {
        btnCancelNewModpack.addEventListener('click', () => {
            adminNewModpackModal.classList.add('hidden');
        });
    }
    if (adminNewModpackModal) {
        adminNewModpackModal.addEventListener('click', (e) => {
            if (e.target === adminNewModpackModal) adminNewModpackModal.classList.add('hidden');
        });
    }

    if (dom.btnForceUnlockModpack) {
        dom.btnForceUnlockModpack.addEventListener('click', async () => {
            const targetPack = (dom.adminModpackSelect && dom.adminModpackSelect.value) || ui.getCurrentModpackName();
            if (!state.hasAvailableModpack || !targetPack) return alert(t('modpack.noneCreated'));
            if (!confirm(t('admin.modpackUnlockConfirm', { name: targetPack }))) return;

            const originalText = dom.btnForceUnlockModpack.textContent;
            dom.btnForceUnlockModpack.disabled = true;
            dom.btnForceUnlockModpack.textContent = t('common.deleting');
            try {
                const res = await ipc.invoke('force-unlock-modpack', targetPack);
                if (!res || !res.success) {
                    alert(t('common.errorPrefix', { message: (res && res.message) || t('admin.modpackUnlockFailed') }));
                } else if (res.removedFiles && res.removedFiles.length > 0) {
                    alert(t('admin.modpackUnlockDone', { name: targetPack, files: res.removedFiles.join(', ') }));
                } else {
                    alert(t('admin.modpackUnlockNone', { name: targetPack }));
                }
                ui.checkP2PStatus();
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
            } finally {
                dom.btnForceUnlockModpack.textContent = originalText;
                dom.btnForceUnlockModpack.disabled = !state.hasAvailableModpack;
            }
        });
    }

    if (dom.btnCreateModpack) {
        dom.btnCreateModpack.addEventListener('click', async () => {
            const name = dom.inputNewModpack.value.trim();
            const loader = dom.inputNewModpackLoader ? dom.inputNewModpackLoader.value : 'forge';
            if  (!name) return alert(t('modpack.invalidName'));
            if  (!/^[a-zA-Z0-9_-]+$/.test(name)) return alert(t('modpack.invalidNameRule'));
            if  (!confirm(t('admin.newModpackConfirm', { name, loader: loader.toUpperCase() }))) return;

            dom.btnCreateModpack.disabled = true;
            try {
                const res = await ipc.invoke('create-modpack', { name, loader });
                if (res.success) {
                    alert(t('admin.newModpackCreated'));
                    dom.inputNewModpack.value = '';
                    if (adminNewModpackModal) adminNewModpackModal.classList.add('hidden');
                    await ui.loadModpacks();
                    if (dom.mainModpackSelect) dom.mainModpackSelect.value = name;
                    if (dom.adminModpackSelect) dom.adminModpackSelect.value = name;
                    await ui.selectModpack(name);
                    ui.updateUninstallState();
                    loadVersions();
                    if (typeof ui.loadModsList === 'function') ui.loadModsList();
                } else {
                    alert(t('common.errorPrefix', { message: res.message }));
                }
            } catch (e) { alert(t('common.errorPrefix', { message: e.message })); }
            dom.btnCreateModpack.disabled = false;
        });
    }

    if (dom.mpLoaderSelect) {
        dom.mpLoaderSelect.addEventListener('change', (e) => {
            applyLoaderLabel(e.target.value);
        });
    }

    if (dom.btnDeleteRemoteModpack) {
        dom.btnDeleteRemoteModpack.addEventListener('click', async () => {
            const targetPack = (dom.adminModpackSelect && dom.adminModpackSelect.value) || ui.getCurrentModpackName();
            if (!state.hasAvailableModpack || !targetPack) return alert(t('modpack.noneCreated'));
            if (!confirm(t('admin.modpackDeleteConfirm', { name: targetPack }))) return;

            const typed = prompt(t('admin.modpackDeletePrompt', { name: targetPack }));
            if (typed !== targetPack) {
                if (typed !== null) alert(t('admin.modpackDeleteCancelled'));
                return;
            }
            const originalText = dom.btnDeleteRemoteModpack.textContent;
            dom.btnDeleteRemoteModpack.disabled = true;
            dom.btnDeleteRemoteModpack.textContent = t('common.deleting');
            try {
                const res = await ipc.invoke('delete-remote-modpack', targetPack);
                if (!res || !res.success) {
                    alert(t('common.errorPrefix', { message: (res && res.message) || t('admin.modpackDeleteFailed') }));
                    return;
                }
                alert(t('admin.modpackDeleteDone', { name: res.name }));
                await ui.loadModpacks();
                loadVersions();
                if (typeof ui.loadModsList === 'function') ui.loadModsList();
                loadAdminDiskSpace().catch(() => {});
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
            } finally {
                dom.btnDeleteRemoteModpack.textContent = originalText;
                dom.btnDeleteRemoteModpack.disabled = !state.hasAvailableModpack;
            }
        });
    }

    if (btnAdminClose) {
        btnAdminClose.addEventListener('click', () => {
            if (typeof ui.stopAdminConsolePolling === 'function') ui.stopAdminConsolePolling();
            if (adminNewModpackModal) adminNewModpackModal.classList.add('hidden');
            dom.adminView.classList.add('hidden');
            ui.syncModalBodyClass();
            ipc.send('admin-session-lock');
        });
    }

    adminTabs.forEach((btn) => {
        btn.addEventListener('click', () => {
            adminTabs.forEach((b) => {
                b.classList.remove('active', 'bg-white/10', 'font-semibold', 'text-white');
                b.classList.add('text-white/50');
            });
            btn.classList.add('active', 'bg-white/10', 'font-semibold', 'text-white');
            btn.classList.remove('text-white/50');

            const target = btn.dataset.tab;
            adminSections.forEach((sec) => {
                sec.classList.add('hidden');
                sec.classList.remove('animate-fade-in');
            });

            const targetEl = document.getElementById(target);
            void targetEl.offsetWidth;
            targetEl.classList.remove('hidden');
            targetEl.classList.add('animate-fade-in');

            if (target !== 'admin-console' && typeof ui.stopAdminConsolePolling === 'function') {
                ui.stopAdminConsolePolling();
            }
            loadActiveAdminTabContent(target);
        });
    });

    if (btnAdmSave) {
        btnAdmSave.addEventListener('click', async () => {
            const newPass = admAdminPass.value || 'admin';
            try {
                await ipc.invoke('save-config', { adminPassword: newPass });
                await ipc.invoke('save-remote-admin-pass', newPass);
                alert(t('admin.secPassSaved'));
            } catch (e) {
                alert(t('admin.secPassError', { message: e.message }));
            }
        });
    }

    if (btnExportSealedConfig) {
        btnExportSealedConfig.addEventListener('click', async () => {
            btnExportSealedConfig.disabled = true;
            const originalText = btnExportSealedConfig.textContent;
            btnExportSealedConfig.textContent = t('common.exporting');
            try {
                const activationCode = inputAdmExportCode ? inputAdmExportCode.value.trim() : '';
                const res = await ipc.invoke('export-sealed-config', { activationCode });
                if (res.success) {
                    if (inputAdmExportCode) inputAdmExportCode.value = '';
                    const codeNote = res.requiresCode
                        ? t('admin.secExportSuccessCode')
                        : t('admin.secExportSuccessOpen');
                    alert(t('admin.secExportDone', { note: codeNote }));
                } else if (!res.cancelled) {
                    alert(t('common.errorPrefix', { message: res.message }));
                }
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
            } finally {
                btnExportSealedConfig.disabled = false;
                btnExportSealedConfig.textContent = originalText;
            }
        });
    }

    if (btnToggleMaintenance) {
        btnToggleMaintenance.addEventListener('click', async () => {
            btnToggleMaintenance.disabled = true;
            const time = maintenanceTimeInput ? maintenanceTimeInput.value : '';
            try {
                const result = await ipc.invoke('toggle-maintenance', { active: !isMaintenanceActive, time });
                if (result.success) {
                    await refreshMaintenanceButton();
                    if (!isMaintenanceActive && maintenanceTimeInput) maintenanceTimeInput.value = '';
                    alert(isMaintenanceActive ? t('admin.secMaintEnabledMsg') : t('admin.secMaintDisabledMsg'));
                } else {
                    alert(t('common.errorPrefix', { message: result.message }));
                }
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
            }
            btnToggleMaintenance.disabled = false;
        });
    }

    if (btnToggleForceSsh) {
        btnToggleForceSsh.addEventListener('click', async () => {
            btnToggleForceSsh.disabled = true;
            try {
                const result = await ipc.invoke('toggle-force-ssh-relay', { active: !isForceSshActive });
                if (result.success) {
                    await refreshForceSshButton();
                    alert(isForceSshActive
                        ? t('admin.secRelayEnabledMsg')
                        : t('admin.secRelayDisabledMsg'));
                } else {
                    alert(t('common.errorPrefix', { message: result.message }));
                }
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
            }
            btnToggleForceSsh.disabled = false;
        });
    }

    if (btnMaintenanceBypass && maintenancePassInput) {
        maintenancePassInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') btnMaintenanceBypass.click();
        });

        btnMaintenanceBypass.addEventListener('click', async () => {
            const pass = maintenancePassInput.value;
            if (!pass) return alert(t('admin.enterPassword'));
            btnMaintenanceBypass.disabled = true;
            try {
                const isValid = await ipc.invoke('verify-admin-pass', pass);
                if (isValid) {
                    state.maintenanceBypassed = true;
                    dom.maintenanceView.classList.add('hidden');
                } else {
                    alert(t('admin.wrongPassword'));
                    maintenancePassInput.value = '';
                    maintenancePassInput.focus();
                }
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
            }
            btnMaintenanceBypass.disabled = false;
        });
    }

    if (dom.btnUpdateVersions) {
        dom.btnUpdateVersions.addEventListener('click', async () => {
            if (!state.hasAvailableModpack) return alert(t('modpack.noneCreated'));
            const mc = dom.mpMcVer.value.trim();
            const forge = dom.mpForgeVer.value.trim();
            const modpack = dom.mpModpackVer.value.trim();
            const loader = dom.mpLoaderSelect ? dom.mpLoaderSelect.value : null;

            if  (!mc || !forge || !modpack) return alert(t('admin.modpackFillAllVersions'));

            dom.btnUpdateVersions.disabled = true;
            try {
                await ipc.invoke('update-modpack-info', { mc, forge, modpack, loader });
                alert(t('admin.modpackVersionsSaved'));
            } catch (e) { alert(t('common.errorPrefix', { message: e.message })); }
            dom.btnUpdateVersions.disabled = false;
        });
    }

    ui.formatFileSizeBytes = formatFileSizeBytes;
    ui.loadAdminDiskSpace = loadAdminDiskSpace;
    ui.getActiveAdminTabId = getActiveAdminTabId;
    ui.loadActiveAdminTabContent = loadActiveAdminTabContent;
    ui.loadAdminPanel = loadAdminPanel;
    ui.applyLoaderLabel = applyLoaderLabel;
    ui.loadVersions = loadVersions;
    ui.refreshMaintenanceButton = refreshMaintenanceButton;
    ui.refreshForceSshButton = refreshForceSshButton;
})(window.KoreUI);
