// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function () {
    'use strict';

    const bridge = window.koreApi;
    const ipc = {
        invoke: (channel, ...args) => bridge.invoke(channel, ...args),
        send: (channel, ...args) => bridge.send(channel, ...args),
        on: (channel, listener) => bridge.on(channel, listener)
    };

    const dom = {
        // Views
        viewLogin: document.getElementById('login-view'),
        viewDashboard: document.getElementById('dashboard-view'),
        adminView: document.getElementById('admin-view'),
        adminAuthView: document.getElementById('admin-auth-view'),
        maintenanceView: document.getElementById('maintenance-view'),

        // Login
        btnLogin: document.getElementById('btn-login'),
        loginLoader: document.getElementById('login-loader'),
        toggleOffline: document.getElementById('toggle-offline'),
        offlineForm: document.getElementById('offline-form'),
        btnLoginOffline: document.getElementById('btn-login-offline'),
        inputOfflinePseudo: document.getElementById('offline-pseudo'),

        // Nav & Profile
        navPlay: document.getElementById('nav-play'),
        navServer: document.getElementById('nav-server'),
        navSettings: document.getElementById('nav-settings'),
        btnLogout: document.getElementById('btn-logout'),
        btnProfile: document.getElementById('btn-profile'),
        profileDropdown: document.getElementById('profile-dropdown'),
        btnSidebarLogin: document.getElementById('btn-sidebar-login'),
        btnLoginClose: document.getElementById('btn-login-close'),
        profileName: document.getElementById('profile-name'),
        profileStatusDot: document.getElementById('profile-status-dot'),
        profileStatusText: document.getElementById('profile-status-text'),
        userAvatar: document.getElementById('user-avatar'),

        // Sections
        sectionPlay: document.getElementById('section-play'),
        sectionServer: document.getElementById('section-server'),

        // P2P
        btnP2pJoin: document.getElementById('btn-p2p-join'),
        p2pJoinStatus: document.getElementById('p2p-join-status'),
        p2pJoinMsg: document.getElementById('p2p-join-msg'),
        p2pSuccessMsg: document.getElementById('p2p-success-msg'),

        // SSH Required Overlay
        sshRequiredView: document.getElementById('ssh-required-view'),
        sshRequiredTitle: document.getElementById('ssh-required-title'),
        sshRequiredSubtitle: document.getElementById('ssh-required-subtitle'),
        sshRequiredBadge: document.getElementById('ssh-required-badge'),
        sshRequiredReason: document.getElementById('ssh-required-reason'),
        sshRequiredDetail: document.getElementById('ssh-required-detail'),
        btnSshLoadConfig: document.getElementById('btn-ssh-load-config'),
        btnSshRetry: document.getElementById('btn-ssh-retry'),

        // Actions
        btnStartServer: document.getElementById('btn-start-server'),
        btnStopSync: document.getElementById('btn-stop-sync'),
        stopOverlay: document.getElementById('stop-overlay'),
        btnPlayClient: document.getElementById('btn-play-client'),
        modpackVersionElement: document.querySelector('p.text-white\\/50 span'),

        // Consoles
        consoleOutput: document.getElementById('console-output'),
        consoleForm: document.getElementById('console-input-form'),
        consoleInput: document.getElementById('console-input'),
        globalLogOutput: document.getElementById('global-log-output'),
        debugOverlay: document.getElementById('debug-overlay'),
        btnDebugToggle: document.getElementById('btn-debug-toggle'),
        btnDebugClose: document.getElementById('btn-debug-close'),

        // Settings
        modalSettings: document.getElementById('settings-modal'),
        btnCloseSettings: document.getElementById('btn-close-settings'),
        sliderClient: document.getElementById('slider-ram-client'),
        valClient: document.getElementById('val-ram-client'),
        sliderServer: document.getElementById('slider-ram-server'),
        valServer: document.getElementById('val-ram-server'),
        btnLoadConfig: document.getElementById('btn-load-config'),

        // Status & Progress
        statusLockText: document.getElementById('status-lock-text'),
        progressContainer: document.getElementById('recreation-container'),
        progressText: document.getElementById('progress-text'),
        serverTransferProgress: document.getElementById('server-transfer-progress'),

        // Modpack selectors & shared admin refs
        mainModpackSelect: document.getElementById('main-modpack-select'),
        adminModpackSelect: document.getElementById('admin-modpack-select'),
        btnCreateModpack: document.getElementById('btn-create-modpack'),
        btnForceUnlockModpack: document.getElementById('btn-force-unlock-modpack'),
        inputNewModpack: document.getElementById('new-modpack-input'),
        inputNewModpackLoader: document.getElementById('new-modpack-loader'),
        btnUninstallPack: document.getElementById('btn-uninstall-pack'),
        btnOpenFolder: document.getElementById('btn-open-folder'),

        // Admin shared refs
        btnUpdateVersions: document.getElementById('btn-update-versions'),
        btnUploadMods: document.getElementById('btn-upload-mods'),
        btnRefreshMods: document.getElementById('btn-refresh-mods'),
        btnUploadCustomSave: document.getElementById('btn-upload-custom-save'),
        btnDeleteRemoteModpack: document.getElementById('btn-delete-remote-modpack'),
        mpLoaderSelect: document.getElementById('mp-loader-select'),
        mpMcVer: document.getElementById('mp-mc-ver'),
        mpForgeVer: document.getElementById('mp-forge-ver'),
        mpModpackVer: document.getElementById('mp-modpack-ver'),
        maintenanceTimeDisplay: document.getElementById('maintenance-time-display'),
        adminConsoleOutput: document.getElementById('admin-console-output')
    };

    // Window Controls (Dashboard & Login)
    document.querySelectorAll('.win-min').forEach((btn) => btn.addEventListener('click', () => ipc.send('window-min')));
    document.querySelectorAll('.win-max').forEach((btn) => btn.addEventListener('click', () => ipc.send('window-max')));
    document.querySelectorAll('.win-close').forEach((btn) => btn.addEventListener('click', () => ipc.send('window-close')));
    if (document.getElementById('win-min')) document.getElementById('win-min').addEventListener('click', () => ipc.send('window-min'));
    if (document.getElementById('win-max')) document.getElementById('win-max').addEventListener('click', () => ipc.send('window-max'));
    if (document.getElementById('win-close')) document.getElementById('win-close').addEventListener('click', () => ipc.send('window-close'));

    window.KoreUI = {
        bridge,
        ipc,
        t: (key, params) => (window.KoreI18n ? window.KoreI18n.t(key, params) : key),
        getFilePath: (file) => bridge.getPathForFile(file),
        dirname: (filePath) => bridge.dirname(filePath),
        dom,
        state: {
            isGameRunning: false,
            isUserLoggedIn: false,
            isServerLockedRemote: true,
            sshConnected: false,
            dashboardServicesStarted: false,
            consecutiveSshErrors: 0,
            hasAvailableModpack: false,
            isServerSyncing: false,
            maintenanceBypassed: false,
            adminConsoleMode: 'offline',
            adminConsoleLastContent: null,
            adminConsolePollTimer: null,
            activeModsTarget: 'client',
            currentProfile: null,
            lastSshOverlayInfo: null
        }
    };
})();
