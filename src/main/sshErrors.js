// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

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
            badge: 'Identifiants / Clé SSH refusés',
            message: 'Le serveur répond bien, mais votre clé SSH ou mot de passe a été refusé (clé révoquée ou modifiée par l\'administrateur).',
            detail: raw
        };
    }

    if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || /Timed out|timeout/i.test(raw)) {
        return {
            reason: 'timeout',
            badge: 'Délai dépassé (Timeout)',
            message: 'Le serveur ne répond pas dans les temps : il est peut-être éteint (down), en cours de redémarrage ou bloqué par un pare-feu.',
            detail: code || raw
        };
    }

    if (['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET'].includes(code) || /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET/i.test(raw)) {
        return {
            reason: 'connection-refused',
            badge: 'Serveur hors-ligne / Port fermé',
            message: 'Connexion refusée : le serveur SSH est probablement éteint (down) ou le port configuré est fermé.',
            detail: code || raw
        };
    }

    if (['ENOTFOUND', 'EAI_AGAIN'].includes(code) || /ENOTFOUND|EAI_AGAIN/i.test(raw)) {
        return {
            reason: 'dns-failed',
            badge: 'Adresse introuvable / Réseau',
            message: 'Impossible de résoudre l\'adresse du serveur. Vérifiez votre connexion Internet ou l\'adresse configurée.',
            detail: code || raw
        };
    }

    if (/getSftpChannel|Packet length|Subsystem/i.test(raw)) {
        return {
            reason: 'sftp-failed',
            badge: 'Service SFTP en erreur',
            message: 'L\'authentification SSH a réussi, mais le service SFTP du serveur a renvoyé une erreur de configuration.',
            detail: raw
        };
    }

    return {
        reason: 'unknown',
        badge: 'Erreur de connexion SSH',
        message: raw || 'Impossible de joindre le serveur SSH.',
        detail: code
    };
}

module.exports = {
    RECOVERABLE_NETWORK_CODES,
    isRecoverableNetworkError,
    classifySshError
};
