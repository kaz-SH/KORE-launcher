// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function createFakeElement(attrs = {}) {
    return {
        textContent: '',
        innerHTML: '',
        attrs: { ...attrs },
        getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
        setAttribute(name, val) { this.attrs[name] = String(val); }
    };
}

function createFakeDocument() {
    const els = {
        '[data-i18n]': [createFakeElement({ 'data-i18n': 'greeting' })],
        '[data-i18n-html]': [createFakeElement({ 'data-i18n-html': 'rich' })],
        '[data-i18n-placeholder]': [createFakeElement({ 'data-i18n-placeholder': 'hint' })],
        '[data-i18n-title]': [createFakeElement({ 'data-i18n-title': 'tip' })],
        '[data-i18n-aria-label]': [createFakeElement({ 'data-i18n-aria-label': 'aria' })]
    };

    const document = {
        documentElement: { lang: '' },
        getElementById() { return null; },
        querySelector() { return null; },
        querySelectorAll(selector) { return els[selector] || []; }
    };

    return { document, els };
}

test('renderer i18n ES module initializes, switches languages, interpolates, and falls back safely', async () => {
    const { document } = createFakeDocument();
    const prevDocument = globalThis.document;
    globalThis.document = document;
    try {
        const i18nUrl = pathToFileURL(path.resolve(__dirname, '..', 'src', 'renderer', 'js', 'i18n.js')).href;
        const i18n = await import(i18nUrl);

        i18n.init({
            lang: 'fr',
            dict: {
                fr: { greeting: 'Bonjour {name}', onlyFr: 'Uniquement FR' },
                en: { greeting: 'Hello {name}', onlyEn: 'Only EN' }
            }
        });

        assert.equal(i18n.getLang(), 'fr');
        assert.equal(i18n.getDateLocale(), 'fr-FR');
        assert.equal(document.documentElement.lang, 'fr');
        assert.equal(i18n.t('greeting', { name: 'Alex' }), 'Bonjour Alex');
        assert.equal(i18n.t('onlyEn'), 'Only EN'); // fallback EN
        assert.equal(i18n.t('unknown.key'), 'unknown.key'); // fallback raw key

        i18n.setLang('en');
        assert.equal(i18n.getLang(), 'en');
        assert.equal(i18n.getDateLocale(), 'en-US');
        assert.equal(i18n.t('greeting', { name: 'Alex' }), 'Hello Alex');
        assert.equal(i18n.t('onlyFr'), 'Uniquement FR'); // fallback FR
    } finally {
        if (prevDocument === undefined) delete globalThis.document;
        else globalThis.document = prevDocument;
    }
});

test('renderer i18n applyToDom updates all data-i18n* attributes cleanly', async () => {
    const { document, els } = createFakeDocument();
    const prevDocument = globalThis.document;
    globalThis.document = document;
    try {
        const i18nUrl = pathToFileURL(path.resolve(__dirname, '..', 'src', 'renderer', 'js', 'i18n.js')).href;
        const i18n = await import(i18nUrl);

        i18n.init({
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

        i18n.applyToDom(document);
        assert.equal(els['[data-i18n]'][0].textContent, 'Welcome');
        assert.equal(els['[data-i18n-html]'][0].innerHTML, '<strong>Hi</strong>');
        assert.equal(els['[data-i18n-placeholder]'][0].attrs.placeholder, 'Search...');
        assert.equal(els['[data-i18n-title]'][0].attrs.title, 'Tooltip text');
        assert.equal(els['[data-i18n-aria-label]'][0].attrs['aria-label'], 'Close button');
    } finally {
        if (prevDocument === undefined) delete globalThis.document;
        else globalThis.document = prevDocument;
    }
});

test('serverProps ES module parses and updates server.properties entries accurately', async () => {
    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    globalThis.window = {};
    globalThis.document = {
        documentElement: { lang: 'fr' },
        getElementById() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; }
    };
    try {
        const modUrl = pathToFileURL(path.resolve(__dirname, '..', 'src', 'renderer', 'js', 'admin', 'serverProps.js')).href;
        const { parsePropsMap, setPropValueInText } = await import(modUrl);

        const sample = [
            '#Minecraft server properties',
            'difficulty=normal',
            'max-players=10',
            'motd=A=B server'
        ].join('\n');

        assert.deepEqual(parsePropsMap(sample), {
            difficulty: 'normal',
            'max-players': '10',
            motd: 'A=B server'
        });

        const updated = setPropValueInText(sample, 'max-players', '20');
        assert.equal(parsePropsMap(updated)['max-players'], '20');
        assert.match(updated, /^#Minecraft server properties/m);

        const added = setPropValueInText(updated, 'pvp', 'false');
        assert.equal(parsePropsMap(added).pvp, 'false');

        const appendedToEmpty = setPropValueInText('', 'gamemode', 'survival');
        assert.equal(appendedToEmpty, 'gamemode=survival');
    } finally {
        if (prevDocument === undefined) delete globalThis.document;
        else globalThis.document = prevDocument;
        if (prevWindow === undefined) delete globalThis.window;
        else globalThis.window = prevWindow;
    }
});
