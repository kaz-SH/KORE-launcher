// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const { ipc, dom, state } = ui;

    const formRemoteConsole = document.getElementById('remote-console-form');
    const inputRemoteCmd = document.getElementById('remote-cmd-input');
    const adminConsoleStatusBadge = document.getElementById('admin-console-status-badge');
    const adminConsoleModpack = document.getElementById('admin-console-modpack');
    const btnRefreshAdminConsole = document.getElementById('btn-refresh-admin-console');
    const btnClearAdminConsole = document.getElementById('btn-clear-admin-console');

    function createAdminConsoleLineEl(line) {
        const div = document.createElement('div');
        const text = String(line);
        if (/\b(ERROR|FATAL|Exception)\b/.test(text)) {
            div.className = 'text-red-300 break-words';
        } else if (/\bWARN\b/.test(text)) {
            div.className = 'text-amber-300 break-words';
        } else if (text.startsWith('>') || text.startsWith('[REMOTE]')) {
            div.className = 'text-indigo-300 font-semibold break-words';
        } else {
            div.className = 'text-slate-300 break-words';
        }
        div.textContent = text;
        return div;
    }

    function appendAdminConsoleChunk(chunk) {
        if (!dom.adminConsoleOutput || chunk === undefined || chunk === null) return;
        const out = dom.adminConsoleOutput;
        const isNearBottom = (out.scrollHeight - out.scrollTop - out.clientHeight) < 40;
        const placeholder = out.querySelector('[data-console-placeholder="1"]');
        if (placeholder) placeholder.remove();
        const lines = String(chunk).split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
            out.appendChild(createAdminConsoleLineEl(line));
        }
        while (out.childElementCount > 300) {
            out.firstElementChild.remove();
        }
        if (isNearBottom) out.scrollTop = out.scrollHeight;
    }

    function renderAdminConsolePlaceholder(message) {
        if (!dom.adminConsoleOutput) return;
        dom.adminConsoleOutput.innerHTML = '';
        const p = document.createElement('p');
        p.dataset.consolePlaceholder = '1';
        p.className = 'text-slate-500 italic';
        p.textContent = message;
        dom.adminConsoleOutput.appendChild(p);
    }

    function renderAdminConsoleLines(content, fallbackMsg) {
        if (!dom.adminConsoleOutput) return;
        const out = dom.adminConsoleOutput;
        const lines = String(content || '').split(/\r?\n/).filter(Boolean);
        if (lines.length === 0) {
            renderAdminConsolePlaceholder(fallbackMsg || 'En attente de logs serveur...');
            return;
        }
        const isNearBottom = (out.scrollHeight - out.scrollTop - out.clientHeight) < 40;
        out.innerHTML = '';
        const frag = document.createDocumentFragment();
        for (const line of lines) {
            frag.appendChild(createAdminConsoleLineEl(line));
        }
        out.appendChild(frag);
        if (isNearBottom || state.adminConsoleLastContent === null) {
            out.scrollTop = out.scrollHeight;
        }
    }

    function updateAdminConsoleStatus(status, modpackName) {
        state.adminConsoleMode = status || 'offline';
        if (adminConsoleModpack) {
            adminConsoleModpack.textContent = modpackName ? `(${modpackName})` : '';
        }
        if (!adminConsoleStatusBadge) return;
        if (status === 'local-host') {
            adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
            adminConsoleStatusBadge.textContent = 'En ligne • Hôte local';
        } else if (status === 'remote-host') {
            adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
            adminConsoleStatusBadge.textContent = 'En ligne • Hôte distant';
        } else if (status === 'remote-no-logs') {
            adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300';
            adminConsoleStatusBadge.textContent = 'Hébergé • Logs indisponibles';
        } else if (status === 'no-modpack') {
            adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white/10 text-slate-300';
            adminConsoleStatusBadge.textContent = 'Aucun modpack';
        } else {
            adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white/10 text-slate-300';
            adminConsoleStatusBadge.textContent = 'Hors ligne';
        }
    }

    async function refreshAdminConsoleLogs() {
        if (!dom.adminConsoleOutput) return;
        try {
            const res = await ipc.invoke('get-remote-console-logs');
            if (!res || !res.success) {
                updateAdminConsoleStatus('offline', ui.getCurrentModpackName());
                renderAdminConsolePlaceholder(`Erreur lecture logs : ${(res && res.message) || 'inconnue'}`);
                return;
            }
            updateAdminConsoleStatus(res.status, res.modpack);
            if (res.status === 'no-modpack') {
                renderAdminConsolePlaceholder('Aucun modpack sélectionné.');
                state.adminConsoleLastContent = '';
                return;
            }
            if (res.status === 'offline') {
                renderAdminConsolePlaceholder('Le serveur de ce modpack n\'est pas hébergé actuellement.');
                state.adminConsoleLastContent = '';
                return;
            }
            if (res.status === 'remote-no-logs') {
                renderAdminConsolePlaceholder('Session hébergée détectée, mais l\'hôte n\'a pas encore publié de logs en direct.');
                state.adminConsoleLastContent = '';
                return;
            }
            if (res.content !== state.adminConsoleLastContent) {
                renderAdminConsoleLines(res.content, 'En attente de logs serveur...');
                state.adminConsoleLastContent = res.content;
            }
        } catch (e) {
            updateAdminConsoleStatus('offline', ui.getCurrentModpackName());
            renderAdminConsolePlaceholder(`Erreur : ${e.message}`);
        }
    }

    function stopAdminConsolePolling() {
        if (state.adminConsolePollTimer) {
            clearInterval(state.adminConsolePollTimer);
            state.adminConsolePollTimer = null;
        }
    }

    function startAdminConsolePolling() {
        stopAdminConsolePolling();
        state.adminConsoleLastContent = null;
        refreshAdminConsoleLogs();
        state.adminConsolePollTimer = setInterval(() => {
            const consoleEl = document.getElementById('admin-console');
            if (!dom.adminView || dom.adminView.classList.contains('hidden') || !consoleEl || consoleEl.classList.contains('hidden')) {
                stopAdminConsolePolling();
                return;
            }
            refreshAdminConsoleLogs();
        }, 2500);
    }

    if (btnRefreshAdminConsole) {
        btnRefreshAdminConsole.addEventListener('click', () => {
            state.adminConsoleLastContent = null;
            refreshAdminConsoleLogs();
        });
    }
    if (btnClearAdminConsole) {
        btnClearAdminConsole.addEventListener('click', () => {
            renderAdminConsolePlaceholder('Affichage vidé. Actualisez ou attendez de nouveaux logs.');
            state.adminConsoleLastContent = '';
        });
    }

    if (formRemoteConsole && inputRemoteCmd) {
        formRemoteConsole.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!state.hasAvailableModpack) return alert('Aucun modpack encore créé.');
            const cmd = inputRemoteCmd.value.trim();
            if (!cmd) return;

            inputRemoteCmd.disabled = true;
            try {
                const res = await ipc.invoke('send-remote-command', cmd);
                if (!res || res.mode !== 'local') {
                    appendAdminConsoleChunk(`> ${cmd} (envoyée à l'hôte distant)`);
                }
                inputRemoteCmd.value = '';
                setTimeout(() => {
                    if (state.adminConsolePollTimer) refreshAdminConsoleLogs();
                }, 600);
            } catch (err) {
                appendAdminConsoleChunk(`ERROR: Échec envoi commande : ${err.message}`);
            }
            inputRemoteCmd.disabled = false;
            inputRemoteCmd.focus();
        });
    }

    ui.appendAdminConsoleChunk = appendAdminConsoleChunk;
    ui.refreshAdminConsoleLogs = refreshAdminConsoleLogs;
    ui.stopAdminConsolePolling = stopAdminConsolePolling;
    ui.startAdminConsolePolling = startAdminConsolePolling;
})(window.KoreUI);
