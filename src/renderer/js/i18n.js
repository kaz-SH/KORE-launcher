// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

let currentLang = 'en';
let dict = { fr: {}, en: {} };

function normalize(lang) {
    if (typeof lang !== 'string') return 'en';
    const lower = lang.trim().toLowerCase();
    return lower === 'fr' ? 'fr' : 'en';
}

export function init(bundle) {
    if (bundle && typeof bundle === 'object') {
        if (bundle.dict && typeof bundle.dict === 'object') {
            dict = bundle.dict;
        }
        if (bundle.lang) {
            currentLang = normalize(bundle.lang);
        }
    }
    if (typeof document !== 'undefined' && document && document.documentElement) {
        document.documentElement.lang = currentLang;
    }
    return currentLang;
}

export function setLang(lang) {
    currentLang = normalize(lang);
    if (typeof document !== 'undefined' && document && document.documentElement) {
        document.documentElement.lang = currentLang;
    }
    if (typeof document !== 'undefined') {
        applyToDom(document);
    }
    return currentLang;
}

export function getLang() {
    return currentLang;
}

export function getDateLocale() {
    return currentLang === 'fr' ? 'fr-FR' : 'en-US';
}

export function t(key, params) {
    const active = dict[currentLang] || {};
    const fallbackEn = dict.en || {};
    const fallbackFr = dict.fr || {};
    let template = Object.prototype.hasOwnProperty.call(active, key)
        ? active[key]
        : Object.prototype.hasOwnProperty.call(fallbackEn, key)
            ? fallbackEn[key]
            : Object.prototype.hasOwnProperty.call(fallbackFr, key)
                ? fallbackFr[key]
                : key;

    if (params && typeof params === 'object') {
        template = String(template).replace(/\{(\w+)\}/g, (_match, name) => (
            Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : `{${name}}`
        ));
    }
    return template;
}

export function applyToDom(root) {
    const scope = root || (typeof document !== 'undefined' ? document : null);
    if (!scope || !scope.querySelectorAll) return;

    scope.querySelectorAll('[data-i18n]').forEach((el) => {
        const key = el.getAttribute('data-i18n');
        if (key) el.textContent = t(key);
    });
    scope.querySelectorAll('[data-i18n-html]').forEach((el) => {
        const key = el.getAttribute('data-i18n-html');
        if (key) el.innerHTML = t(key);
    });
    scope.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
        const key = el.getAttribute('data-i18n-placeholder');
        if (key) el.setAttribute('placeholder', t(key));
    });
    scope.querySelectorAll('[data-i18n-title]').forEach((el) => {
        const key = el.getAttribute('data-i18n-title');
        if (key) el.setAttribute('title', t(key));
    });
    scope.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
        const key = el.getAttribute('data-i18n-aria-label');
        if (key) el.setAttribute('aria-label', t(key));
    });
}

export function formatDate(ts) {
    return new Date(ts).toLocaleDateString(getDateLocale());
}

export function formatTime(ts) {
    return (ts ? new Date(ts) : new Date()).toLocaleTimeString(getDateLocale());
}
