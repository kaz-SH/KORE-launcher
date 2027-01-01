// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, getFilePath, t } = ui;

    const luFilesList = document.getElementById('lu-files-list');
    const luLatestBadge = document.getElementById('lu-latest-badge');
    const btnRefreshUpdates = document.getElementById('btn-refresh-updates');
    const luFileUpload = document.getElementById('lu-file-upload');
    const btnUploadLauncherUpdate = document.getElementById('btn-upload-launcher-update');
    const luUploadProgress = document.getElementById('lu-upload-progress');
    const luUploadLabel = document.getElementById('lu-upload-label');
    const luUploadStats = document.getElementById('lu-upload-stats');
    const luUploadPercent = document.getElementById('lu-upload-percent');
    const luUploadBar = document.getElementById('lu-upload-bar');

    async function loadLauncherUpdatesList() {
        if (!luFilesList) return;
        luFilesList.innerHTML = `<p class="text-center text-white/30 text-xs italic pt-4">${t('common.loadingDots')}</p>`;
        try {
            const res = await ipc.invoke('list-launcher-updates');
            if (!res || !res.success) {
                throw new Error((res && res.message) || 'Impossible de lire launcher_update/.');
            }

            const files = Array.isArray(res.files) ? res.files : [];
            if (luLatestBadge) {
                if (res.latestVersion) {
                    luLatestBadge.textContent = t('admin.updLatestBadge', { version: res.latestVersion });
                    luLatestBadge.classList.remove('hidden');
                } else {
                    luLatestBadge.classList.add('hidden');
                }
            }

            luFilesList.innerHTML = '';
            if (files.length === 0) {
                const p = document.createElement('p');
                p.className = 'text-center text-slate-400 text-xs pt-4';
                p.textContent = t('admin.updEmpty');
                luFilesList.appendChild(p);
                return;
            }

            files.forEach((file) => {
                const row = document.createElement('div');
                row.className = 'flex justify-between items-center gap-3 bg-white/5 p-2 rounded-lg hover:bg-white/10 transition-colors group';

                const left = document.createElement('div');
                left.className = 'flex items-center gap-2 min-w-0';

                const nameSpan = document.createElement('span');
                nameSpan.className = 'text-xs text-white font-mono truncate max-w-[230px]';
                nameSpan.title = file.name;
                nameSpan.textContent = file.name;
                left.appendChild(nameSpan);

                const badge = document.createElement('span');
                if (file.name === res.latestFilename && file.version) {
                    badge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
                    badge.textContent = t('admin.updActiveBadge', { version: file.version });
                } else if (file.isValidFormat && file.version) {
                    badge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300';
                    badge.textContent = `v${file.version}`;
                } else {
                    badge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300';
                    badge.textContent = t('admin.updUnrecognized');
                }
                left.appendChild(badge);

                const right = document.createElement('div');
                right.className = 'flex items-center gap-2.5 shrink-0';

                const sizeSpan = document.createElement('span');
                sizeSpan.className = 'text-[11px] font-mono text-slate-400 tabular-nums';
                sizeSpan.textContent = ui.formatFileSizeBytes(file.size);
                right.appendChild(sizeSpan);

                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'text-red-400 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity';
                delBtn.title = t('admin.modsDeleteTitle', { file: file.name });
                delBtn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>';

                delBtn.addEventListener('click', async () => {
                    if (!confirm(t('admin.updDeleteConfirm', { name: file.name }))) return;
                    delBtn.disabled = true;
                    try {
                        const delRes = await ipc.invoke('delete-launcher-update', file.name);
                        if (!delRes || !delRes.success) {
                            alert(t('common.errorPrefix', { message: (delRes && delRes.message) || t('admin.savesDeleteFailed') }));
                            delBtn.disabled = false;
                            return;
                        }
                        await loadLauncherUpdatesList();
                        ui.loadAdminDiskSpace().catch(() => {});
                    } catch (e) {
                        alert('Erreur : ' + e.message);
                        delBtn.disabled = false;
                    }
                });

                right.appendChild(delBtn);
                row.appendChild(left);
                row.appendChild(right);
                luFilesList.appendChild(row);
            });
        } catch (e) {
            luFilesList.innerHTML = '';
            const errP = document.createElement('p');
            errP.className = 'text-red-400 text-xs text-center pt-4';
            errP.textContent = t('common.errorPrefix', { message: e.message });
            luFilesList.appendChild(errP);
        }
    }

    if (btnRefreshUpdates) btnRefreshUpdates.addEventListener('click', loadLauncherUpdatesList);

    ipc.on('launcher-update-upload-progress', (_e, data) => {
        if (!luUploadProgress || !data) return;
        luUploadProgress.classList.remove('hidden');
        const percent = Math.max(0, Math.min(100, Number(data.percent) || 0));
        if (luUploadLabel) luUploadLabel.textContent = t('admin.updUploadLabel', { filename: data.filename || t('admin.updExecutableFallback') });
        if (luUploadPercent) luUploadPercent.textContent = `${percent}%`;
        if (luUploadBar) luUploadBar.style.width = `${percent}%`;
        if (luUploadStats) {
            const speedMb = ((Number(data.speedBytesPerSec) || 0) / (1024 * 1024)).toFixed(1);
            luUploadStats.textContent = `${ui.formatFileSizeBytes(data.transferred)} / ${ui.formatFileSizeBytes(data.total)} • ${speedMb} ${t('units.mbPerSec')}`;
        }
    });

    if (btnUploadLauncherUpdate) {
        btnUploadLauncherUpdate.addEventListener('click', async () => {
            const file = luFileUpload && luFileUpload.files && luFileUpload.files[0];
            if (!file) return alert(t('admin.updSelectExe'));

            const filePath = getFilePath(file);
            if (!filePath) return alert(t('admin.updPathError'));

            const filename = file.name || filePath.split(/[\\/]/).pop();
            if (!filename.toLowerCase().endsWith('.exe')) {
                return alert(t('admin.updExeOnly'));
            }

            if (!/^KORE-Setup-([\d\.]+)\.exe$/.test(filename)) {
                const proceed = confirm(
                    `Le nom "${filename}" ne respecte pas le format attendu "KORE-Setup-X.Y.Z.exe".\n` +
                    t('admin.updNameWarning')
                );
                if (!proceed) return;
            }

            const originalText = btnUploadLauncherUpdate.textContent;
            btnUploadLauncherUpdate.disabled = true;
            if (luFileUpload) luFileUpload.disabled = true;
            btnUploadLauncherUpdate.textContent = t('common.sending');
            if (luUploadProgress) luUploadProgress.classList.remove('hidden');
            if (luUploadPercent) luUploadPercent.textContent = '0%';
            if (luUploadBar) luUploadBar.style.width = '0%';
            if (luUploadLabel) luUploadLabel.textContent = t('admin.updPreparing', { filename });
            if (luUploadStats) luUploadStats.textContent = '';

            try {
                const res = await ipc.invoke('upload-launcher-update', filePath);
                if (!res || !res.success) {
                    alert(t('admin.modsUploadError', { message: (res && res.message) || t('admin.updUploadFailed') }));
                } else {
                    alert(t('admin.updUploadDone', { filename: res.filename }));
                    if (luFileUpload) luFileUpload.value = '';
                    await loadLauncherUpdatesList();
                    ui.loadAdminDiskSpace().catch(() => {});
                }
            } catch (e) {
                alert(t('admin.modsUploadError', { message: e.message }));
            } finally {
                btnUploadLauncherUpdate.disabled = false;
                if (luFileUpload) luFileUpload.disabled = false;
                btnUploadLauncherUpdate.textContent = originalText;
                setTimeout(() => {
                    if (luUploadProgress && !btnUploadLauncherUpdate.disabled) {
                        luUploadProgress.classList.add('hidden');
                    }
                }, 2000);
            }
        });
    }

    ui.loadLauncherUpdatesList = loadLauncherUpdatesList;
})(window.KoreUI);
