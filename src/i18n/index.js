// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

const fs = require('fs');
const path = require('path');

const SUPPORTED_LANGS = ['fr', 'en'];
const DEFAULT_LANG = 'en';

let dictionaries = { fr: {}, en: {} };
let currentLang = DEFAULT_LANG;
let storagePath = null;
let loaded = false;

function loadDictionaries() {
    if (loaded) return;
    for (const lang of SUPPORTED_LANGS) {
        const filePath = path.join(__dirname, 'locales', `${lang}.json`);
        try {
            dictionaries[lang] = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        } catch (err) {
            console.error(`[i18n] Failed to load locale "${lang}":`, err.message);
            dictionaries[lang] = {};
        }
    }
    loaded = true;
}

function normalizeLanguage(lang) {
    if (typeof lang !== 'string') return null;
    const lower = lang.trim().toLowerCase();
    if (lower === 'fr' || lower === 'en') return lower;
    return null;
}

function detectSystemLanguage(locale) {
    const raw = String(locale || '').trim().toLowerCase();
    if (/^fr(?:\b|[-_])/.test(raw)) {
        return 'fr';
    }
    return DEFAULT_LANG;
}

function init(userDataPath, systemLocale) {
    loadDictionaries();
    storagePath = userDataPath ? path.join(userDataPath, 'language.json') : null;

    if (storagePath && fs.existsSync(storagePath)) {
        try {
            const raw = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
            const saved = normalizeLanguage(raw && raw.language);
            if (saved) {
                currentLang = saved;
                return currentLang;
            }
        } catch (err) {
            console.error('[i18n] Failed to read saved language:', err.message);
        }
    }

    currentLang = detectSystemLanguage(systemLocale);
    return currentLang;
}

function getLanguage() {
    loadDictionaries();
    return currentLang;
}

function setLanguage(lang) {
    loadDictionaries();
    const valid = normalizeLanguage(lang);
    if (!valid) {
        return currentLang;
    }
    currentLang = valid;
    if (storagePath) {
        try {
            fs.writeFileSync(storagePath, JSON.stringify({ language: currentLang }, null, 2), 'utf8');
        } catch (err) {
            console.error('[i18n] Failed to persist language:', err.message);
        }
    }
    return currentLang;
}

function getBundle() {
    loadDictionaries();
    return { lang: currentLang, dict: dictionaries };
}

function t(key, params = {}, langOverride) {
    loadDictionaries();
    const lang = normalizeLanguage(langOverride) || currentLang;
    const table = dictionaries[lang] || {};
    let template = Object.prototype.hasOwnProperty.call(table, key)
        ? table[key]
        : Object.prototype.hasOwnProperty.call(dictionaries.en, key)
            ? dictionaries.en[key]
            : Object.prototype.hasOwnProperty.call(dictionaries.fr, key)
                ? dictionaries.fr[key]
                : key;

    if (params && typeof params === 'object') {
        template = String(template).replace(/\{(\w+)\}/g, (_match, name) => (
            Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : `{${name}}`
        ));
    }
    return template;
}

module.exports = {
    SUPPORTED_LANGS,
    DEFAULT_LANG,
    detectSystemLanguage,
    init,
    getLanguage,
    setLanguage,
    getBundle,
    t
};
