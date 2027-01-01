// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state, getFilePath, t } = ui;

    const modsList = document.getElementById('mp-mods-list');
    const tabModsClient = document.getElementById('tab-mods-client');
    const tabModsServer = document.getElementById('tab-mods-server');
    const mpModsContext = document.getElementById('mp-mods-context');
    const mpModsSearch = document.getElementById('mp-mods-search');
    const mpModsUpload = document.getElementById('mp-mods-upload');

    function updateModsTargetUI() {
        if (tabModsClient && tabModsServer) {
            if (state.activeModsTarget === 'client') {
                tabModsClient.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
                tabModsServer.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
            } else {
                tabModsServer.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
                tabModsClient.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
            }
        }
        if (dom.btnUploadMods && !dom.btnUploadMods.disabled) {
            dom.btnUploadMods.textContent = state.activeModsTarget === 'server' ? t('admin.modsUploadServer') : t('admin.modsUploadClient');
        }
    }

    function applyModsFilter() {
        if (!modsList) return;
        const query = mpModsSearch ? mpModsSearch.value.trim().toLowerCase() : '';
        const rows = modsList.querySelectorAll('.mod-row-item');
        rows.forEach((row) => {
            const name = row.dataset.modName || '';
            row.classList.toggle('hidden', Boolean(query && !name.includes(query)));
        });
    }

    async function loadModsList() {
        if (!modsList) return;
        if (!state.hasAvailableModpack) {
            if (mpModsContext) mpModsContext.textContent = '';
            modsList.innerHTML = `<p class="text-center text-slate-400 text-xs pt-4">${t('admin.modsEmptyNoPack')}</p>`;
            return;
        }
        modsList.innerHTML = `<p class="text-center text-white/30 text-xs italic pt-4">${t('common.loadingDots')}</p>`;
        try {
            let list = [];
            if (state.activeModsTarget === 'server') {
                const res = await ipc.invoke('list-remote-server-mods');
                list = (res && Array.isArray(res.mods)) ? res.mods : [];
                if (mpModsContext) {
                    mpModsContext.textContent = res && res.saveVersion > 0
                        ? `sauvegarde${res.saveVersion} (${list.length})`
                        : 'Aucune sauvegarde';
                }
                if (!res || res.saveVersion <= 0) {
                    modsList.innerHTML = `<p class="text-center text-amber-300/80 text-xs pt-4">${t('admin.modsEmptyNoSave')}</p>`;
                    return;
                }
            } else {
                list = await ipc.invoke('list-remote-mods');
                if (mpModsContext) mpModsContext.textContent = `(${list.length})`;
            }

            modsList.innerHTML = '';
            if (list.length === 0) {
                const emptyMsg = state.activeModsTarget === 'server' ? t('admin.modsNoneServer') : t('admin.modsNoneClient');
                const p = document.createElement('p');
                p.className = 'text-center text-white/30 text-xs pt-4';
                p.textContent = emptyMsg;
                modsList.appendChild(p);
                return;
            }

            const targetLabel = state.activeModsTarget === 'server' ? t('admin.modsTargetServer') : t('admin.modsTargetClient');
            const deleteChannel = state.activeModsTarget === 'server' ? 'delete-remote-server-mod' : 'delete-remote-mod';

            list.forEach((file) => {
                const div = document.createElement('div');
                div.className = 'mod-row-item flex justify-between items-center bg-white/5 px-3 py-2 rounded-lg hover:bg-white/10 transition-colors group';
                div.dataset.modName = String(file).toLowerCase();

                const nameSpan = document.createElement('span');
                nameSpan.className = 'text-xs text-white truncate max-w-[420px]';
                nameSpan.title = file;
                nameSpan.textContent = file;

                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'text-red-400 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity';
                delBtn.title = t('admin.modsDeleteTitle', { file });
                delBtn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>';

                delBtn.addEventListener('click', async () => {
                    if (!confirm(t('admin.modsDeleteConfirm', { file, target: targetLabel }))) return;
                    try {
                        await ipc.invoke(deleteChannel, file);
                        div.remove();
                    } catch (e) {
                        alert(t('common.errorPrefix', { message: e.message }));
                    }
                });

                div.appendChild(nameSpan);
                div.appendChild(delBtn);
                modsList.appendChild(div);
            });
            applyModsFilter();
        } catch (e) {
            modsList.innerHTML = '';
            const errP = document.createElement('p');
            errP.className = 'text-red-400 text-xs text-center pt-4';
            errP.textContent = t('common.errorPrefix', { message: e.message });
            modsList.appendChild(errP);
        }
    }

    async function handleModsUpload(mode) {
        if (!state.hasAvailableModpack) return alert(t('modpack.noneCreated'));
        const files = mpModsUpload.files;
        if (files.length === 0) return alert(t('admin.modsNoFiles'));

        const filePaths = Array.from(files).map((f) => getFilePath(f)).filter(Boolean);
        if (filePaths.length === 0) return alert(t('admin.modsPathError'));

        dom.btnUploadMods.disabled = true;
        dom.btnUploadMods.textContent = t('common.sending');

        try {
            if (mode === 'server') {
                await ipc.invoke('upload-server-mods', filePaths);
                alert(t('admin.modsUploadServerSuccess'));
            } else {
                await ipc.invoke('upload-mods', filePaths);
                alert(t('admin.modsUploadClientSuccess'));
            }
            mpModsUpload.value = '';
            loadModsList();
        } catch (e) {
            alert(t('admin.modsUploadError', { message: e.message }));
        }

        dom.btnUploadMods.disabled = false;
        updateModsTargetUI();
    }

    if (tabModsClient) {
        tabModsClient.addEventListener('click', () => {
            if (state.activeModsTarget === 'client') return;
            state.activeModsTarget = 'client';
            updateModsTargetUI();
            loadModsList();
        });
    }

    if (tabModsServer) {
        tabModsServer.addEventListener('click', () => {
            if (state.activeModsTarget === 'server') return;
            state.activeModsTarget = 'server';
            updateModsTargetUI();
            loadModsList();
        });
    }

    if (mpModsSearch) mpModsSearch.addEventListener('input', applyModsFilter);
    if (dom.btnRefreshMods) dom.btnRefreshMods.addEventListener('click', loadModsList);
    if (dom.btnUploadMods) dom.btnUploadMods.addEventListener('click', () => handleModsUpload(state.activeModsTarget));

    ui.updateModsTargetUI = updateModsTargetUI;
    ui.loadModsList = loadModsList;
    ui.applyModsFilter = applyModsFilter;
    ui.handleModsUpload = handleModsUpload;
})(window.KoreUI);
