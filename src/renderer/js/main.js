// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    function bootstrapLauncher() {
        ui.updateAuthUI(null);
        ui.loadAppVersion();
        ui.refreshSshSecurityBadges();
        ui.checkAndApplySshGate();
    }

    bootstrapLauncher();
})(window.KoreUI);
