// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state } = ui;

    function updateLanguageToggleUI() {
        const lang = window.KoreI18n ? window.KoreI18n.getLang() : 'en';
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
        if (window.KoreI18n) {
            window.KoreI18n.setLang(target);
        }
        updateLanguageToggleUI();

        // Rafraîchir les libellés dynamiques en direct sans recharger la fenêtre
        ui.updateAuthUI(state.currentProfile);
        ui.updatePlayButtonState();
        ui.updateStartServerButtonState();
        ui.refreshSshSecurityBadges();
        ui.updateModsTargetUI();
        ui.updateUninstallState();
        ui.checkP2PStatus();
        if (dom.mpLoaderSelect) ui.applyLoaderLabel(dom.mpLoaderSelect.value);
        if (dom.sshRequiredView && !dom.sshRequiredView.classList.contains('hidden')) {
            ui.checkAndApplySshGate();
        }
        if (dom.adminView && !dom.adminView.classList.contains('hidden')) {
            ui.refreshMaintenanceButton();
            ui.refreshForceSshButton();
            ui.loadAdminDiskSpace();
            ui.loadActiveAdminTabContent(ui.getActiveAdminTabId());
        }
    }

    const btnLangFr = document.getElementById('btn-lang-fr');
    const btnLangEn = document.getElementById('btn-lang-en');
    const btnSshLangToggle = document.getElementById('btn-ssh-lang-toggle');
    if (btnLangFr) btnLangFr.addEventListener('click', () => switchLanguage('fr'));
    if (btnLangEn) btnLangEn.addEventListener('click', () => switchLanguage('en'));
    if (btnSshLangToggle) {
        btnSshLangToggle.addEventListener('click', () => {
            const next = (window.KoreI18n && window.KoreI18n.getLang() === 'fr') ? 'en' : 'fr';
            switchLanguage(next);
        });
    }

    async function bootstrapLauncher() {
        try {
            const bundle = await ipc.invoke('get-i18n');
            if (window.KoreI18n) {
                window.KoreI18n.init(bundle);
                window.KoreI18n.applyToDom(document);
            }
        } catch (_) {}
        updateLanguageToggleUI();
        ui.updateAuthUI(null);
        ui.loadAppVersion();
        ui.refreshSshSecurityBadges();
        ui.checkAndApplySshGate();
    }

    ui.updateLanguageToggleUI = updateLanguageToggleUI;
    ui.switchLanguage = switchLanguage;

    bootstrapLauncher();
})(window.KoreUI);
