// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state, getFilePath, dirname, t } = ui;

    const admSavesList = document.getElementById('adm-saves-list');
    const admSavesBadge = document.getElementById('adm-saves-badge');
    const btnRefreshSaves = document.getElementById('btn-refresh-saves');
    const mpSaveUpload = document.getElementById('mp-save-upload');

    async function loadSavesList() {
        if (!admSavesList) return;
        if (!state.hasAvailableModpack) {
            if (admSavesBadge) admSavesBadge.classList.add('hidden');
            admSavesList.innerHTML = `<p class="text-center text-slate-400 text-xs pt-4">${t('admin.savesNoPack')}</p>`;
            return;
        }
        admSavesList.innerHTML = `<p class="text-center text-white/30 text-xs italic pt-4">${t('common.loadingDots')}</p>`;
        try {
            const res = await ipc.invoke('list-remote-saves');
            if (!res || !res.success) {
                throw new Error((res && res.message) || 'Impossible de lister les sauvegardes.');
            }
            const saves = Array.isArray(res.saves) ? res.saves : [];
            if (admSavesBadge) {
                if (res.activeVersion > 0) {
                    admSavesBadge.textContent = t('admin.savesActiveBadge', { version: res.activeVersion });
                    admSavesBadge.classList.remove('hidden');
                } else {
                    admSavesBadge.classList.add('hidden');
                }
            }
            admSavesList.innerHTML = '';
            if (saves.length === 0) {
                const p = document.createElement('p');
                p.className = 'text-center text-slate-400 text-xs pt-4';
                p.textContent = t('admin.savesEmpty');
                admSavesList.appendChild(p);
                return;
            }

            saves.forEach((save) => {
                const row = document.createElement('div');
                row.className = 'flex justify-between items-center gap-3 bg-white/5 p-2 rounded-lg hover:bg-white/10 transition-colors';

                const left = document.createElement('div');
                left.className = 'flex items-center gap-2 min-w-0';

                const nameSpan = document.createElement('span');
                nameSpan.className = 'text-xs text-white font-mono font-semibold';
                nameSpan.textContent = save.name;
                left.appendChild(nameSpan);

                if (save.isActive) {
                    const activeBadge = document.createElement('span');
                    activeBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
                    activeBadge.textContent = t('admin.savesActive');
                    left.appendChild(activeBadge);
                }

                const metaSpan = document.createElement('span');
                metaSpan.className = 'text-[11px] font-mono text-slate-400 truncate tabular-nums';
                const parts = [];
                if (save.sizeBytes !== null) parts.push(ui.formatFileSizeBytes(save.sizeBytes));
                if (save.fileCount !== null) parts.push(`${save.fileCount} fich.`);
                if (save.modifyTime) {
                    parts.push(new Date(save.modifyTime).toLocaleDateString(window.KoreI18n ? window.KoreI18n.getDateLocale() : 'en-US', { day: '2-digit', month: '2-digit', year: '2-digit' }));
                }
                metaSpan.textContent = parts.join(' • ');
                left.appendChild(metaSpan);

                const right = document.createElement('div');
                right.className = 'flex items-center gap-1.5 shrink-0';

                if (!save.isActive) {
                    const rollbackBtn = document.createElement('button');
                    rollbackBtn.type = 'button';
                    rollbackBtn.className = 'px-2.5 py-1 rounded-lg bg-indigo-500/20 hover:bg-indigo-600 text-indigo-200 hover:text-white text-[11px] font-semibold transition-colors';
                    rollbackBtn.textContent = t('admin.savesActivate');
                    rollbackBtn.title = t('admin.savesRollbackTitle', { name: save.name });
                    rollbackBtn.addEventListener('click', async () => {
                        if (!confirm(t('admin.savesRollbackConfirm', { name: save.name }))) return;
                        rollbackBtn.disabled = true;
                        try {
                            const r = await ipc.invoke('rollback-remote-save', save.id);
                            if (!r || !r.success) {
                                alert(t('common.errorPrefix', { message: (r && r.message) || t('admin.savesRollbackFailed') }));
                                rollbackBtn.disabled = false;
                                return;
                            }
                            alert(t('admin.savesRollbackDone', { name: save.name }));
                            await loadSavesList();
                        } catch (e) {
                            alert(t('common.errorPrefix', { message: e.message }));
                            rollbackBtn.disabled = false;
                        }
                    });
                    right.appendChild(rollbackBtn);

                    const delBtn = document.createElement('button');
                    delBtn.type = 'button';
                    delBtn.className = 'p-1 rounded-lg text-red-400 hover:text-white hover:bg-red-500/30 transition-colors';
                    delBtn.title = t('admin.modsDeleteTitle', { file: save.name });
                    delBtn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>';
                    delBtn.addEventListener('click', async () => {
                        if (!confirm(t('admin.savesDeleteConfirm', { name: save.name }))) return;
                        delBtn.disabled = true;
                        try {
                            const r = await ipc.invoke('delete-remote-save', save.id);
                            if (!r || !r.success) {
                                alert(t('common.errorPrefix', { message: (r && r.message) || t('admin.savesDeleteFailed') }));
                                delBtn.disabled = false;
                                return;
                            }
                            await loadSavesList();
                            ui.loadAdminDiskSpace().catch(() => {});
                        } catch (e) {
                            alert(t('common.errorPrefix', { message: e.message }));
                            delBtn.disabled = false;
                        }
                    });
                    right.appendChild(delBtn);
                }

                row.appendChild(left);
                row.appendChild(right);
                admSavesList.appendChild(row);
            });
        } catch (e) {
            admSavesList.innerHTML = '';
            const errP = document.createElement('p');
            errP.className = 'text-red-400 text-xs text-center pt-4';
            errP.textContent = t('common.errorPrefix', { message: e.message });
            admSavesList.appendChild(errP);
        }
    }

    if (btnRefreshSaves) btnRefreshSaves.addEventListener('click', loadSavesList);

    if (dom.btnUploadCustomSave && mpSaveUpload) {
        dom.btnUploadCustomSave.addEventListener('click', async () => {
            if (!state.hasAvailableModpack) return alert(t('modpack.noneCreated'));
            const files = mpSaveUpload.files;
            if (files.length === 0) return alert(t('admin.savesSelectFolder'));

            const absolute = getFilePath(files[0]);
            const sourcePath = dirname(absolute);

            if  (!confirm(t('admin.savesUploadConfirm', { path: sourcePath }))) return;

            dom.btnUploadCustomSave.disabled = true;
            dom.btnUploadCustomSave.innerHTML = t('common.sending');
            try {
                await ipc.invoke('upload-custom-save', sourcePath);
                alert(t('admin.savesUploadSuccess'));
                loadSavesList();
                ui.loadAdminDiskSpace().catch(() => {});
            } catch (e) { alert(t('common.errorPrefix', { message: e.message })); }
            dom.btnUploadCustomSave.disabled = false;
            dom.btnUploadCustomSave.innerHTML = t('common.send');
        });
    }

    ui.loadSavesList = loadSavesList;
})(window.KoreUI);
