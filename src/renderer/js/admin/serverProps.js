// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, state, t } = ui;

    const tabPropsQuick = document.getElementById('tab-props-quick');
    const tabPropsRaw = document.getElementById('tab-props-raw');
    const panelPropsQuick = document.getElementById('panel-props-quick');
    const panelPropsRaw = document.getElementById('panel-props-raw');

    const srvPropsContext = document.getElementById('srv-props-context');
    const srvPropsEditor = document.getElementById('srv-props-editor');
    const btnRefreshServerProps = document.getElementById('btn-refresh-server-props');
    const btnSaveServerProps = document.getElementById('btn-save-server-props');
    const spDifficulty = document.getElementById('sp-difficulty');
    const spGamemode = document.getElementById('sp-gamemode');
    const spMaxPlayers = document.getElementById('sp-max-players');
    const spViewDistance = document.getElementById('sp-view-distance');
    const spPvp = document.getElementById('sp-pvp');
    const spAllowFlight = document.getElementById('sp-allow-flight');
    const spOnlineMode = document.getElementById('sp-online-mode');
    const spMotd = document.getElementById('sp-motd');

    let isSyncingProps = false;
    let currentPropsAvailable = false;

    function setServerPropsTab(mode) {
        if (!tabPropsQuick || !tabPropsRaw || !panelPropsQuick || !panelPropsRaw) return;
        if (mode === 'raw') {
            tabPropsRaw.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
            tabPropsQuick.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
            panelPropsQuick.classList.add('hidden');
            panelPropsRaw.classList.remove('hidden');
        } else {
            tabPropsQuick.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
            tabPropsRaw.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
            panelPropsRaw.classList.add('hidden');
            panelPropsQuick.classList.remove('hidden');
        }
    }

    function parsePropsMap(text) {
        const map = {};
        String(text || '').split(/\r?\n/).forEach((line) => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return;
            const eqIdx = trimmed.indexOf('=');
            if (eqIdx === -1) return;
            const key = trimmed.slice(0, eqIdx).trim();
            const val = trimmed.slice(eqIdx + 1).trim();
            map[key] = val;
        });
        return map;
    }

    function setPropValueInText(text, key, value) {
        const lines = String(text || '').split(/\r?\n/);
        const regex = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`);
        let found = false;
        const updated = lines.map((line) => {
            if (regex.test(line)) {
                found = true;
                return `${key}=${value}`;
            }
            return line;
        });
        if (!found) {
            if (updated.length > 0 && updated[updated.length - 1] !== '') updated.push(`${key}=${value}`);
            else updated[Math.max(0, updated.length - 1)] = `${key}=${value}`;
        }
        return updated.join('\n');
    }

    function syncQuickControlsFromEditor() {
        if (!srvPropsEditor || isSyncingProps) return;
        isSyncingProps = true;
        try {
            const map = parsePropsMap(srvPropsEditor.value);
            if (spDifficulty && map['difficulty']) spDifficulty.value = map['difficulty'];
            if (spGamemode && map['gamemode']) spGamemode.value = map['gamemode'];
            if (spMaxPlayers) spMaxPlayers.value = map['max-players'] || '';
            if (spViewDistance) spViewDistance.value = map['view-distance'] || '';
            if (spPvp) spPvp.checked = map['pvp'] !== 'false';
            if (spAllowFlight) spAllowFlight.checked = map['allow-flight'] === 'true';
            if (spOnlineMode) spOnlineMode.checked = map['online-mode'] !== 'false';
            if (spMotd) spMotd.value = map['motd'] || '';
        } finally {
            isSyncingProps = false;
        }
    }

    function bindQuickProp(el, key, reader) {
        if (!el) return;
        const evt = (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'number')) ? 'input' : 'change';
        el.addEventListener(evt, () => {
            if (!srvPropsEditor || isSyncingProps) return;
            isSyncingProps = true;
            try {
                srvPropsEditor.value = setPropValueInText(srvPropsEditor.value, key, reader(el));
            } finally {
                isSyncingProps = false;
            }
        });
    }

    function setServerPropsEnabled(enabled) {
        currentPropsAvailable = Boolean(enabled);
        [spDifficulty, spGamemode, spMaxPlayers, spViewDistance, spPvp, spAllowFlight, spOnlineMode, spMotd, srvPropsEditor, btnSaveServerProps].forEach((el) => {
            if (el) el.disabled = !enabled;
        });
    }

    async function loadServerProperties() {
        if (!srvPropsEditor) return;
        if (!state.hasAvailableModpack) {
            if (srvPropsContext) srvPropsContext.textContent = t('modpack.noneShort');
            srvPropsEditor.value = '';
            setServerPropsEnabled(false);
            return;
        }
        if (srvPropsContext) srvPropsContext.textContent = t('common.loading');
        setServerPropsEnabled(false);
        try {
            const res = await ipc.invoke('read-server-properties');
            if (!res || !res.success) {
                throw new Error((res && res.message) || 'Impossible de lire server.properties.');
            }
            if (res.saveVersion <= 0) {
                if (srvPropsContext) srvPropsContext.textContent = t('admin.propsNoSave');
                srvPropsEditor.value = '';
                setServerPropsEnabled(false);
                return;
            }
            if (srvPropsContext) {
                srvPropsContext.textContent = `${ui.getCurrentModpackName() || ''} • sauvegarde${res.saveVersion}${res.exists ? '' : t('common.newTag')}`;
            }
            srvPropsEditor.value = res.content || '';
            syncQuickControlsFromEditor();
            setServerPropsEnabled(true);
        } catch (e) {
            if (srvPropsContext) srvPropsContext.textContent = t('common.error');
            alert(t('admin.propsReadError', { message: e.message }));
        }
    }

    if (tabPropsQuick) tabPropsQuick.addEventListener('click', () => setServerPropsTab('quick'));
    if (tabPropsRaw) tabPropsRaw.addEventListener('click', () => setServerPropsTab('raw'));

    bindQuickProp(spDifficulty, 'difficulty', (el) => el.value);
    bindQuickProp(spGamemode, 'gamemode', (el) => el.value);
    bindQuickProp(spMaxPlayers, 'max-players', (el) => el.value.trim());
    bindQuickProp(spViewDistance, 'view-distance', (el) => el.value.trim());
    bindQuickProp(spPvp, 'pvp', (el) => (el.checked ? 'true' : 'false'));
    bindQuickProp(spAllowFlight, 'allow-flight', (el) => (el.checked ? 'true' : 'false'));
    bindQuickProp(spOnlineMode, 'online-mode', (el) => (el.checked ? 'true' : 'false'));
    bindQuickProp(spMotd, 'motd', (el) => el.value);

    if (srvPropsEditor) srvPropsEditor.addEventListener('input', syncQuickControlsFromEditor);
    if (btnRefreshServerProps) btnRefreshServerProps.addEventListener('click', loadServerProperties);

    if (btnSaveServerProps) {
        btnSaveServerProps.addEventListener('click', async () => {
            if (!currentPropsAvailable || !srvPropsEditor) return;
            const originalText = btnSaveServerProps.textContent;
            btnSaveServerProps.disabled = true;
            btnSaveServerProps.textContent = t('common.saving');
            try {
                const res = await ipc.invoke('save-server-properties', srvPropsEditor.value);
                if (!res || !res.success) {
                    alert(t('common.errorPrefix', { message: (res && res.message) || t('admin.propsSaveFailed') }));
                    return;
                }
                alert(t('admin.propsSaveDone', { version: res.saveVersion }));
            } catch (e) {
                alert(t('common.errorPrefix', { message: e.message }));
            } finally {
                btnSaveServerProps.textContent = originalText;
                btnSaveServerProps.disabled = !currentPropsAvailable;
            }
        });
    }

    ui.setServerPropsTab = setServerPropsTab;
    ui.loadServerProperties = loadServerProperties;
})(window.KoreUI);
