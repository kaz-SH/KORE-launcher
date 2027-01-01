// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const i18n = require('../i18n');

const RECOVERABLE_NETWORK_CODES = new Set([
    'ECONNRESET',
    'EPIPE',
    'ETIMEDOUT',
    'ECONNREFUSED',
    'ECONNABORTED',
    'ERR_STREAM_DESTROYED'
]);

/**
 * Indique si une erreur réseau transitoire peut être tolérée sans arrêter le processus principal.
 */
function isRecoverableNetworkError(err) {
    if (!err || typeof err !== 'object') return false;
    const code = typeof err.code === 'string' ? err.code : '';
    return RECOVERABLE_NETWORK_CODES.has(code);
}

/**
 * Traduit une erreur SSH/SFTP brute en diagnostic lisible en français pour l'interface.
 */
function classifySshError(err) {
    const raw = (err && err.message) ? err.message : String(err || '');
    const code = (err && err.code) ? String(err.code) : '';
    const level = (err && err.level) ? String(err.level) : '';

    if (
        level === 'client-authentication' ||
        /All configured authentication methods failed|authentication|permission denied|parse private key|passphrase|bad decrypt/i.test(raw)
    ) {
        return {
            reason: 'auth-failed',
            badge: i18n.t('ssh.authFailedBadge'),
            message: i18n.t('ssh.authFailedMessage'),
            detail: raw
        };
    }

    if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || /Timed out|timeout/i.test(raw)) {
        return {
            reason: 'timeout',
            badge: i18n.t('ssh.timeoutBadge'),
            message: i18n.t('ssh.timeoutMessage'),
            detail: code || raw
        };
    }

    if (['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET'].includes(code) || /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET/i.test(raw)) {
        return {
            reason: 'connection-refused',
            badge: i18n.t('ssh.refusedBadge'),
            message: i18n.t('ssh.refusedMessage'),
            detail: code || raw
        };
    }

    if (['ENOTFOUND', 'EAI_AGAIN'].includes(code) || /ENOTFOUND|EAI_AGAIN/i.test(raw)) {
        return {
            reason: 'dns-failed',
            badge: i18n.t('ssh.dnsBadge'),
            message: i18n.t('ssh.dnsMessage'),
            detail: code || raw
        };
    }

    if (/getSftpChannel|Packet length|Subsystem/i.test(raw)) {
        return {
            reason: 'sftp-failed',
            badge: i18n.t('ssh.errorBadge'),
            message: i18n.t('ssh.sftpConfigMessage'),
            detail: raw
        };
    }

    return {
        reason: 'unknown',
        badge: i18n.t('ssh.errorBadge'),
        message: raw || i18n.t('ssh.unreachable'),
        detail: code
    };
}

module.exports = {
    RECOVERABLE_NETWORK_CODES,
    isRecoverableNetworkError,
    classifySshError
};
