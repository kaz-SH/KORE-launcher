// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state, t } = ui;

    const serverTransferBar = document.getElementById('server-transfer-bar');
    const serverTransferLabel = document.getElementById('server-transfer-label');
    const serverTransferFile = document.getElementById('server-transfer-file');
    const serverTransferStats = document.getElementById('server-transfer-stats');
    const serverTransferPercent = document.getElementById('server-transfer-percent');
    const serverTransferSpinner = document.getElementById('server-transfer-spinner');
    let serverTransferHideTimer = null;

    function appendGlobalLog(msg) {
        if (!dom.globalLogOutput) return;
        const div = document.createElement('div');
        div.textContent = `[${window.KoreI18n ? window.KoreI18n.formatTime() : new Date().toLocaleTimeString()}] ${msg}`;
        div.className = 'mb-1 border-b border-green-900/30';
        dom.globalLogOutput.appendChild(div);
        dom.globalLogOutput.scrollTop = dom.globalLogOutput.scrollHeight;
    }

    function formatBytesFr(bytes) {
        if (!bytes || bytes <= 0) return `0 ${t('units.b')}`;
        const units = [t('units.b'), t('units.kb'), t('units.mb'), t('units.gb')];
        const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
        const val = bytes / Math.pow(1024, i);
        return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
    }

    function updateProgress(percent, text) {
        if (state.isGameRunning) {
            text = t('play.gameRunning');
        }
        if (dom.progressContainer) dom.progressContainer.classList.remove('hidden');
        if (text && dom.progressText) dom.progressText.textContent = text;
    }

    function updateServerTransferUI(data) {
        if (!dom.serverTransferProgress) return;
        if (serverTransferHideTimer) {
            clearTimeout(serverTransferHideTimer);
            serverTransferHideTimer = null;
        }

        dom.serverTransferProgress.classList.remove('hidden');

        const percent = Math.max(0, Math.min(100, Number(data.percent) || 0));
        if (serverTransferBar) {
            serverTransferBar.style.width = `${percent}%`;
            if (percent >= 100) {
                serverTransferBar.classList.remove('from-indigo-500', 'to-violet-400');
                serverTransferBar.classList.add('from-emerald-500', 'to-teal-400');
            } else {
                serverTransferBar.classList.remove('from-emerald-500', 'to-teal-400');
                serverTransferBar.classList.add('from-indigo-500', 'to-violet-400');
            }
        }

        if (serverTransferLabel) {
            serverTransferLabel.textContent = data.label || (data.type === 'server-download' ? t('progress.serverDownload') : t('progress.serverUpload'));
        }
        if (serverTransferFile) {
            serverTransferFile.textContent = data.filename ? `(${data.filename})` : '';
        }
        if (serverTransferPercent) {
            serverTransferPercent.textContent = `${percent}%`;
            serverTransferPercent.className = percent >= 100
                ? 'text-xs font-mono font-bold text-emerald-400'
                : 'text-xs font-mono font-bold text-indigo-300';
        }
        if (serverTransferSpinner) {
            if (percent >= 100) serverTransferSpinner.classList.add('hidden');
            else serverTransferSpinner.classList.remove('hidden');
        }

        if (serverTransferStats) {
            const parts = [];
            if (data.totalBytes > 0) {
                parts.push(`${formatBytesFr(data.transferredBytes || 0)} / ${formatBytesFr(data.totalBytes)}`);
            } else if (data.total > 0) {
                parts.push(`${data.current || 0}/${data.total} fichiers`);
            }
            if (data.speedBytesPerSec > 0 && percent < 100) {
                parts.push(`${formatBytesFr(data.speedBytesPerSec)}/s`);
            }
            serverTransferStats.textContent = parts.join(' • ');
        }

        if (percent >= 100) {
            serverTransferHideTimer = setTimeout(() => {
                dom.serverTransferProgress.classList.add('hidden');
            }, 2500);
        }
    }

    ipc.on('log', (_e, msg) => {
        console.log('[Main]', msg);
        appendGlobalLog(msg);

        if (msg.includes('Connexion SSH')) updateProgress(20, t('progress.vaultCheck'));
        if (msg.includes('Téléchargement')) updateProgress(50, t('progress.fetchingData'));
        if (msg.includes('synchronisées')) updateProgress(80, t('progress.syncDone'));
        if (msg.includes('Démarrage')) updateProgress(90, t('progress.startingServer'));
        if (msg.includes('Serveur démarré')) updateProgress(100, t('progress.serverReady'));
    });

    ipc.on('server-log', (_e, msg) => {
        if (dom.consoleOutput) {
            const div = document.createElement('div');
            div.textContent = msg;
            dom.consoleOutput.appendChild(div);
            dom.consoleOutput.scrollTop = dom.consoleOutput.scrollHeight;
        }

        const adminConsoleEl = document.getElementById('admin-console');
        if (
            state.adminConsoleMode === 'local-host' &&
            dom.adminView && !dom.adminView.classList.contains('hidden') &&
            adminConsoleEl && !adminConsoleEl.classList.contains('hidden') &&
            dom.adminConsoleOutput &&
            typeof ui.appendAdminConsoleChunk === 'function'
        ) {
            ui.appendAdminConsoleChunk(msg);
        }
    });

    ipc.on('client-progress', (_e, data) => {
        updateProgress(data.percentage, `${data.step} (${data.current}/${data.total})`);
    });

    ipc.on('client-download-details', (_e, data) => {
        if (dom.progressText) dom.progressText.textContent = t('progress.dlFile', { filename: data.filename });
    });

    ipc.on('update-progress', (_e, data) => {
        const progressBar = document.getElementById('update-progress-bar');
        if (progressBar && data.total > 0) {
            const percent = Math.floor((data.transferred / data.total) * 100);
            progressBar.style.width = `${percent}%`;
        }
    });

    ipc.on('upload-progress', (_e, data) => {
        if (data.type === 'server-upload' || data.type === 'server-download') {
            updateServerTransferUI(data);
            return;
        }

        const percent = data.total > 0 ? Math.round((data.current / data.total) * 100) : 0;
        if (data.type === 'upload-mods') {
            const btn = document.getElementById('btn-upload-mods');
            if  (btn) btn.textContent = t('progress.clientPct', { percent, current: data.current, total: data.total });
        } else if (data.type === 'upload-server-mods') {
            const btn = document.getElementById('btn-upload-mods');
            if  (btn) btn.textContent = t('progress.serverPct', { percent, current: data.current, total: data.total });
        } else if (data.type === 'upload-save') {
            const btn = document.getElementById('btn-upload-custom-save');
            if  (btn) btn.textContent = t('progress.uploadPct', { percent, filename: data.filename });
        }
    });

    if (dom.btnDebugToggle && dom.debugOverlay) {
        dom.btnDebugToggle.addEventListener('click', () => dom.debugOverlay.classList.remove('hidden'));
    }
    if (dom.btnDebugClose && dom.debugOverlay) {
        dom.btnDebugClose.addEventListener('click', () => dom.debugOverlay.classList.add('hidden'));
    }

    if (dom.consoleForm && dom.consoleInput && dom.consoleOutput) {
        dom.consoleForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const cmd = dom.consoleInput.value.trim();
            if (cmd) {
                ipc.send('server-command', cmd);
                dom.consoleInput.value = '';

                const div = document.createElement('div');
                div.textContent = `> ${cmd}`;
                div.className = 'text-white/50';
                dom.consoleOutput.appendChild(div);
                dom.consoleOutput.scrollTop = dom.consoleOutput.scrollHeight;
            }
        });
    }

    ui.appendGlobalLog = appendGlobalLog;
    ui.formatBytesFr = formatBytesFr;
    ui.updateProgress = updateProgress;
    ui.updateServerTransferUI = updateServerTransferUI;
})(window.KoreUI);
