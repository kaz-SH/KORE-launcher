// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

import { init, t, applyToDom } from './i18n.js';

const form = document.getElementById('code-form');
const input = document.getElementById('code-input');
const btnCancel = document.getElementById('btn-cancel');
const errEl = document.getElementById('error-msg');

if (window.korePrompt && typeof window.korePrompt.getI18n === 'function') {
    window.korePrompt.getI18n().then((bundle) => {
        init(bundle);
        applyToDom(document);
    }).catch(() => {});
}

if (window.korePrompt) {
    window.korePrompt.onError((msg) => {
        if (errEl) errEl.textContent = msg || '';
    });
}

if (form && input) {
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        const val = input.value.trim();
        if (!val) {
            if (errEl) errEl.textContent = t('prompt.emptyError');
            input.focus();
            return;
        }
        window.korePrompt.submit(val);
    });
}

if (btnCancel) {
    btnCancel.addEventListener('click', () => window.korePrompt.cancel());
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && window.korePrompt) window.korePrompt.cancel();
});
