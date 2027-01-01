// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ipc, dom, state, initWindowControls } from './state.js';
import { init as initI18n, setLang, getLang, applyToDom } from './i18n.js';
import { startSplashSequence } from './splash.js';
import { initLogging } from './logging.js';
import {
    initViews,
    updateAuthUI,
    updatePlayButtonState,
    updateStartServerButtonState,
    loadAppVersion,
    checkAndApplySshGate,
    updateUninstallState
} from './views.js';
import { initSettings, refreshSshSecurityBadges, resetLoginModalState } from './settings.js';
import { initGame, startMonitoring, startP2PPolling, checkP2PStatus } from './game.js';
import { initAdminMods, updateModsTargetUI } from './admin/mods.js';
import { initAdminSaves } from './admin/saves.js';
import { initAdminServerProps } from './admin/serverProps.js';
import { initAdminUpdates } from './admin/updates.js';
import { initAdminConsole, appendAdminConsoleChunk } from './admin/console.js';
import {
    initAdminPanel,
    loadAdminDiskSpace,
    getActiveAdminTabId,
    loadActiveAdminTabContent,
    applyLoaderLabel,
    refreshMaintenanceButton,
    refreshForceSshButton
} from './admin/panel.js';

function updateLanguageToggleUI() {
    const lang = getLang();
    const btnFr = document.getElementById('btn-lang-fr');
    const btnEn = document.getElementById('btn-lang-en');
    const btnSshLang = document.getElementById('btn-ssh-lang-toggle');
    const activeCls = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
    const idleCls = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
    if (btnFr) btnFr.className = lang === 'fr' ? activeCls : idleCls;
    if (btnEn) btnEn.className = lang === 'en' ? activeCls : idleCls;
    if (btnSshLang) btnSshLang.textContent = lang === 'fr' ? 'EN' : 'FR';
}

async function switchLanguage(lang) {
    const target = lang === 'fr' ? 'fr' : 'en';
    try {
        await ipc.invoke('set-language', target);
    } catch (_) {}
    setLang(target);
    updateLanguageToggleUI();

    // Rafraîchir les libellés dynamiques en direct sans recharger la fenêtre
    updateAuthUI(state.currentProfile);
    updatePlayButtonState();
    updateStartServerButtonState();
    refreshSshSecurityBadges();
    updateModsTargetUI();
    updateUninstallState();
    checkP2PStatus();
    if (dom.mpLoaderSelect) applyLoaderLabel(dom.mpLoaderSelect.value);
    if (dom.sshRequiredView && !dom.sshRequiredView.classList.contains('hidden')) {
        checkAndApplySshGate();
    }
    if (dom.adminView && !dom.adminView.classList.contains('hidden')) {
        refreshMaintenanceButton();
        refreshForceSshButton();
        loadAdminDiskSpace();
        loadActiveAdminTabContent(getActiveAdminTabId());
    }
}

function initLanguageControls() {
    const btnLangFr = document.getElementById('btn-lang-fr');
    const btnLangEn = document.getElementById('btn-lang-en');
    const btnSshLangToggle = document.getElementById('btn-ssh-lang-toggle');
    if (btnLangFr) btnLangFr.addEventListener('click', () => switchLanguage('fr'));
    if (btnLangEn) btnLangEn.addEventListener('click', () => switchLanguage('en'));
    if (btnSshLangToggle) {
        btnSshLangToggle.addEventListener('click', () => {
            switchLanguage(getLang() === 'fr' ? 'en' : 'fr');
        });
    }
}

async function bootstrapLauncher() {
    try {
        const bundle = await ipc.invoke('get-i18n');
        initI18n(bundle);
        applyToDom(document);
    } catch (_) {}
    updateLanguageToggleUI();
    updateAuthUI(null);
    loadAppVersion();
    refreshSshSecurityBadges();
    checkAndApplySshGate();
}

initWindowControls();
initLogging({ onServerLog: appendAdminConsoleChunk });
initViews({
    refreshSshSecurityBadges,
    resetLoginModalState,
    startMonitoring,
    startP2PPolling,
    checkP2PStatus
});
initSettings();
initGame();
initAdminMods();
initAdminSaves({ onDiskChanged: () => loadAdminDiskSpace().catch(() => {}) });
initAdminServerProps();
initAdminUpdates({ onDiskChanged: () => loadAdminDiskSpace().catch(() => {}) });
initAdminConsole();
initAdminPanel();
initLanguageControls();
startSplashSequence();
bootstrapLauncher();
