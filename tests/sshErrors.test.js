// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { classifySshError, isRecoverableNetworkError } = require('../src/main/sshErrors');

test('classifySshError classifies all main SSH failure categories', () => {
    assert.equal(
        classifySshError({ level: 'client-authentication', message: 'All configured authentication methods failed' }).reason,
        'auth-failed'
    );
    assert.equal(
        classifySshError({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:2222' }).reason,
        'connection-refused'
    );
    assert.equal(
        classifySshError({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND nope.invalid' }).reason,
        'dns-failed'
    );
    assert.equal(
        classifySshError({ code: 'ETIMEDOUT', message: 'Timed out while waiting for handshake' }).reason,
        'timeout'
    );
    assert.equal(
        classifySshError({ code: 'EHOSTUNREACH', message: 'connect EHOSTUNREACH' }).reason,
        'connection-refused'
    );
    assert.equal(
        classifySshError({ message: 'Something unexpected happened' }).reason,
        'unknown'
    );
});

test('isRecoverableNetworkError tolerates transient network errors only', () => {
    assert.equal(isRecoverableNetworkError({ code: 'ECONNRESET' }), true);
    assert.equal(isRecoverableNetworkError({ code: 'EPIPE' }), true);
    assert.equal(isRecoverableNetworkError({ code: 'ETIMEDOUT' }), true);
    assert.equal(isRecoverableNetworkError({ code: 'ERR_STREAM_DESTROYED' }), true);

    assert.equal(isRecoverableNetworkError(new TypeError('Cannot read properties of undefined')), false);
    assert.equal(isRecoverableNetworkError(new ReferenceError('foo is not defined')), false);
    assert.equal(isRecoverableNetworkError(null), false);
});
