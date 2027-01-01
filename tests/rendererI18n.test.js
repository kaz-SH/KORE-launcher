// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createFakeElement(attrs = {}) {
    return {
        textContent: '',
        innerHTML: '',
        attrs: { ...attrs },
        getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
        setAttribute(name, val) { this.attrs[name] = String(val); }
    };
}

function loadRendererI18n() {
    const els = {
        '[data-i18n]': [createFakeElement({ 'data-i18n': 'greeting' })],
        '[data-i18n-html]': [createFakeElement({ 'data-i18n-html': 'rich' })],
        '[data-i18n-placeholder]': [createFakeElement({ 'data-i18n-placeholder': 'hint' })],
        '[data-i18n-title]': [createFakeElement({ 'data-i18n-title': 'tip' })],
        '[data-i18n-aria-label]': [createFakeElement({ 'data-i18n-aria-label': 'aria' })]
    };

    const document = {
        documentElement: { lang: '' },
        querySelectorAll(selector) { return els[selector] || []; }
    };

    const sandbox = { window: {}, document };
    const code = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'renderer', 'js', 'i18n.js'), 'utf8');
    vm.runInNewContext(code, sandbox, { filename: 'src/renderer/js/i18n.js' });
    return { KoreI18n: sandbox.window.KoreI18n, document, els };
}

test('KoreI18n initializes, switches languages, interpolates, and falls back safely', () => {
    const { KoreI18n, document } = loadRendererI18n();
    KoreI18n.init({
        lang: 'fr',
        dict: {
            fr: { greeting: 'Bonjour {name}', onlyFr: 'Uniquement FR' },
            en: { greeting: 'Hello {name}', onlyEn: 'Only EN' }
        }
    });

    assert.equal(KoreI18n.getLang(), 'fr');
    assert.equal(KoreI18n.getDateLocale(), 'fr-FR');
    assert.equal(document.documentElement.lang, 'fr');
    assert.equal(KoreI18n.t('greeting', { name: 'Alex' }), 'Bonjour Alex');
    assert.equal(KoreI18n.t('onlyEn'), 'Only EN'); // fallback EN
    assert.equal(KoreI18n.t('unknown.key'), 'unknown.key'); // fallback raw key

    KoreI18n.setLang('en');
    assert.equal(KoreI18n.getLang(), 'en');
    assert.equal(KoreI18n.getDateLocale(), 'en-US');
    assert.equal(KoreI18n.t('greeting', { name: 'Alex' }), 'Hello Alex');
    assert.equal(KoreI18n.t('onlyFr'), 'Uniquement FR'); // fallback FR
});

test('KoreI18n.applyToDom updates all data-i18n* attributes cleanly', () => {
    const { KoreI18n, document, els } = loadRendererI18n();
    KoreI18n.init({
        lang: 'en',
        dict: {
            en: {
                greeting: 'Welcome',
                rich: '<strong>Hi</strong>',
                hint: 'Search...',
                tip: 'Tooltip text',
                aria: 'Close button'
            },
            fr: {}
        }
    });

    KoreI18n.applyToDom(document);
    assert.equal(els['[data-i18n]'][0].textContent, 'Welcome');
    assert.equal(els['[data-i18n-html]'][0].innerHTML, '<strong>Hi</strong>');
    assert.equal(els['[data-i18n-placeholder]'][0].attrs.placeholder, 'Search...');
    assert.equal(els['[data-i18n-title]'][0].attrs.title, 'Tooltip text');
    assert.equal(els['[data-i18n-aria-label]'][0].attrs['aria-label'], 'Close button');
});
