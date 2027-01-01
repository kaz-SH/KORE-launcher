// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function () {
    'use strict';

    let currentLang = 'en';
    let dict = { fr: {}, en: {} };

    function normalize(lang) {
        if (typeof lang !== 'string') return 'en';
        const lower = lang.trim().toLowerCase();
        return lower === 'fr' ? 'fr' : 'en';
    }

    function init(bundle) {
        if (bundle && typeof bundle === 'object') {
            if (bundle.dict && typeof bundle.dict === 'object') {
                dict = bundle.dict;
            }
            if (bundle.lang) {
                currentLang = normalize(bundle.lang);
            }
        }
        if (document && document.documentElement) {
            document.documentElement.lang = currentLang;
        }
        return currentLang;
    }

    function setLang(lang) {
        currentLang = normalize(lang);
        if (document && document.documentElement) {
            document.documentElement.lang = currentLang;
        }
        applyToDom(document);
        return currentLang;
    }

    function getLang() {
        return currentLang;
    }

    function getDateLocale() {
        return currentLang === 'fr' ? 'fr-FR' : 'en-US';
    }

    function t(key, params) {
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

    function applyToDom(root) {
        const scope = root || document;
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

    function formatDate(ts) {
        return new Date(ts).toLocaleDateString(getDateLocale());
    }

    function formatTime(ts) {
        return (ts ? new Date(ts) : new Date()).toLocaleTimeString(getDateLocale());
    }

    window.KoreI18n = {
        init,
        setLang,
        getLang,
        getDateLocale,
        t,
        applyToDom,
        formatDate,
        formatTime
    };
})();
