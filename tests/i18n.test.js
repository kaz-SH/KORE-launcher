// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const i18n = require('../src/i18n');

test('detectSystemLanguage detects French locales and defaults others to English', () => {
    assert.equal(i18n.detectSystemLanguage('fr'), 'fr');
    assert.equal(i18n.detectSystemLanguage('fr-FR'), 'fr');
    assert.equal(i18n.detectSystemLanguage('fr-CA'), 'fr');
    assert.equal(i18n.detectSystemLanguage('FR_BE'), 'fr');
    assert.equal(i18n.detectSystemLanguage('en-US'), 'en');
    assert.equal(i18n.detectSystemLanguage('de-DE'), 'en');
    assert.equal(i18n.detectSystemLanguage(''), 'en');
    assert.equal(i18n.detectSystemLanguage(null), 'en');
});

test('init & setLanguage persist choice in language.json and reload it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kore-i18n-test-'));
    try {
        assert.equal(i18n.init(dir, 'en-US'), 'en');
        assert.equal(i18n.setLanguage('fr'), 'fr');
        const saved = JSON.parse(fs.readFileSync(path.join(dir, 'language.json'), 'utf8'));
        assert.equal(saved.language, 'fr');

        // Reload ignores systemLocale when saved preference exists
        assert.equal(i18n.init(dir, 'en-GB'), 'fr');
        assert.equal(i18n.getLanguage(), 'fr');
        assert.equal(i18n.setLanguage('invalid'), 'fr');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('t() interpolates params and falls back safely for unknown keys', () => {
    const bundle = i18n.getBundle();
    assert.equal(bundle.dict.en['common.cancel'] !== undefined, true);
    assert.equal(bundle.dict.fr['common.cancel'] !== undefined, true);

    assert.equal(i18n.t('common.errorPrefix', { message: 'Boom' }, 'fr'), 'Erreur : Boom');
    assert.equal(i18n.t('common.errorPrefix', { message: 'Boom' }, 'en'), 'Error: Boom');
    assert.equal(i18n.t('does.not.exist', {}, 'en'), 'does.not.exist');
});

test('fr.json and en.json have identical key sets', () => {
    const frPath = path.resolve(__dirname, '..', 'src', 'i18n', 'locales', 'fr.json');
    const enPath = path.resolve(__dirname, '..', 'src', 'i18n', 'locales', 'en.json');
    const frKeys = Object.keys(JSON.parse(fs.readFileSync(frPath, 'utf8'))).sort();
    const enKeys = Object.keys(JSON.parse(fs.readFileSync(enPath, 'utf8'))).sort();

    const missingInEn = frKeys.filter((k) => !enKeys.includes(k));
    const missingInFr = enKeys.filter((k) => !frKeys.includes(k));

    assert.deepEqual(missingInEn, [], `Clés manquantes dans en.json : ${missingInEn.join(', ')}`);
    assert.deepEqual(missingInFr, [], `Clés manquantes dans fr.json : ${missingInFr.join(', ')}`);
});
