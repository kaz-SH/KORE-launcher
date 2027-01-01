// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state, t } = ui;

    const DEFAULT_STOP_BTN_HTML = `
        <svg class="size-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 10a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z"/></svg>
        Arrêter &amp; sauvegarder
    `;

    let originalPlayHtml = dom.btnPlayClient ? dom.btnPlayClient.innerHTML : '';
    let monitorInterval = null;
    let p2pStatusInterval = null;

    function setStopButtonSyncing(label = t('server.savingBtn')) {
        state.isServerSyncing = true;
        dom.stopOverlay.classList.remove('hidden');
        dom.consoleForm.classList.add('hidden');
        dom.btnStopSync.disabled = true;
        dom.btnStopSync.classList.add('opacity-70', 'cursor-not-allowed');
        dom.btnStopSync.classList.remove('bg-red-500/20', 'hover:bg-red-500', 'text-red-300', 'hover:text-white');
        dom.btnStopSync.classList.add('bg-amber-500/20', 'text-amber-300');
        dom.btnStopSync.innerHTML = `
            <span class="size-3 border-2 border-amber-300/30 border-t-amber-300 rounded-full animate-spin inline-block"></span>
            ${label}
        `;
    }

    function resetStopButton() {
        state.isServerSyncing = false;
        dom.btnStopSync.disabled = false;
        dom.btnStopSync.classList.remove('opacity-70', 'cursor-not-allowed', 'bg-amber-500/20', 'text-amber-300');
        dom.btnStopSync.classList.add('bg-red-500/20', 'hover:bg-red-500', 'text-red-300', 'hover:text-white');
        dom.btnStopSync.innerHTML = DEFAULT_STOP_BTN_HTML;
    }

    if (dom.btnStartServer) {
        dom.btnStartServer.addEventListener('click', async () => {
            if (!state.isUserLoggedIn || !state.hasAvailableModpack) return;
            dom.btnStartServer.disabled = true;
            dom.btnStartServer.style.opacity = '0.5';

            ui.updateProgress(5, t('p2p.checkingSsh'));

            const sshOk = await ui.ensureSshBeforeAction();
            if (!sshOk) {
                dom.progressContainer.classList.add('hidden');
                ui.updateStartServerButtonState();
                return;
            }

            ui.updateProgress(10, t('server.initHost'));

            const ram = dom.valServer.textContent;
            try {
                const res = await ipc.invoke('start-local-server', { serverRam: ram });
                if (res.success) {
                    ui.updateProgress(100, t('server.active'));
                    setTimeout(() => dom.progressContainer.classList.add('hidden'), 2000);
                    dom.stopOverlay.classList.remove('hidden');
                    dom.consoleForm.classList.remove('hidden');
                } else if (res && res.sshError) {
                    dom.progressContainer.classList.add('hidden');
                    state.sshConnected = false;
                    ui.showSshRequiredOverlay(res.sshError);
                    ui.updateStartServerButtonState();
                } else {
                    alert(res.message);
                    ui.updateStartServerButtonState();
                }
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
                ui.updateStartServerButtonState();
            }
        });
    }

    ipc.on('server-syncing', (_e, data) => {
        const label = data && data.phase === 'stopping' ? t('server.stoppingBtn') : t('server.savingBtn');
        setStopButtonSyncing(label);
        ui.updateProgress(85, label);
    });

    if (dom.btnStopSync) {
        dom.btnStopSync.addEventListener('click', async () => {
            if (state.isServerSyncing) return;
            if (!confirm(t('server.confirmStop'))) return;

            setStopButtonSyncing(t('server.stoppingBtn'));

            try {
                await ipc.invoke('stop-and-sync');
            } catch (e) {
                alert(t('server.stopError', { message: e.message }));
                resetStopButton();
                dom.consoleForm.classList.remove('hidden');
            }
        });
    }

    if (dom.btnPlayClient) {
        dom.btnPlayClient.addEventListener('click', async () => {
            if ((!state.isUserLoggedIn || !state.hasAvailableModpack) && !state.isGameRunning) return;
            if (state.isGameRunning) {
                if  (!confirm(t('play.confirmKill'))) return;
                dom.btnPlayClient.disabled = true;
                dom.btnPlayClient.innerHTML = `<span class="animate-pulse">${t('play.stopping')}</span>`;
                await ipc.invoke('kill-client');
                return;
            }

            dom.btnPlayClient.disabled = true;
            dom.btnPlayClient.innerHTML = `<span class="animate-pulse">${t('play.checkingSsh')}</span>`;

            const sshOk = await ui.ensureSshBeforeAction();
            if (!sshOk) {
                dom.progressContainer.classList.add('hidden');
                dom.btnPlayClient.innerHTML = originalPlayHtml;
                ui.updatePlayButtonState();
                return;
            }

            dom.btnPlayClient.innerHTML = `<span class="animate-pulse">${t('play.launching')}</span>`;

            const ram = dom.valClient.textContent;
            try {
                const res = await ipc.invoke('launch-client', { clientRam: ram });

                if (res && res.sshError) {
                    dom.progressContainer.classList.add('hidden');
                    state.isGameRunning = false;
                    dom.btnPlayClient.innerHTML = originalPlayHtml;
                    ui.updatePlayButtonState();
                    state.sshConnected = false;
                    ui.showSshRequiredOverlay(res.sshError);
                    return;
                }

                if (!res.success) {
                    throw new Error(res.message || 'Erreur inconnue au lancement.');
                }

                state.isGameRunning = true;
                dom.btnPlayClient.disabled = false;
                dom.btnPlayClient.innerHTML = `
                    <div class="bg-red-600 hover:bg-red-500 text-white font-semibold py-3.5 px-6 rounded-xl text-sm flex items-center justify-center gap-2.5 shadow-md shadow-red-950/50 transition-colors">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
                        <span>Arrêter le jeu</span>
                    </div>
                `;
                ui.updateProgress(100, t('play.gameRunning'));
            } catch (e) {
                alert(t('play.launchError', { message: e.message }));
                dom.btnPlayClient.innerHTML = originalPlayHtml;
                state.isGameRunning = false;
                ui.updatePlayButtonState();
            }
        });
    }

    ipc.on('client-launched', () => {
        ui.updateUninstallState();
    });

    ipc.on('client-closed', () => {
        state.isGameRunning = false;
        dom.btnPlayClient.innerHTML = originalPlayHtml;
        ui.updatePlayButtonState();
        ui.updateProgress(0, t('play.gameClosed'));
        setTimeout(() => dom.progressContainer.classList.add('hidden'), 2000);
    });

    ipc.on('server-stopped', () => {
        ui.updateProgress(100, t('server.sessionEnded'));
        setTimeout(() => dom.progressContainer.classList.add('hidden'), 2000);
        dom.stopOverlay.classList.add('hidden');
        dom.consoleForm.classList.add('hidden');
        ui.updateStartServerButtonState();
        resetStopButton();
        if (dom.serverTransferProgress) dom.serverTransferProgress.classList.add('hidden');
        alert(t('server.stoppedAndSaved'));
    });

    function startMonitoring() {
        if (monitorInterval) clearInterval(monitorInterval);

        const check = async () => {
            try {
                const maintenanceStatus = await ipc.invoke('check-maintenance-status');
                if (maintenanceStatus && maintenanceStatus.active && !state.maintenanceBypassed) {
                    if (dom.maintenanceView) dom.maintenanceView.classList.remove('hidden');
                    if (dom.maintenanceTimeDisplay) {
                        if (maintenanceStatus.time) {
                            (dom.maintenanceTimeDisplay.querySelector('[data-maint-time]') || dom.maintenanceTimeDisplay.querySelector('span')).textContent = maintenanceStatus.time;
                            dom.maintenanceTimeDisplay.classList.remove('hidden');
                        } else {
                            dom.maintenanceTimeDisplay.classList.add('hidden');
                        }
                    }
                } else {
                    if (dom.maintenanceView) dom.maintenanceView.classList.add('hidden');
                    if (maintenanceStatus && !maintenanceStatus.active) state.maintenanceBypassed = false;
                }

                const status = await ipc.invoke('check-lock-status');
                const isLocked = typeof status === 'object' ? status.locked : status;
                const isHost = typeof status === 'object' ? status.isHost : false;
                const isSyncing = typeof status === 'object' ? Boolean(status.isSyncing) : false;
                const hasSshError = typeof status === 'object' ? Boolean(status.sshError) : false;

                if (hasSshError) {
                    state.consecutiveSshErrors += 1;
                    if (state.consecutiveSshErrors >= 2) {
                        const ssh = await ipc.invoke('check-ssh-status');
                        if (!ssh || !ssh.connected) {
                            state.sshConnected = false;
                            ui.showSshRequiredOverlay(ssh || { badge: t('ssh.lostBadge'), message: t('ssh.lostMessage') });
                        } else {
                            state.consecutiveSshErrors = 0;
                        }
                    }
                } else {
                    state.consecutiveSshErrors = 0;
                }

                state.isServerLockedRemote = isLocked;

                if (isLocked) {
                    dom.statusLockText.textContent = hasSshError ? t('status.offline') : (isSyncing ? t('status.saving') : t('status.inSession'));
                    dom.statusLockText.classList.remove('text-green-400', 'text-white/60');
                    dom.statusLockText.classList.add('text-yellow-400');

                    ui.updateStartServerButtonState();

                    if (isHost) {
                        if (isSyncing && !state.isServerSyncing) {
                            setStopButtonSyncing(t('server.savingBtn'));
                        } else if (!isSyncing && dom.stopOverlay.classList.contains('hidden')) {
                            dom.stopOverlay.classList.remove('hidden');
                            dom.consoleForm.classList.remove('hidden');
                        }
                    }
                } else {
                    dom.statusLockText.textContent = (!state.hasAvailableModpack && !hasSshError) ? t('modpack.noneShort') : t('status.free');
                    dom.statusLockText.classList.remove('text-yellow-400', 'text-green-400');
                    dom.statusLockText.classList.add('text-white/60');

                    ui.updateStartServerButtonState();

                    if (!dom.stopOverlay.classList.contains('hidden')) {
                        dom.stopOverlay.classList.add('hidden');
                        dom.consoleForm.classList.add('hidden');
                    }
                }
            } catch (e) {
                dom.statusLockText.textContent = t('status.error');
            }
        };

        check();
        monitorInterval = setInterval(check, 5000);
    }

    function getCurrentModpackName() {
        return dom.mainModpackSelect ? dom.mainModpackSelect.value : null;
    }

    async function checkP2PStatus() {
        const activeModpackName = getCurrentModpackName();
        if (!activeModpackName) {
            if (dom.btnP2pJoin) dom.btnP2pJoin.disabled = true;
            const btnText = document.getElementById('p2p-join-btn-text');
            if (btnText) btnText.textContent = t('modpack.noneAvailable');
            return;
        }

        try {
            const topicCode = await ipc.invoke('check-p2p-status', activeModpackName);
            const btnText = document.getElementById('p2p-join-btn-text');
            if (topicCode) {
                dom.btnP2pJoin.disabled = false;
                if (btnText) {
                    btnText.textContent = topicCode === 'localhost-bypass'
                        ? t('p2p.joinOwn')
                        : t('p2p.joinSession');
                }
            } else {
                dom.btnP2pJoin.disabled = true;
                if (btnText) btnText.textContent = t('p2p.noSession');
            }
        } catch (e) {
            console.error('Erreur check p2p:', e);
        }
    }

    function startP2PPolling() {
        if (p2pStatusInterval) clearInterval(p2pStatusInterval);
        checkP2PStatus();
        p2pStatusInterval = setInterval(checkP2PStatus, 5000);
    }

    if (dom.btnP2pJoin) {
        dom.btnP2pJoin.addEventListener('click', async () => {
            const activeModpackName = getCurrentModpackName();
            if (!activeModpackName) return;

            dom.p2pJoinStatus.classList.remove('hidden');
            if (dom.p2pSuccessMsg) dom.p2pSuccessMsg.classList.add('hidden');
            dom.p2pJoinMsg.textContent = t('p2p.checkingSsh');
            dom.p2pJoinMsg.className = 'text-indigo-300 text-sm font-semibold animate-pulse';
            dom.btnP2pJoin.disabled = true;

            const sshOk = await ui.ensureSshBeforeAction();
            if (!sshOk) {
                dom.p2pJoinStatus.classList.add('hidden');
                checkP2PStatus();
                return;
            }

            dom.p2pJoinMsg.textContent = t('p2p.connectingHost');

            try {
                const res = await ipc.invoke('start-p2p-join', activeModpackName);
                dom.p2pJoinMsg.className = 'text-green-400 text-sm font-semibold text-center';

                if (res.method === 'Localhost') {
                    dom.p2pJoinMsg.textContent = t('p2p.connectedLocalhost');
                } else if (res.method === 'P2P') {
                    dom.p2pJoinMsg.textContent = t('p2p.connectedDirect');
                } else {
                    dom.p2pJoinMsg.textContent = res.forced
                        ? t('p2p.connectedRelayForced')
                        : t('p2p.connectedRelayFallback');
                }

                if (dom.p2pSuccessMsg) {
                    dom.p2pSuccessMsg.classList.remove('hidden');
                    setTimeout(() => dom.p2pSuccessMsg.classList.add('hidden'), 10000);
                }

                const fullAddress = res.port ? `${res.host}:${res.port}` : res.host;
                ui.appendGlobalLog(t('p2p.logConnected', { address: fullAddress }));
            } catch (error) {
                dom.p2pJoinMsg.className = 'text-red-400 text-sm font-semibold text-center';
                dom.p2pJoinMsg.textContent = t('p2p.failedPrefix', { message: error.message });
            } finally {
                checkP2PStatus();
            }
        });
    }

    ui.setStopButtonSyncing = setStopButtonSyncing;
    ui.resetStopButton = resetStopButton;
    ui.startMonitoring = startMonitoring;
    ui.getCurrentModpackName = getCurrentModpackName;
    ui.checkP2PStatus = checkP2PStatus;
    ui.startP2PPolling = startP2PPolling;
})(window.KoreUI);
