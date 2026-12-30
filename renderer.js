// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

const _koreBridge = window.koreApi;
const t = (key, params) => (window.KoreI18n ? window.KoreI18n.t(key, params) : key);
let currentProfile = null;
let lastSshOverlayInfo = null;
const ipcRenderer = {
    invoke: (channel, ...args) => _koreBridge.invoke(channel, ...args),
    send: (channel, ...args) => _koreBridge.send(channel, ...args),
    on: (channel, listener) => _koreBridge.on(channel, listener)
};

function getFilePath(file) {
    return _koreBridge.getPathForFile(file);
}

// --- GLOBAL STATE ---
let isGameRunning = false;
let isUserLoggedIn = false;
let isServerLockedRemote = true;
let sshConnected = false;
let dashboardServicesStarted = false;
let consecutiveSshErrors = 0;
let hasAvailableModpack = false;

// --- DOM ELEMENTS ---
// Views
const viewLogin = document.getElementById('login-view');
const viewDashboard = document.getElementById('dashboard-view');

// Login
const btnLogin = document.getElementById('btn-login');
const loginLoader = document.getElementById('login-loader');

// Nav
const navPlay = document.getElementById('nav-play');
const navServer = document.getElementById('nav-server');
const navSettings = document.getElementById('nav-settings');
const btnLogout = document.getElementById('btn-logout');
const btnProfile = document.getElementById('btn-profile');
const profileDropdown = document.getElementById('profile-dropdown');

// Sections
const sectionPlay = document.getElementById('section-play');
const sectionServer = document.getElementById('section-server');

// --- P2P Network Logic ---
const btnP2pJoin = document.getElementById('btn-p2p-join');
const p2pJoinStatus = document.getElementById('p2p-join-status');
const p2pJoinMsg = document.getElementById('p2p-join-msg');
const p2pSuccessMsg = document.getElementById('p2p-success-msg');

// User
const btnSidebarLogin = document.getElementById('btn-sidebar-login');
const btnLoginClose = document.getElementById('btn-login-close');
const profileName = document.getElementById('profile-name');
const profileStatusDot = document.getElementById('profile-status-dot');
const profileStatusText = document.getElementById('profile-status-text');
const userAvatar = document.getElementById('user-avatar');

// SSH Required Overlay
const sshRequiredView = document.getElementById('ssh-required-view');
const sshRequiredTitle = document.getElementById('ssh-required-title');
const sshRequiredSubtitle = document.getElementById('ssh-required-subtitle');
const sshRequiredBadge = document.getElementById('ssh-required-badge');
const sshRequiredReason = document.getElementById('ssh-required-reason');
const sshRequiredDetail = document.getElementById('ssh-required-detail');
const btnSshLoadConfig = document.getElementById('btn-ssh-load-config');
const btnSshRetry = document.getElementById('btn-ssh-retry');

// Actions - Server
const btnStartServer = document.getElementById('btn-start-server');
const btnStopSync = document.getElementById('btn-stop-sync');
const stopOverlay = document.getElementById('stop-overlay');

// Actions - Client
const btnPlayClient = document.getElementById('btn-play-client'); 
const modpackVersionElement = document.querySelector('p.text-white\\/50 span');

// Console
const consoleOutput = document.getElementById('console-output');
const consoleForm = document.getElementById('console-input-form');
const consoleInput = document.getElementById('console-input');
const globalLogOutput = document.getElementById('global-log-output');
const debugOverlay = document.getElementById('debug-overlay');
const btnDebugToggle = document.getElementById('btn-debug-toggle');
const btnDebugClose = document.getElementById('btn-debug-close');

// Settings
const modalSettings = document.getElementById('settings-modal');
const btnCloseSettings = document.getElementById('btn-close-settings');
const sliderClient = document.getElementById('slider-ram-client');
const valClient = document.getElementById('val-ram-client');
const sliderServer = document.getElementById('slider-ram-server');
const valServer = document.getElementById('val-ram-server');
const btnLoadConfig = document.getElementById('btn-load-config');

// Status & Progress
const statusLockText = document.getElementById('status-lock-text');
const progressContainer = document.getElementById('recreation-container');
const progressText = document.getElementById('progress-text');

// Modpack Selectors
const mainModpackSelect = document.getElementById('main-modpack-select');
const adminModpackSelect = document.getElementById('admin-modpack-select');
const btnCreateModpack = document.getElementById('btn-create-modpack');
const btnForceUnlockModpack = document.getElementById('btn-force-unlock-modpack');
const inputNewModpack = document.getElementById('new-modpack-input');
const inputNewModpackLoader = document.getElementById('new-modpack-loader');

// Window Controls (Dashboard & Login)
document.querySelectorAll('.win-min').forEach(btn => btn.addEventListener('click', () => ipcRenderer.send('window-min')));
document.querySelectorAll('.win-max').forEach(btn => btn.addEventListener('click', () => ipcRenderer.send('window-max')));
document.querySelectorAll('.win-close').forEach(btn => btn.addEventListener('click', () => ipcRenderer.send('window-close')));
// Fallback for legacy IDs if present
if(document.getElementById('win-min')) document.getElementById('win-min').addEventListener('click', () => ipcRenderer.send('window-min'));
if(document.getElementById('win-max')) document.getElementById('win-max').addEventListener('click', () => ipcRenderer.send('window-max'));
if(document.getElementById('win-close')) document.getElementById('win-close').addEventListener('click', () => ipcRenderer.send('window-close'));

// --- SPLASH SCREEN LOGIC (KORE ENGINE — CERN LHC ACCELERATOR) ---
function startSplashSequence() {
    const engine = document.getElementById('kore-engine');
    const status = document.getElementById('splash-status');
    const telemetry = document.getElementById('splash-telemetry');
    const overlay = document.getElementById('splash-overlay');
    const canvas = document.getElementById('cern-canvas');

    if (!engine || !overlay) return;

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rafId = null;
    let isFinished = false;
    const timers = [];

    const schedule = (fn, delay) => {
        const id = setTimeout(() => {
            if (!isFinished) fn();
        }, delay);
        timers.push(id);
    };

    const finishSplash = () => {
        if (isFinished) return;
        isFinished = true;
        timers.forEach(clearTimeout);
        overlay.style.opacity = '0';
        overlay.style.pointerEvents = 'none';
        setTimeout(() => {
            if (rafId) cancelAnimationFrame(rafId);
            rafId = null;
            if (canvas) {
                const ctx = canvas.getContext('2d');
                if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
                canvas.width = 0;
                canvas.height = 0;
            }
            overlay.style.display = 'none';
        }, 750);
    };

    // Permettre de passer le splash au clic ou via Échap
    overlay.addEventListener('click', finishSplash, { once: true });
    const onEsc = (e) => {
        if (e.key === 'Escape') {
            document.removeEventListener('keydown', onEsc);
            finishSplash();
        }
    };
    document.addEventListener('keydown', onEsc);

    if (reducedMotion || !canvas) {
        engine.classList.add('expanded');
        if (status) {
            status.textContent = t('splash.ready');
            status.style.color = '#818cf8';
        }
        if (telemetry) telemetry.textContent = t('splash.telemetryStable');
        schedule(finishSplash, 1400);
        return;
    }

    // --- Initialisation Canvas 2D (Détecteur ATLAS/CMS + Faisceaux contre-rotatifs) ---
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = overlay.clientWidth || 900;
    const H = overlay.clientHeight || 600;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    // Aligner précisément l'axe du faisceau avec la fente horizontale des lettres KORE
    const engineRect = engine.getBoundingClientRect();
    const overlayRect = overlay.getBoundingClientRect();
    const beamY = engineRect.height > 0
        ? (engineRect.top - overlayRect.top) + (engineRect.height * 0.5)
        : H * 0.44;
    const cx = W * 0.5;

    let phase = 0; // 0=calibration, 1=injection, 2=collision+expansion, 3=stabilisé
    let collisionTime = 0;
    let collisionTriggered = false;
    const startTime = performance.now();

    // Particules des deux faisceaux contre-rotatifs (gauche->droite et droite->gauche)
    const beamParticles = [];
    const spawnBeamParticle = (dir, highEnergy) => {
        const speed = (highEnergy ? 14 : 7) + Math.random() * (highEnergy ? 16 : 8);
        return {
            x: dir > 0 ? -Math.random() * 140 : W + Math.random() * 140,
            dir,
            speed,
            length: (highEnergy ? 48 : 22) + Math.random() * (highEnergy ? 95 : 40),
            amp: 1.5 + Math.random() * (highEnergy ? 6.5 : 4.5), // Oscillation bêtatron
            freq: 0.012 + Math.random() * 0.016,
            phaseOffset: Math.random() * Math.PI * 2,
            width: 0.8 + Math.random() * 1.4,
            alpha: 0.35 + Math.random() * 0.65,
            color: dir > 0
                ? (Math.random() > 0.35 ? '#38bdf8' : '#e0f2fe')
                : (Math.random() > 0.35 ? '#818cf8' : '#c4b5fd')
        };
    };

    for (let i = 0; i < 46; i++) {
        const dir = i % 2 === 0 ? 1 : -1;
        const p = spawnBeamParticle(dir, false);
        p.x = Math.random() * W;
        beamParticles.push(p);
    }

    // Trajectoires courbées issues de la collision proton-proton (chambre à traces magnétique)
    const collisionTracks = [];
    const calorimeterHits = [];
    const detectorOuterR = 235;

    const triggerCollision = (now) => {
        if (collisionTriggered) return;
        collisionTriggered = true;
        collisionTime = now;
        collisionTracks.length = 0;
        calorimeterHits.length = 0;

        // Générer 38 particules : muons quasi-droits, hadrons courbés, électrons spiralants
        const trackCount = 38;
        for (let i = 0; i < trackCount; i++) {
            const angle = (i / trackCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
            const kindRoll = Math.random();
            let speed, curvature, maxLife, color, width;

            if (kindRoll < 0.22) {
                // Muon haute énergie (quasi droit, traverse tout le détecteur)
                speed = 7.5 + Math.random() * 4.5;
                curvature = (Math.random() > 0.5 ? 1 : -1) * (0.002 + Math.random() * 0.004);
                maxLife = 68 + Math.random() * 25;
                color = '#e0f2fe';
                width = 1.5;
            } else if (kindRoll < 0.72) {
                // Hadron / Pion (courbure magnétique élégante indigo/cyan)
                speed = 4.2 + Math.random() * 3.8;
                curvature = (Math.random() > 0.5 ? 1 : -1) * (0.014 + Math.random() * 0.022);
                maxLife = 58 + Math.random() * 32;
                color = Math.random() > 0.45 ? '#818cf8' : '#38bdf8';
                width = 1.15;
            } else {
                // Électron basse énergie (spirale serrée violette)
                speed = 2.8 + Math.random() * 2.2;
                curvature = (Math.random() > 0.5 ? 1 : -1) * (0.042 + Math.random() * 0.035);
                maxLife = 50 + Math.random() * 25;
                color = '#a78bfa';
                width = 0.9;
            }

            collisionTracks.push({
                x: cx,
                y: beamY,
                angle,
                speed,
                curvature,
                age: 0,
                maxLife,
                color,
                width,
                points: [{ x: cx, y: beamY }],
                hitRecorded: false
            });
        }
    };

    const drawDetectorGrid = (intensity) => {
        if (intensity <= 0.01) return;
        ctx.save();
        ctx.translate(cx, beamY);

        // Anneaux concentriques du calorimètre (ATLAS / CMS)
        const radii = [78, 132, 184, detectorOuterR];
        radii.forEach((r, idx) => {
            ctx.beginPath();
            ctx.arc(0, 0, r, 0, Math.PI * 2);
            ctx.strokeStyle = idx === radii.length - 1
                ? `rgba(99, 102, 241, ${0.14 * intensity})`
                : `rgba(148, 163, 184, ${0.07 * intensity})`;
            ctx.lineWidth = idx === radii.length - 1 ? 1.2 : 0.8;
            if (idx === 1) ctx.setLineDash([4, 6]);
            else ctx.setLineDash([]);
            ctx.stroke();
        });
        ctx.setLineDash([]);

        // Graduations angulaires subtiles sur l'anneau externe (tous les 15°)
        ctx.strokeStyle = `rgba(129, 140, 248, ${0.18 * intensity})`;
        ctx.lineWidth = 1;
        for (let deg = 0; deg < 360; deg += 15) {
            const rad = (deg * Math.PI) / 180;
            const inner = deg % 45 === 0 ? detectorOuterR - 9 : detectorOuterR - 4;
            ctx.beginPath();
            ctx.moveTo(Math.cos(rad) * inner, Math.sin(rad) * inner);
            ctx.lineTo(Math.cos(rad) * detectorOuterR, Math.sin(rad) * detectorOuterR);
            ctx.stroke();
        }

        // Dépôts d'énergie sur le calorimètre externe quand une particule l'atteint
        for (let i = calorimeterHits.length - 1; i >= 0; i--) {
            const hit = calorimeterHits[i];
            hit.alpha *= 0.965;
            if (hit.alpha < 0.02) {
                calorimeterHits.splice(i, 1);
                continue;
            }
            ctx.beginPath();
            ctx.arc(0, 0, detectorOuterR + 4, hit.angle - 0.045, hit.angle + 0.045);
            ctx.strokeStyle = hit.color;
            ctx.globalAlpha = hit.alpha;
            ctx.lineWidth = 4;
            ctx.stroke();
            ctx.globalAlpha = 1;
        }

        ctx.restore();
    };

    const renderFrame = (now) => {
        const elapsed = (now - startTime) / 1000;
        ctx.clearRect(0, 0, W, H);

        // 1. Halo radial sombre subtil au centre de la chambre
        const ambientAlpha = Math.min(1, elapsed / 0.6);
        const bgGlow = ctx.createRadialGradient(cx, beamY, 10, cx, beamY, 290);
        bgGlow.addColorStop(0, `rgba(99, 102, 241, ${(phase >= 2 ? 0.14 : 0.07) * ambientAlpha})`);
        bgGlow.addColorStop(0.55, `rgba(56, 189, 248, ${0.035 * ambientAlpha})`);
        bgGlow.addColorStop(1, 'rgba(7, 9, 14, 0)');
        ctx.fillStyle = bgGlow;
        ctx.fillRect(0, 0, W, H);

        // 2. Grille du détecteur CERN
        drawDetectorGrid(ambientAlpha * (phase >= 3 ? 0.65 : 1));

        // 3. Axe de confinement magnétique (fente horizontale)
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        const axisAlpha = phase === 0 ? 0.18 * ambientAlpha : (phase === 1 ? 0.35 : 0.55);
        const axisGrad = ctx.createLinearGradient(0, beamY, W, beamY);
        axisGrad.addColorStop(0, 'rgba(99, 102, 241, 0)');
        axisGrad.addColorStop(0.2, `rgba(99, 102, 241, ${axisAlpha * 0.6})`);
        axisGrad.addColorStop(0.5, `rgba(224, 242, 254, ${axisAlpha})`);
        axisGrad.addColorStop(0.8, `rgba(167, 139, 250, ${axisAlpha * 0.6})`);
        axisGrad.addColorStop(1, 'rgba(167, 139, 250, 0)');
        ctx.strokeStyle = axisGrad;
        ctx.lineWidth = phase >= 2 ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(0, beamY);
        ctx.lineTo(W, beamY);
        ctx.stroke();

        // 4. Flux de protons contre-rotatifs (focalisation quadrupolaire vers cx)
        const highEnergy = phase >= 1;
        const speedBoost = phase === 0 ? 0.55 : (phase === 1 ? 1.15 : 1.55);

        for (let i = 0; i < beamParticles.length; i++) {
            const p = beamParticles[i];
            p.x += p.dir * p.speed * speedBoost;

            if ((p.dir > 0 && p.x - p.length > W + 40) || (p.dir < 0 && p.x + p.length < -40)) {
                beamParticles[i] = spawnBeamParticle(p.dir, highEnergy);
                continue;
            }

            // Focalisation magnétique : l'amplitude bêtatron se resserre au point de collision central
            const distFromCenter = Math.abs(p.x - cx) / (W * 0.5);
            const focusFactor = 0.22 + 0.78 * distFromCenter;
            const yHead = beamY + Math.sin(p.x * p.freq + p.phaseOffset) * p.amp * focusFactor;
            const xTail = p.x - p.dir * p.length * (phase >= 2 ? 1.15 : 0.75);
            const yTail = beamY + Math.sin(xTail * p.freq + p.phaseOffset) * p.amp * focusFactor;

            const grad = ctx.createLinearGradient(xTail, yTail, p.x, yHead);
            grad.addColorStop(0, 'rgba(99, 102, 241, 0)');
            grad.addColorStop(0.75, p.color);
            grad.addColorStop(1, '#ffffff');

            ctx.strokeStyle = grad;
            ctx.globalAlpha = p.alpha * (phase === 0 ? 0.55 : 0.92);
            ctx.lineWidth = p.width;
            ctx.beginPath();
            ctx.moveTo(xTail, yTail);
            ctx.lineTo(p.x, yHead);
            ctx.stroke();

            // Tête lumineuse du paquet de protons
            ctx.fillStyle = '#ffffff';
            ctx.globalAlpha = p.alpha * 0.85;
            ctx.beginPath();
            ctx.arc(p.x, yHead, p.width * 0.75, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;

        // 5. Événement de collision centrale + trajectoires courbées dans le champ magnétique
        if (collisionTriggered) {
            const dtCollision = (now - collisionTime) / 1000;

            // Flash initial + onde de choc lumineuse
            if (dtCollision < 0.85) {
                const flashFactor = Math.max(0, 1 - dtCollision / 0.55);
                const flashR = 14 + dtCollision * 190;
                const flashGrad = ctx.createRadialGradient(cx, beamY, 0, cx, beamY, flashR);
                flashGrad.addColorStop(0, `rgba(255, 255, 255, ${0.95 * flashFactor})`);
                flashGrad.addColorStop(0.25, `rgba(129, 140, 248, ${0.65 * flashFactor})`);
                flashGrad.addColorStop(0.65, `rgba(56, 189, 248, ${0.22 * flashFactor})`);
                flashGrad.addColorStop(1, 'rgba(7, 9, 14, 0)');
                ctx.fillStyle = flashGrad;
                ctx.beginPath();
                ctx.arc(cx, beamY, flashR, 0, Math.PI * 2);
                ctx.fill();

                // Onde circulaire fine
                const waveAlpha = Math.max(0, 1 - dtCollision / 0.85);
                ctx.beginPath();
                ctx.arc(cx, beamY, 12 + dtCollision * 310, 0, Math.PI * 2);
                ctx.strokeStyle = `rgba(199, 210, 254, ${0.42 * waveAlpha})`;
                ctx.lineWidth = 1.5;
                ctx.stroke();
            }

            // Mise à jour & rendu des traces courbées (force de Lorentz)
            for (let i = collisionTracks.length - 1; i >= 0; i--) {
                const tr = collisionTracks[i];
                tr.age += 1;

                if (tr.age < tr.maxLife * 0.65) {
                    tr.angle += tr.curvature;
                    tr.x += Math.cos(tr.angle) * tr.speed;
                    tr.y += Math.sin(tr.angle) * tr.speed;
                    tr.speed *= 0.986;
                    tr.points.push({ x: tr.x, y: tr.y });
                    if (tr.points.length > 26) tr.points.shift();

                    // Détecter l'impact sur l'anneau du calorimètre externe
                    if (!tr.hitRecorded) {
                        const rDist = Math.hypot(tr.x - cx, tr.y - beamY);
                        if (rDist >= detectorOuterR - 4) {
                            tr.hitRecorded = true;
                            calorimeterHits.push({
                                angle: Math.atan2(tr.y - beamY, tr.x - cx),
                                color: tr.color,
                                alpha: 0.85
                            });
                        }
                    }
                }

                const lifeAlpha = Math.max(0, 1 - tr.age / tr.maxLife);
                if (lifeAlpha <= 0.01) {
                    collisionTracks.splice(i, 1);
                    continue;
                }

                if (tr.points.length > 1) {
                    ctx.beginPath();
                    ctx.moveTo(tr.points[0].x, tr.points[0].y);
                    for (let j = 1; j < tr.points.length; j++) {
                        ctx.lineTo(tr.points[j].x, tr.points[j].y);
                    }
                    ctx.strokeStyle = tr.color;
                    ctx.globalAlpha = lifeAlpha * 0.85;
                    ctx.lineWidth = tr.width;
                    ctx.stroke();

                    // Étincelle de tête de particule
                    const head = tr.points[tr.points.length - 1];
                    ctx.fillStyle = '#ffffff';
                    ctx.globalAlpha = lifeAlpha;
                    ctx.beginPath();
                    ctx.arc(head.x, head.y, tr.width * 1.1, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            ctx.globalAlpha = 1;
        }

        ctx.restore();

        // Mise à jour fluide du compteur d'énergie (TeV)
        if (telemetry && phase < 3) {
            const energy = Math.min(13.6, (elapsed / 1.45) * 13.6);
            telemetry.textContent = `LHC • ${energy.toFixed(1)} TeV`;
        }

        if (!isFinished) {
            rafId = requestAnimationFrame(renderFrame);
        }
    };

    rafId = requestAnimationFrame(renderFrame);

    // --- Chorégraphie des phases ---
    if (status) status.textContent = t('splash.calibrating').toUpperCase();

    // Phase 1 : Injection des faisceaux + léger glitch chromatique
    schedule(() => {
        phase = 1;
        engine.classList.add('glitching');
        if (status) {
            status.textContent = t('splash.injecting').toUpperCase();
            status.style.color = '#94a3b8';
        }
    }, 520);

    // Phase 2 : Collision proton-proton + ouverture de K-O-R-E
    schedule(() => {
        phase = 2;
        triggerCollision(performance.now());
        engine.classList.add('expanded');
        if (status) {
            status.textContent = t('splash.collision').toUpperCase();
            status.style.color = '#38bdf8';
        }
    }, 1150);

    // Phase 3 : Stabilisation du flux
    schedule(() => {
        phase = 3;
        engine.classList.remove('glitching');
        if (status) {
            status.textContent = t('splash.ready');
            status.style.color = '#818cf8';
        }
        if (telemetry) telemetry.textContent = t('splash.telemetryStable');
    }, 2000);

    // Phase 4 : Fade out propre (4.2s au total)
    schedule(() => {
        document.removeEventListener('keydown', onEsc);
        finishSplash();
    }, 4200);
}

// START SPLASH
startSplashSequence();

// --- VIEW MANAGEMENT ---
function updatePlayButtonState() {
    if (!btnPlayClient || isGameRunning) return;
    if (!hasAvailableModpack) {
        btnPlayClient.disabled = true;
        btnPlayClient.title = t('play.launchBtnTitleNoPack');
        return;
    }
    if (!isUserLoggedIn) {
        btnPlayClient.disabled = true;
        btnPlayClient.title = t('play.launchBtnTitleLogin');
    } else {
        btnPlayClient.disabled = false;
        btnPlayClient.title = '';
    }
}

function updateStartServerButtonState() {
    if (!btnStartServer) return;
    if (!hasAvailableModpack) {
        btnStartServer.disabled = true;
        btnStartServer.style.opacity = '0.5';
        btnStartServer.title = t('play.launchBtnTitleNoPack');
        return;
    }
    if (!isUserLoggedIn) {
        btnStartServer.disabled = true;
        btnStartServer.style.opacity = '0.5';
        btnStartServer.title = t('server.hostTitleLogin');
        return;
    }
    if (isServerLockedRemote) {
        btnStartServer.disabled = true;
        btnStartServer.style.opacity = '0.5';
        btnStartServer.title = t('server.hostTitleRunning');
    } else {
        btnStartServer.disabled = false;
        btnStartServer.style.opacity = '1';
        btnStartServer.title = '';
    }
}

function updateAdminModpackControls() {
    const disabled = !hasAvailableModpack;
    if (typeof btnUpdateVersions !== 'undefined' && btnUpdateVersions) btnUpdateVersions.disabled = disabled;
    if (typeof btnUploadMods !== 'undefined' && btnUploadMods) btnUploadMods.disabled = disabled;
    if (typeof btnRefreshMods !== 'undefined' && btnRefreshMods) btnRefreshMods.disabled = disabled;
    if (typeof btnUploadCustomSave !== 'undefined' && btnUploadCustomSave) btnUploadCustomSave.disabled = disabled;
    if (typeof btnForceUnlockModpack !== 'undefined' && btnForceUnlockModpack) btnForceUnlockModpack.disabled = disabled;
    if (typeof btnDeleteRemoteModpack !== 'undefined' && btnDeleteRemoteModpack) btnDeleteRemoteModpack.disabled = disabled;
    if (typeof mpLoaderSelect !== 'undefined' && mpLoaderSelect) mpLoaderSelect.disabled = disabled;
    if (disabled) {
        if (typeof mpMcVer !== 'undefined' && mpMcVer) mpMcVer.value = '';
        if (typeof mpForgeVer !== 'undefined' && mpForgeVer) mpForgeVer.value = '';
        if (typeof mpModpackVer !== 'undefined' && mpModpackVer) mpModpackVer.value = '';
    }
}

function updateAuthUI(profile = null) {
    currentProfile = profile;
    isUserLoggedIn = Boolean(profile);

    if (profile) {
        const displayName = profile.name;
        if (profileName) profileName.textContent = displayName;
        if (profileStatusDot) {
            profileStatusDot.className = 'absolute -bottom-0.5 -right-0.5 size-2.5 bg-emerald-400 rounded-full border-2 border-[#07090e]';
        }
        if (profileStatusText) {
            profileStatusText.textContent = t('profile.online');
            profileStatusText.className = 'text-indigo-300 text-[11px] font-medium';
        }
        if (btnSidebarLogin) btnSidebarLogin.classList.add('hidden');
        if (btnLogout) btnLogout.classList.remove('hidden');
    } else {
        if (profileName) profileName.textContent = t('profile.notConnected');
        if (profileStatusDot) {
            profileStatusDot.className = 'absolute -bottom-0.5 -right-0.5 size-2.5 bg-slate-500 rounded-full border-2 border-[#07090e]';
        }
        if (profileStatusText) {
            profileStatusText.textContent = t('profile.loginRequired');
            profileStatusText.className = 'text-slate-400 text-[11px] font-medium';
        }
        if (btnSidebarLogin) btnSidebarLogin.classList.remove('hidden');
        if (btnLogout) btnLogout.classList.add('hidden');
    }

    updatePlayButtonState();
    updateStartServerButtonState();
}

function showSshRequiredOverlay(info) {
    lastSshOverlayInfo = info;
    const isObj = info && typeof info === 'object';
    const reason = isObj ? (info.reason || 'unknown') : 'unknown';
    const badge = isObj && info.badge ? info.badge : t('ssh.errorBadge');
    const message = isObj ? (info.message || 'Impossible de joindre le serveur SSH.') : (String(info || '') || 'Impossible de joindre le serveur SSH.');
    const detail = isObj && info.detail ? String(info.detail) : '';

    if (sshRequiredTitle && sshRequiredSubtitle) {
        if (reason === 'legacy-purged') {
            sshRequiredTitle.textContent = t('ssh.securityUpgradeTitle');
            sshRequiredSubtitle.textContent = t('ssh.securityUpgradeSubtitle');
        } else if (reason === 'no-config') {
            sshRequiredTitle.textContent = t('ssh.noConfigTitle');
            sshRequiredSubtitle.textContent = t('ssh.noConfigSubtitle');
        } else if (reason === 'auth-failed') {
            sshRequiredTitle.textContent = t('ssh.authFailedTitle');
            sshRequiredSubtitle.textContent = t('ssh.authFailedSubtitle');
        } else {
            sshRequiredTitle.textContent = t('ssh.defaultTitle');
            sshRequiredSubtitle.textContent = t('ssh.errorSubtitle');
        }
    }
    if (sshRequiredBadge) {
        sshRequiredBadge.textContent = badge;
    }
    if (sshRequiredReason) {
        sshRequiredReason.textContent = message;
    }
    if (sshRequiredDetail) {
        if (detail && detail !== message) {
            sshRequiredDetail.textContent = t('ssh.detailPrefix', { detail });
            sshRequiredDetail.title = detail;
            sshRequiredDetail.classList.remove('hidden');
        } else {
            sshRequiredDetail.textContent = '';
            sshRequiredDetail.title = '';
            sshRequiredDetail.classList.add('hidden');
        }
    }
    if (btnSshRetry) {
        if (reason === 'no-config' || reason === 'legacy-purged') btnSshRetry.classList.add('hidden');
        else btnSshRetry.classList.remove('hidden');
    }
    if (sshRequiredView) sshRequiredView.classList.remove('hidden');
    if (typeof syncModalBodyClass === 'function') syncModalBodyClass();
}

function hideSshRequiredOverlay() {
    if (sshRequiredView) sshRequiredView.classList.add('hidden');
    if (typeof syncModalBodyClass === 'function') syncModalBodyClass();
}

function startDashboardServices(forceReload = false) {
    if (!dashboardServicesStarted || forceReload) {
        loadModpacks();
        refreshSshSecurityBadges();
    }
    if (!dashboardServicesStarted) {
        dashboardServicesStarted = true;
        checkForUpdates();
        startMonitoring();
        startP2PPolling();
    }
}

async function ensureSshBeforeAction() {
    try {
        const ssh = await ipcRenderer.invoke('check-ssh-status');
        if (ssh && ssh.connected) {
            sshConnected = true;
            consecutiveSshErrors = 0;
            return true;
        }
        sshConnected = false;
        showSshRequiredOverlay(ssh || { badge: t('ssh.errorBadge'), message: t('ssh.unreachable') });
        return false;
    } catch (e) {
        sshConnected = false;
        showSshRequiredOverlay({ reason: 'unknown', badge: t('ssh.errorBadge'), message: e.message || t('ssh.unreachable') });
        return false;
    }
}

async function checkAndApplySshGate() {
    try {
        const ssh = await ipcRenderer.invoke('check-ssh-status');
        if (ssh && ssh.connected) {
            sshConnected = true;
            consecutiveSshErrors = 0;
            hideSshRequiredOverlay();
            startDashboardServices();
            return true;
        }
        sshConnected = false;
        showSshRequiredOverlay(ssh || { badge: t('ssh.errorBadge'), message: t('ssh.impossible') });
        return false;
    } catch (e) {
        sshConnected = false;
        showSshRequiredOverlay({ reason: 'unknown', badge: t('ssh.errorBadge'), message: e.message || t('ssh.impossible') });
        return false;
    }
}

function switchView(viewName) {
    if (viewName === 'dashboard') {
        viewLogin.classList.add('hidden');
        viewDashboard.classList.remove('hidden');
        startDashboardServices();
    } else {
        resetLoginModalState();
        viewLogin.classList.remove('hidden');
    }
    if (typeof syncModalBodyClass === 'function') syncModalBodyClass();
}

async function loadAppVersion() {
    try {
        const version = await ipcRenderer.invoke('get-app-version');
        const display = document.getElementById('app-version-display');
        if (display) display.textContent = `v${version}`;
    } catch(e) { console.error(e); }
}

async function checkForUpdates() {
    const updateBanner = document.getElementById('update-banner');
    const updateBannerText = document.getElementById('update-banner-text');
    const btnStartUpdate = document.getElementById('btn-start-update');
    const progressContainer = document.getElementById('update-progress-container');
    const progressBar = document.getElementById('update-progress-bar');

    if(!updateBanner || !btnStartUpdate) return;

    try {
        const newVersion = await ipcRenderer.invoke('check-update');
        if (newVersion) {
            updateBannerText.textContent = t('update.available', { version: newVersion });
            updateBanner.classList.remove('hidden');

            btnStartUpdate.addEventListener('click', async () => {
                btnStartUpdate.disabled = true;
                btnStartUpdate.innerHTML = t('update.downloading');
                progressContainer.classList.remove('hidden');

                try {
                    await ipcRenderer.invoke('perform-update');
                } catch(e) {
                    btnStartUpdate.innerHTML = t('update.error');
                    setTimeout(() => {
                        btnStartUpdate.disabled = false;
                        btnStartUpdate.innerHTML = t('common.retry');
                    }, 2000);
                }
            });
        }
    } catch(e) {
        console.error("Update check failed", e);
    }
}

async function loadModpacks() {
    try {
        const packs = await ipcRenderer.invoke('list-modpacks');

        const populateEmptySelect = (selectEl) => {
            if (!selectEl) return;
            selectEl.innerHTML = '';
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = t('modpack.noneCreated');
            opt.disabled = true;
            opt.selected = true;
            selectEl.appendChild(opt);
            selectEl.disabled = true;
        };

        if (!Array.isArray(packs) || packs.length === 0) {
            hasAvailableModpack = false;
            populateEmptySelect(mainModpackSelect);
            populateEmptySelect(adminModpackSelect);
            await selectModpack(null);
            if (btnP2pJoin) btnP2pJoin.disabled = true;
            const btnText = document.getElementById('p2p-join-btn-text');
            if (btnText) btnText.textContent = t('modpack.noneAvailable');
        } else {
            hasAvailableModpack = true;
            const populateSelect = (selectEl) => {
                if (!selectEl) return;
                selectEl.disabled = false;
                selectEl.innerHTML = '';
                packs.forEach(pack => {
                    const opt = document.createElement('option');
                    opt.value = pack;
                    opt.textContent = pack;
                    selectEl.appendChild(opt);
                });
            };
            populateSelect(mainModpackSelect);
            populateSelect(adminModpackSelect);

            const saved = localStorage.getItem('selected_modpack');
            const selected = (saved && packs.includes(saved)) ? saved : packs[0];
            if (mainModpackSelect) mainModpackSelect.value = selected;
            if (adminModpackSelect) adminModpackSelect.value = selected;
            await selectModpack(selected);
        }

        updatePlayButtonState();
        updateStartServerButtonState();
        updateUninstallState();
        updateAdminModpackControls();
        checkP2PStatus();
    } catch (e) {
        console.error('Failed to load modpacks:', e);
    }
}

async function selectModpack(name) {
    if (!name) {
        localStorage.removeItem('selected_modpack');
        await ipcRenderer.invoke('set-modpack', null);
        if (modpackVersionElement) modpackVersionElement.textContent = '—';
        return;
    }
    localStorage.setItem('selected_modpack', name);
    await ipcRenderer.invoke('set-modpack', name);
    updateModpackVersion(); // Update version display for this pack
    checkP2PStatus();
}

mainModpackSelect.addEventListener('change', async (e) => {
    await selectModpack(e.target.value);
    // Sync admin selector
    if(adminModpackSelect) adminModpackSelect.value = e.target.value;
    updateUninstallState(); // Update trash icon visibility
});

async function updateModpackVersion() {
    try {
        const ver = await ipcRenderer.invoke('get-modpack-version');
        if (modpackVersionElement) modpackVersionElement.textContent = ver;
    } catch (e) {}
}

// --- MODPACK FOLDER & UNINSTALL LOGIC ---
const btnUninstallPack = document.getElementById('btn-uninstall-pack');
const btnOpenFolder = document.getElementById('btn-open-folder');

async function updateUninstallState() {
    const current = mainModpackSelect.value;
    if (!current) {
        if(btnUninstallPack) btnUninstallPack.classList.add('hidden');
        if(btnOpenFolder) btnOpenFolder.classList.add('hidden');
        return;
    }

    try {
        const isInstalled = await ipcRenderer.invoke('check-modpack-installed', current);
        if (isInstalled) {
            if(btnUninstallPack) {
                btnUninstallPack.classList.remove('hidden');
                btnUninstallPack.classList.remove('opacity-20', 'cursor-not-allowed');
                btnUninstallPack.title = t('play.uninstallTitle');
            }
            if(btnOpenFolder) {
                btnOpenFolder.classList.remove('hidden');
                btnOpenFolder.classList.remove('opacity-20', 'cursor-not-allowed');
                btnOpenFolder.title = t('play.openFolderAria');
            }
        } else {
            if(btnUninstallPack) {
                btnUninstallPack.classList.remove('hidden');
                btnUninstallPack.classList.add('opacity-20', 'cursor-not-allowed');
                btnUninstallPack.title = t('play.uninstallNotInstalled');
            }
            if(btnOpenFolder) {
                btnOpenFolder.classList.remove('hidden');
                btnOpenFolder.classList.add('opacity-20', 'cursor-not-allowed');
                btnOpenFolder.title = t('play.openFolderNotInstalled');
            }
        }
    } catch (e) { console.error(e); }
}

if (btnOpenFolder) {
    btnOpenFolder.addEventListener('click', async () => {
        if (btnOpenFolder.classList.contains('cursor-not-allowed')) return;
        const current = mainModpackSelect.value;
        if (!current) return;

        try {
            await ipcRenderer.invoke('open-modpack-folder', current);
        } catch (e) {
            console.error('Failed to open modpack folder:', e);
        }
    });
}

if (btnUninstallPack) {
    btnUninstallPack.addEventListener('click', async () => {
        if (btnUninstallPack.classList.contains('cursor-not-allowed')) return;

        const current = mainModpackSelect.value;
        if (!confirm(t('play.uninstallConfirm', { name: current }))) return;

        // UI Feedback
        const originalIcon = btnUninstallPack.innerHTML;
        btnUninstallPack.innerHTML = '<span class="animate-spin text-xs">...</span>';

        try {
            const res = await ipcRenderer.invoke('delete-local-modpack', current);
            if (res.success) {
                // Success
                alert(t('play.uninstallDone', { name: current }));
                updateUninstallState();

                // Update Play Button to show "Download" intent
                // Actually, since files are gone, next click on "Play" will re-download.
                // We could change text to "Télécharger" but "Lancer" covers both (Launch process includes download).
                // Let's just refresh the state.
            } else {
                alert(t('common.errorPrefix', { message: res.message }));
            }
        } catch (e) {
            alert(t('common.errorPrefix', { message: e.message }));
        }
        btnUninstallPack.innerHTML = originalIcon;
    });
}

// --- TAB MANAGEMENT ---
function switchTab(tab) {
    // Reset active classes
    navPlay.classList.remove('nav-active');
    navServer.classList.remove('nav-active');
    navSettings.classList.remove('nav-active');
    
    // Hide sections
    sectionPlay.classList.add('hidden');
    sectionServer.classList.add('hidden');
    
    // Remove animation classes to force re-trigger
    sectionPlay.classList.remove('animate-slide-up');
    sectionServer.classList.remove('animate-slide-up');

    // Trigger reflow to restart animation
    void sectionPlay.offsetWidth;
    void sectionServer.offsetWidth;

    if (tab === 'play') {
        navPlay.classList.add('nav-active');
        sectionPlay.classList.remove('hidden');
        sectionPlay.classList.add('animate-slide-up');
    } else if (tab === 'server') {
        navServer.classList.add('nav-active');
        sectionServer.classList.remove('hidden');
        sectionServer.classList.add('animate-slide-up');
    }
}

navPlay.addEventListener('click', () => switchTab('play'));
navServer.addEventListener('click', () => switchTab('server'));

// --- LOGGING ---
function appendGlobalLog(msg) {
    const div = document.createElement('div');
    div.textContent = `[${window.KoreI18n ? window.KoreI18n.formatTime() : new Date().toLocaleTimeString()}] ${msg}`;
    div.className = 'mb-1 border-b border-green-900/30';
    globalLogOutput.appendChild(div);
    globalLogOutput.scrollTop = globalLogOutput.scrollHeight;
}

ipcRenderer.on('log', (e, msg) => {
    console.log('[Main]', msg);
    appendGlobalLog(msg);
    
    // Heuristic Progress
    if (msg.includes('Connexion SSH')) updateProgress(20, t('progress.vaultCheck'));
    if (msg.includes('Téléchargement')) updateProgress(50, t('progress.fetchingData'));
    if (msg.includes('synchronisées')) updateProgress(80, t('progress.syncDone'));
    if (msg.includes('Démarrage')) updateProgress(90, t('progress.startingServer'));
    if (msg.includes('Serveur démarré')) updateProgress(100, t('progress.serverReady'));
});

ipcRenderer.on('server-log', (e, msg) => {
    const div = document.createElement('div');
    div.textContent = msg;
    consoleOutput.appendChild(div);
    consoleOutput.scrollTop = consoleOutput.scrollHeight;

    // Live mirror in Admin Console when viewing local hosted server
    const adminConsoleEl = document.getElementById('admin-console');
    if (
        adminConsoleMode === 'local-host' &&
        adminView && !adminView.classList.contains('hidden') &&
        adminConsoleEl && !adminConsoleEl.classList.contains('hidden') &&
        adminConsoleOutput
    ) {
        appendAdminConsoleChunk(msg);
    }
});

ipcRenderer.on('client-progress', (e, data) => {
    updateProgress(data.percentage, `${data.step} (${data.current}/${data.total})`);
});

ipcRenderer.on('client-download-details', (e, data) => {
    if (progressText) progressText.textContent = t('progress.dlFile', { filename: data.filename });
});

ipcRenderer.on('update-progress', (e, data) => {
    const progressBar = document.getElementById('update-progress-bar');
    if (progressBar && data.total > 0) {
        const percent = Math.floor((data.transferred / data.total) * 100);
        progressBar.style.width = `${percent}%`;
    }
});

const serverTransferProgress = document.getElementById('server-transfer-progress');
const serverTransferBar = document.getElementById('server-transfer-bar');
const serverTransferLabel = document.getElementById('server-transfer-label');
const serverTransferFile = document.getElementById('server-transfer-file');
const serverTransferStats = document.getElementById('server-transfer-stats');
const serverTransferPercent = document.getElementById('server-transfer-percent');
const serverTransferSpinner = document.getElementById('server-transfer-spinner');
let serverTransferHideTimer = null;

function formatBytesFr(bytes) {
    if (!bytes || bytes <= 0) return `0 ${t('units.b')}`;
    const units = [t('units.b'), t('units.kb'), t('units.mb'), t('units.gb')];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const val = bytes / Math.pow(1024, i);
    return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
}

function updateServerTransferUI(data) {
    if (!serverTransferProgress) return;
    if (serverTransferHideTimer) {
        clearTimeout(serverTransferHideTimer);
        serverTransferHideTimer = null;
    }

    serverTransferProgress.classList.remove('hidden');

    const percent = Math.max(0, Math.min(100, Number(data.percent) || 0));
    if (serverTransferBar) {
        serverTransferBar.style.width = `${percent}%`;
        if (percent >= 100) {
            serverTransferBar.classList.remove('from-indigo-500', 'to-violet-400');
            serverTransferBar.classList.add('from-emerald-500', 'to-teal-400');
        } else {
            serverTransferBar.classList.remove('from-emerald-500', 'to-teal-400');
            serverTransferBar.classList.add('from-indigo-500', 'to-violet-400');
        }
    }

    if (serverTransferLabel) {
        serverTransferLabel.textContent = data.label || (data.type === 'server-download' ? t('progress.serverDownload') : t('progress.serverUpload'));
    }
    if (serverTransferFile) {
        serverTransferFile.textContent = data.filename ? `(${data.filename})` : '';
    }
    if (serverTransferPercent) {
        serverTransferPercent.textContent = `${percent}%`;
        serverTransferPercent.className = percent >= 100
            ? 'text-xs font-mono font-bold text-emerald-400'
            : 'text-xs font-mono font-bold text-indigo-300';
    }
    if (serverTransferSpinner) {
        if (percent >= 100) serverTransferSpinner.classList.add('hidden');
        else serverTransferSpinner.classList.remove('hidden');
    }

    if (serverTransferStats) {
        const parts = [];
        if (data.totalBytes > 0) {
            parts.push(`${formatBytesFr(data.transferredBytes || 0)} / ${formatBytesFr(data.totalBytes)}`);
        } else if (data.total > 0) {
            parts.push(`${data.current || 0}/${data.total} fichiers`);
        }
        if (data.speedBytesPerSec > 0 && percent < 100) {
            parts.push(`${formatBytesFr(data.speedBytesPerSec)}/s`);
        }
        serverTransferStats.textContent = parts.join(' • ');
    }

    if (percent >= 100) {
        serverTransferHideTimer = setTimeout(() => {
            serverTransferProgress.classList.add('hidden');
        }, 2500);
    }
}

ipcRenderer.on('upload-progress', (e, data) => {
    if (data.type === 'server-upload' || data.type === 'server-download') {
        updateServerTransferUI(data);
        return;
    }

    const percent = data.total > 0 ? Math.round((data.current / data.total) * 100) : 0;
    if (data.type === 'upload-mods') {
        const btn = document.getElementById('btn-upload-mods');
        if (btn) btn.textContent = t('progress.clientPct', { percent, current: data.current, total: data.total });
    } else if (data.type === 'upload-server-mods') {
        const btn = document.getElementById('btn-upload-mods');
        if (btn) btn.textContent = t('progress.serverPct', { percent, current: data.current, total: data.total });
    } else if (data.type === 'upload-save') {
        const btn = document.getElementById('btn-upload-custom-save');
        if (btn) btn.textContent = t('progress.uploadPct', { percent, filename: data.filename });
    }
});

// Debug Toggle
btnDebugToggle.addEventListener('click', () => debugOverlay.classList.remove('hidden'));
btnDebugClose.addEventListener('click', () => debugOverlay.classList.add('hidden'));

// --- CONSOLE INPUT ---
consoleForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const cmd = consoleInput.value.trim();
    if (cmd) {
        ipcRenderer.send('server-command', cmd);
        consoleInput.value = '';
        
        // Echo command to console locally for feedback
        const div = document.createElement('div');
        div.textContent = `> ${cmd}`;
        div.className = 'text-white/50';
        consoleOutput.appendChild(div);
        consoleOutput.scrollTop = consoleOutput.scrollHeight;
    }
});

// --- SETTINGS LOGIC ---
function loadSettings() {
    const sRam = localStorage.getItem('kore_ram_server') || '4';
    const cRam = localStorage.getItem('kore_ram_client') || '4';
    sliderServer.value = sRam;
    valServer.textContent = sRam + 'G';
    sliderClient.value = cRam;
    valClient.textContent = cRam + 'G';
}
sliderServer.addEventListener('input', (e) => {
    valServer.textContent = e.target.value + 'G';
    localStorage.setItem('kore_ram_server', e.target.value);
});
sliderClient.addEventListener('input', (e) => {
    valClient.textContent = e.target.value + 'G';
    localStorage.setItem('kore_ram_client', e.target.value);
});
async function refreshSshSecurityBadges() {
    try {
        const config = await ipcRenderer.invoke('get-config');
        const badges = [
            document.getElementById('settings-ssh-badge'),
            document.getElementById('adm-ssh-auth-badge')
        ].filter(Boolean);

        badges.forEach((badge) => {
            if (!config) {
                badge.textContent = t('ssh.badgeUnconfigured');
                badge.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white/10 text-slate-300';
            } else if (config.authMethod === 'ssh-key') {
                badge.textContent = config.dpapiProtected ? t('ssh.badgeKeyDpapi') : t('ssh.badgeKeyEncrypted');
                badge.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
            } else {
                badge.textContent = t('ssh.badgePasswordLegacy');
                badge.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300';
            }
        });
    } catch (_) {}
}

navSettings.addEventListener('click', () => {
    modalSettings.classList.remove('hidden');
    syncModalBodyClass();
    refreshSshSecurityBadges();
});
btnCloseSettings.addEventListener('click', () => { modalSettings.classList.add('hidden'); syncModalBodyClass(); });
loadSettings();

// SFTP Config Loader
if (btnLoadConfig) {
    btnLoadConfig.addEventListener('click', async () => {
        const originalText = btnLoadConfig.innerHTML;
        btnLoadConfig.disabled = true;
        btnLoadConfig.innerHTML = '<span class="animate-spin text-white">...</span>';

        try {
            const res = await ipcRenderer.invoke('import-new-config');
            if (res.success) {
                const authLabel = res.authMethod === 'ssh-key'
                    ? t('ssh.importSuccessDpapi')
                    : t('ssh.importSuccessLegacy');
                alert(t('ssh.importSuccess', { authLabel }));
                await refreshSshSecurityBadges();
                sshConnected = true;
                consecutiveSshErrors = 0;
                hideSshRequiredOverlay();
                modalSettings.classList.add('hidden');
                syncModalBodyClass();

                // Recharger les modpacks / démarrer les services si c'était la première config
                startDashboardServices(true);
            } else if (!res.cancelled) {
                alert(t('common.errorPrefix', { message: res.message }));
            }
        } catch (e) {
            alert(t('common.errorPrefix', { message: e.message }));
        } finally {
            btnLoadConfig.disabled = false;
            btnLoadConfig.innerHTML = originalText;
        }
    });
}

// --- LOGIN OVERLAY (à la demande via « Se connecter » en bas à gauche) ---

function resetLoginModalState() {
    if (loginLoader) loginLoader.classList.add('hidden');
    if (btnLogin) btnLogin.classList.remove('hidden');
}

if (btnSidebarLogin) {
    btnSidebarLogin.addEventListener('click', () => {
        resetLoginModalState();
        viewLogin.classList.remove('hidden');
        syncModalBodyClass();
    });
}

function closeLoginModal() {
    if (!viewLogin || viewLogin.classList.contains('hidden')) return;
    if (loginLoader && !loginLoader.classList.contains('hidden')) return;
    viewLogin.classList.add('hidden');
    resetLoginModalState();
    syncModalBodyClass();
}

if (btnLoginClose) {
    btnLoginClose.addEventListener('click', closeLoginModal);
}

if (viewLogin) {
    viewLogin.addEventListener('click', (e) => {
        if (e.target === viewLogin) closeLoginModal();
    });
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLoginModal();
});

btnLogin.addEventListener('click', async () => {
    btnLogin.classList.add('hidden');
    loginLoader.classList.remove('hidden');
    
    const res = await ipcRenderer.invoke('login-ms');
    
    if (res.success) {
        updateAuthUI(res.profile);
        viewLogin.classList.add('hidden');
        resetLoginModalState();
        syncModalBodyClass();
    } else {
        alert(t('login.errorPrefix', { message: res.error }));
        btnLogin.classList.remove('hidden');
        loginLoader.classList.add('hidden');
    }
});

// --- SSH REQUIRED OVERLAY ACTIONS ---
if (btnSshLoadConfig) {
    btnSshLoadConfig.addEventListener('click', async () => {
        const originalHtml = btnSshLoadConfig.innerHTML;
        btnSshLoadConfig.disabled = true;
        btnSshLoadConfig.innerHTML = `<span class="animate-pulse">${t('common.checking')}</span>`;

        try {
            const res = await ipcRenderer.invoke('import-new-config');
            if (res.success) {
                const authLabel = res.authMethod === 'ssh-key'
                    ? t('ssh.importSuccessDpapi')
                    : t('ssh.importSuccessLegacy');
                alert(t('ssh.importSuccess', { authLabel }));
                sshConnected = true;
                consecutiveSshErrors = 0;
                hideSshRequiredOverlay();
                startDashboardServices(true);
            } else if (!res.cancelled) {
                if (sshRequiredReason) sshRequiredReason.textContent = res.message || t('ssh.importFailed');
                alert(t('common.errorPrefix', { message: res.message }));
            }
        } catch (e) {
            if (sshRequiredReason) sshRequiredReason.textContent = e.message;
            alert(t('common.errorPrefix', { message: e.message }));
        } finally {
            btnSshLoadConfig.disabled = false;
            btnSshLoadConfig.innerHTML = originalHtml;
        }
    });
}

if (btnSshRetry) {
    btnSshRetry.addEventListener('click', async () => {
        const originalText = btnSshRetry.textContent;
        btnSshRetry.disabled = true;
        btnSshRetry.textContent = t('common.testing');
        try {
            await checkAndApplySshGate();
        } finally {
            btnSshRetry.disabled = false;
            btnSshRetry.textContent = originalText;
        }
    });
}

// --- PROFILE DROPDOWN ---
btnProfile.addEventListener('click', (e) => {
    e.stopPropagation();
    profileDropdown.classList.toggle('hidden');
});

document.addEventListener('click', (e) => {
    if (!profileDropdown.classList.contains('hidden') && !btnProfile.contains(e.target) && !profileDropdown.contains(e.target)) {
        profileDropdown.classList.add('hidden');
    }
});

btnLogout.addEventListener('click', async () => {
    if (!confirm(t('profile.logoutConfirm'))) return;
    await ipcRenderer.invoke('logout').catch(() => {});
    profileDropdown.classList.add('hidden');
    updateAuthUI(null);
});

// --- PROGRESS BAR ---
function updateProgress(percent, text) {
    if (isGameRunning) {
        text = t('play.gameRunning');
    }
    progressContainer.classList.remove('hidden');
    if (text) progressText.textContent = text;
}

// --- HOST SESSION (Server) ---
btnStartServer.addEventListener('click', async () => {
    if (!isUserLoggedIn || !hasAvailableModpack) return;
    btnStartServer.disabled = true;
    btnStartServer.style.opacity = '0.5';

    updateProgress(5, t('p2p.checkingSsh'));

    const sshOk = await ensureSshBeforeAction();
    if (!sshOk) {
        progressContainer.classList.add('hidden');
        updateStartServerButtonState();
        return;
    }

    updateProgress(10, t('server.initHost'));
    
    const ram = valServer.textContent;
    try {
        const res = await ipcRenderer.invoke('start-local-server', { serverRam: ram });
        if (res.success) {
            updateProgress(100, t('server.active'));
            setTimeout(() => progressContainer.classList.add('hidden'), 2000);
            
            // Show Stop Button & Console Input
            stopOverlay.classList.remove('hidden');
            consoleForm.classList.remove('hidden');
            
        } else if (res && res.sshError) {
            progressContainer.classList.add('hidden');
            sshConnected = false;
            showSshRequiredOverlay(res.sshError);
            updateStartServerButtonState();
        } else {
            alert(res.message);
            updateStartServerButtonState();
        }
    } catch (e) {
        alert(t('common.errorPrefix', { message: e.message }));
        updateStartServerButtonState();
    }
});

// --- STOP HOST ---
let isServerSyncing = false;
const DEFAULT_STOP_BTN_HTML = `
    <svg class="size-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 10a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z"/></svg>
    Arrêter &amp; sauvegarder
`;

function setStopButtonSyncing(label = t('server.savingBtn')) {
    isServerSyncing = true;
    stopOverlay.classList.remove('hidden');
    consoleForm.classList.add('hidden');
    btnStopSync.disabled = true;
    btnStopSync.classList.add('opacity-70', 'cursor-not-allowed');
    btnStopSync.classList.remove('bg-red-500/20', 'hover:bg-red-500', 'text-red-300', 'hover:text-white');
    btnStopSync.classList.add('bg-amber-500/20', 'text-amber-300');
    btnStopSync.innerHTML = `
        <span class="size-3 border-2 border-amber-300/30 border-t-amber-300 rounded-full animate-spin inline-block"></span>
        ${label}
    `;
}

function resetStopButton() {
    isServerSyncing = false;
    btnStopSync.disabled = false;
    btnStopSync.classList.remove('opacity-70', 'cursor-not-allowed', 'bg-amber-500/20', 'text-amber-300');
    btnStopSync.classList.add('bg-red-500/20', 'hover:bg-red-500', 'text-red-300', 'hover:text-white');
    btnStopSync.innerHTML = DEFAULT_STOP_BTN_HTML;
}

ipcRenderer.on('server-syncing', (e, data) => {
    const label = data && data.phase === 'stopping' ? t('server.stoppingBtn') : t('server.savingBtn');
    setStopButtonSyncing(label);
    updateProgress(85, label);
});

btnStopSync.addEventListener('click', async () => {
    if (isServerSyncing) return;
    if (!confirm(t('server.confirmStop'))) return;

    setStopButtonSyncing(t('server.stoppingBtn'));

    try {
        await ipcRenderer.invoke('stop-and-sync');
    } catch (e) {
        alert(t('server.stopError', { message: e.message }));
        resetStopButton();
        consoleForm.classList.remove('hidden');
    }
});

// --- PLAY CLIENT ---
let originalPlayHtml = '';

// Capture original HTML once
if (btnPlayClient) originalPlayHtml = btnPlayClient.innerHTML;

btnPlayClient.addEventListener('click', async () => {
    if ((!isUserLoggedIn || !hasAvailableModpack) && !isGameRunning) return;
    if (isGameRunning) {
        if (!confirm(t('play.confirmKill'))) return;
        btnPlayClient.disabled = true;
        btnPlayClient.innerHTML = `<span class="animate-pulse">${t('play.stopping')}</span>`;
        await ipcRenderer.invoke('kill-client');
        return;
    }

    btnPlayClient.disabled = true;
    btnPlayClient.innerHTML = `<span class="animate-pulse">${t('play.checkingSsh')}</span>`;

    const sshOk = await ensureSshBeforeAction();
    if (!sshOk) {
        progressContainer.classList.add('hidden');
        btnPlayClient.innerHTML = originalPlayHtml;
        updatePlayButtonState();
        return;
    }

    btnPlayClient.innerHTML = `<span class="animate-pulse">${t('play.launching')}</span>`;
    
    const ram = valClient.textContent;
    try {
        const res = await ipcRenderer.invoke('launch-client', { clientRam: ram });

        if (res && res.sshError) {
            progressContainer.classList.add('hidden');
            isGameRunning = false;
            btnPlayClient.innerHTML = originalPlayHtml;
            updatePlayButtonState();
            sshConnected = false;
            showSshRequiredOverlay(res.sshError);
            return;
        }
        
        if (!res.success) {
            throw new Error(res.message || 'Erreur inconnue au lancement.');
        }

        // Success - Game Launched
        isGameRunning = true;
        btnPlayClient.disabled = false;
        
        // Transform to Stop Button
        btnPlayClient.innerHTML = `
            <div class="bg-red-600 hover:bg-red-500 text-white font-semibold py-3.5 px-6 rounded-xl text-sm flex items-center justify-center gap-2.5 shadow-md shadow-red-950/50 transition-colors">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
                <span>Arrêter le jeu</span>
            </div>
        `;
        
        updateProgress(100, t('play.gameRunning'));

    } catch (e) {
        alert(t('play.launchError', { message: e.message }));
        btnPlayClient.innerHTML = originalPlayHtml;
        isGameRunning = false;
        updatePlayButtonState();
    }
});

ipcRenderer.on('client-launched', () => {
    // Refresh folder and uninstall buttons state once download is complete and game starts
    updateUninstallState();
});

ipcRenderer.on('client-closed', () => {
    isGameRunning = false;
    btnPlayClient.innerHTML = originalPlayHtml;
    updatePlayButtonState();
    updateProgress(0, t('play.gameClosed'));
    setTimeout(() => progressContainer.classList.add('hidden'), 2000);
});

ipcRenderer.on('server-stopped', () => {
    updateProgress(100, t('server.sessionEnded'));
    setTimeout(() => progressContainer.classList.add('hidden'), 2000);
    
    // Hide Stop Button Overlay & Console Input
    stopOverlay.classList.add('hidden');
    consoleForm.classList.add('hidden');
    
    // Reset Start Button
    updateStartServerButtonState();
    
    // Reset Stop Button State (for next time)
    resetStopButton();
    if (serverTransferProgress) serverTransferProgress.classList.add('hidden');
    
    alert(t('server.stoppedAndSaved'));
});

// --- MONITORING LOOP ---
let monitorInterval;
let maintenanceBypassed = false;
function startMonitoring() {
    if (monitorInterval) clearInterval(monitorInterval);
    
    const check = async () => {
        try {
            // Check maintenance mode first
            const maintenanceStatus = await ipcRenderer.invoke('check-maintenance-status');
            if (maintenanceStatus && maintenanceStatus.active && !maintenanceBypassed) {
                if (maintenanceView) maintenanceView.classList.remove('hidden');
                if (maintenanceTimeDisplay) {
                    if (maintenanceStatus.time) {
                        (maintenanceTimeDisplay.querySelector('[data-maint-time]') || maintenanceTimeDisplay.querySelector('span')).textContent = maintenanceStatus.time;
                        maintenanceTimeDisplay.classList.remove('hidden');
                    } else {
                        maintenanceTimeDisplay.classList.add('hidden');
                    }
                }
            } else {
                if (maintenanceView) maintenanceView.classList.add('hidden');
                if (maintenanceStatus && !maintenanceStatus.active) maintenanceBypassed = false; // Reset bypass if maintenance is turned off
            }

            const status = await ipcRenderer.invoke('check-lock-status');
            const isLocked = typeof status === 'object' ? status.locked : status;
            const isHost = typeof status === 'object' ? status.isHost : false;
            const isSyncing = typeof status === 'object' ? Boolean(status.isSyncing) : false;
            const hasSshError = typeof status === 'object' ? Boolean(status.sshError) : false;

            if (hasSshError) {
                consecutiveSshErrors += 1;
                if (consecutiveSshErrors >= 2) {
                    const ssh = await ipcRenderer.invoke('check-ssh-status');
                    if (!ssh || !ssh.connected) {
                        sshConnected = false;
                        showSshRequiredOverlay(ssh || { badge: t('ssh.lostBadge'), message: t('ssh.lostMessage') });
                    } else {
                        consecutiveSshErrors = 0;
                    }
                }
            } else {
                consecutiveSshErrors = 0;
            }

            isServerLockedRemote = isLocked;
            
            if (isLocked) {
                // LOCKED (Busy or Running)
                statusLockText.textContent = hasSshError ? t('status.offline') : (isSyncing ? t('status.saving') : t('status.inSession'));
                statusLockText.classList.remove('text-green-400');
                statusLockText.classList.remove('text-white/60');
                statusLockText.classList.add('text-yellow-400');
                
                // Disable Start Button
                updateStartServerButtonState();
                
                // If we are the host, ENSURE the stop controls are visible (and reflect syncing state)
                if (isHost) {
                    if (isSyncing && !isServerSyncing) {
                        setStopButtonSyncing(t('server.savingBtn'));
                    } else if (!isSyncing && stopOverlay.classList.contains('hidden')) {
                        stopOverlay.classList.remove('hidden');
                        consoleForm.classList.remove('hidden');
                    }
                }

            } else {
                // UNLOCKED (Free)
                statusLockText.textContent = (!hasAvailableModpack && !hasSshError) ? t('modpack.noneShort') : t('status.free');
                statusLockText.classList.remove('text-yellow-400');
                statusLockText.classList.remove('text-green-400');
                statusLockText.classList.add('text-white/60');
                
                // Enable Host ONLY if logged in
                updateStartServerButtonState();
                
                // If the server is free, we shouldn't see stop controls.
                if (!stopOverlay.classList.contains('hidden')) {
                     stopOverlay.classList.add('hidden');
                     consoleForm.classList.add('hidden');
                }
            }
        } catch (e) {
            statusLockText.textContent = t('status.error');
        }
    };
    
    check();
    monitorInterval = setInterval(check, 5000);
}

// --- ADMIN PANEL LOGIC ---

const adminView = document.getElementById('admin-view');
const adminAuthView = document.getElementById('admin-auth-view');
const btnOpenAdmin = document.getElementById('btn-open-admin');
const btnAdminClose = document.getElementById('btn-admin-close');

// Auth
const btnAdminAuthCancel = document.getElementById('btn-admin-auth-cancel');
const btnAdminAuthConfirm = document.getElementById('btn-admin-auth-confirm');
const inputAdminPass = document.getElementById('admin-password-input');

// Inputs
const admAdminPass = document.getElementById('adm-admin-pass');
// Modpack Inputs
const mpMcVer = document.getElementById('mp-mc-ver');
const mpForgeVer = document.getElementById('mp-forge-ver');
const mpModpackVer = document.getElementById('mp-modpack-ver'); // ADDED
const mpModsUpload = document.getElementById('mp-mods-upload');

// Buttons
const btnAdmSave = document.getElementById('btn-adm-save');
const btnUpdateVersions = document.getElementById('btn-update-versions');
const mpLoaderSelect = document.getElementById('mp-loader-select');
const btnDeleteRemoteModpack = document.getElementById('btn-delete-remote-modpack');
const btnUploadMods = document.getElementById('btn-upload-mods');
const btnToggleMaintenance = document.getElementById('btn-toggle-maintenance');
const btnToggleForceSsh = document.getElementById('btn-toggle-force-ssh');
const forceSshBadge = document.getElementById('force-ssh-badge');
const adminVmDiskFree = document.getElementById('admin-vm-disk-free');
const adminVmDiskBar = document.getElementById('admin-vm-disk-bar');
const adminVmDiskDetail = document.getElementById('admin-vm-disk-detail');
const adminVmDiskPct = document.getElementById('admin-vm-disk-pct');
const btnRefreshVmDisk = document.getElementById('btn-refresh-vm-disk');

// Maintenance View
const maintenanceView = document.getElementById('maintenance-view');
const maintenancePassInput = document.getElementById('maintenance-password-input');
const btnMaintenanceBypass = document.getElementById('btn-maintenance-bypass');
const maintenanceTimeDisplay = document.getElementById('maintenance-time-display');
const maintenanceTimeInput = document.getElementById('maintenance-time-input');

// Remote Console
const formRemoteConsole = document.getElementById('remote-console-form');
const inputRemoteCmd = document.getElementById('remote-cmd-input');
const adminConsoleOutput = document.getElementById('admin-console-output');
const adminConsoleStatusBadge = document.getElementById('admin-console-status-badge');
const adminConsoleModpack = document.getElementById('admin-console-modpack');
const btnRefreshAdminConsole = document.getElementById('btn-refresh-admin-console');
const btnClearAdminConsole = document.getElementById('btn-clear-admin-console');
let adminConsolePollTimer = null;
let adminConsoleMode = 'offline';
let adminConsoleLastContent = null;

// New modpack pop-in
const btnOpenNewModpack = document.getElementById('btn-open-new-modpack');
const btnCancelNewModpack = document.getElementById('btn-cancel-new-modpack');
const adminNewModpackModal = document.getElementById('admin-new-modpack-modal');

// Mods search & Config switcher
const mpModsSearch = document.getElementById('mp-mods-search');
const tabPropsQuick = document.getElementById('tab-props-quick');
const tabPropsRaw = document.getElementById('tab-props-raw');
const panelPropsQuick = document.getElementById('panel-props-quick');
const panelPropsRaw = document.getElementById('panel-props-raw');

// Tabs
const adminTabs = document.querySelectorAll('.admin-tab-btn');
const adminSections = document.querySelectorAll('.admin-section');

function syncModalBodyClass() {
    const anyModalOpen = [adminView, adminAuthView, modalSettings, maintenanceView, sshRequiredView, viewLogin]
        .some(el => el && !el.classList.contains('hidden'));
    document.body.classList.toggle('modal-open', anyModalOpen);
}

// 1. Open/Close & Auth
btnOpenAdmin.addEventListener('click', () => {
    inputAdminPass.value = '';
    inputAdminPass.disabled = false; // Reset state
    adminAuthView.classList.remove('hidden');
    syncModalBodyClass();
    inputAdminPass.focus();
});

btnAdminAuthCancel.addEventListener('click', () => {
    adminAuthView.classList.add('hidden');
    syncModalBodyClass();
    inputAdminPass.disabled = false;
});

// Allow Enter key to submit password
inputAdminPass.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') btnAdminAuthConfirm.click();
});

btnAdminAuthConfirm.addEventListener('click', async () => {
    const pass = inputAdminPass.value;
    
    inputAdminPass.disabled = true; // Prevent double submit
    btnAdminAuthConfirm.disabled = true;
    
    try {
        const isValid = await ipcRenderer.invoke('verify-admin-pass', pass);
        
        if (isValid) {
            adminAuthView.classList.add('hidden');
            loadAdminPanel();
        } else {
            alert(t('admin.wrongPassword'));
            inputAdminPass.disabled = false;
            inputAdminPass.focus();
        }
    } catch(e) {
        alert(t('common.errorPrefix', { message: e.message }));
        inputAdminPass.disabled = false;
    }
    
    btnAdminAuthConfirm.disabled = false;
});

async function loadAdminDiskSpace() {
    if (!adminVmDiskFree || !adminVmDiskBar || !adminVmDiskDetail) return;
    if (btnRefreshVmDisk) btnRefreshVmDisk.disabled = true;
    adminVmDiskDetail.textContent = t('admin.diskRefreshing');
    try {
        const res = await ipcRenderer.invoke('get-remote-disk-space');
        if (!res || !res.success) {
            adminVmDiskFree.className = 'text-xs font-bold text-slate-300 tabular-nums';
            adminVmDiskFree.textContent = t('admin.diskUnavailable');
            if (adminVmDiskPct) adminVmDiskPct.textContent = '';
            adminVmDiskBar.className = 'h-full rounded-full bg-slate-500 transition-all duration-300';
            adminVmDiskBar.style.width = '0%';
            adminVmDiskDetail.textContent = t('admin.diskReadError');
            return;
        }
        if (!res.supported) {
            adminVmDiskFree.className = 'text-xs font-bold text-slate-300 tabular-nums';
            adminVmDiskFree.textContent = t('admin.diskUnsupported');
            if (adminVmDiskPct) adminVmDiskPct.textContent = '';
            adminVmDiskBar.className = 'h-full rounded-full bg-slate-500 transition-all duration-300';
            adminVmDiskBar.style.width = '0%';
            adminVmDiskDetail.textContent = t('admin.diskMissingExt');
            return;
        }

        const pct = Math.min(100, Math.max(0, Number(res.usedPercent) || 0));
        let barColor = 'bg-indigo-500';
        let freeColor = 'text-emerald-300';
        if (pct >= 90) {
            barColor = 'bg-red-500';
            freeColor = 'text-red-300';
        } else if (pct >= 75) {
            barColor = 'bg-amber-500';
            freeColor = 'text-amber-300';
        }

        adminVmDiskFree.className = `text-xs font-bold ${freeColor} tabular-nums`;
        adminVmDiskFree.textContent = `${formatFileSizeBytes(res.freeBytes)} ${t('common.free')}`;
        if (adminVmDiskPct) adminVmDiskPct.textContent = `${pct} %`;
        adminVmDiskBar.className = `h-full rounded-full ${barColor} transition-all duration-300`;
        adminVmDiskBar.style.width = `${pct}%`;
        adminVmDiskDetail.textContent = `${formatFileSizeBytes(res.usedBytes)} / ${formatFileSizeBytes(res.totalBytes)}`;
    } catch (_) {
        adminVmDiskFree.className = 'text-xs font-bold text-slate-300 tabular-nums';
        adminVmDiskFree.textContent = t('admin.diskUnavailable');
        if (adminVmDiskPct) adminVmDiskPct.textContent = '';
        adminVmDiskBar.className = 'h-full rounded-full bg-slate-500 transition-all duration-300';
        adminVmDiskBar.style.width = '0%';
        adminVmDiskDetail.textContent = t('admin.diskReadError');
    } finally {
        if (btnRefreshVmDisk) btnRefreshVmDisk.disabled = false;
    }
}

if (btnRefreshVmDisk) {
    btnRefreshVmDisk.addEventListener('click', () => {
        loadAdminDiskSpace().catch(() => {});
    });
}

function getActiveAdminTabId() {
    const activeBtn = Array.from(adminTabs).find(b => b.classList.contains('active'));
    return activeBtn ? activeBtn.dataset.tab : 'admin-mods';
}

function loadActiveAdminTabContent(tabId) {
    if (tabId === 'admin-mods') {
        updateModsTargetUI();
        loadModsList();
    } else if (tabId === 'admin-modpack') {
        loadVersions();
    } else if (tabId === 'admin-maint') {
        loadSavesList();
    } else if (tabId === 'admin-config') {
        loadServerProperties();
    } else if (tabId === 'admin-updates') {
        loadLauncherUpdatesList();
    } else if (tabId === 'admin-console') {
        startAdminConsolePolling();
    }
}

async function loadAdminPanel() {
    // Load sanitized public config from main (no SSH secrets ever exposed)
    try {
        const config = await ipcRenderer.invoke('get-config');
        if (config) {
            admAdminPass.value = config.adminPassword || 'admin';
        }
        await refreshSshSecurityBadges();
        await loadModpacks(); // Refresh list inside admin too
        await refreshMaintenanceButton(); // Check maintenance state and set toggle button correctly
        await refreshForceSshButton(); // Check Force Reverse SSH state
    } catch(e) { console.error(e); }

    loadAdminDiskSpace().catch(() => {});
    adminView.classList.remove('hidden');
    syncModalBodyClass();
    loadActiveAdminTabContent(getActiveAdminTabId());
}

// Admin Modpack Selection
if(adminModpackSelect) {
    adminModpackSelect.addEventListener('change', async (e) => {
        await selectModpack(e.target.value);
        mainModpackSelect.value = e.target.value; // Sync main
        loadVersions();
        loadModsList();
        const maintSection = document.getElementById('admin-maint');
        if (maintSection && !maintSection.classList.contains('hidden')) loadSavesList();
        const cfgSection = document.getElementById('admin-config');
        if (cfgSection && !cfgSection.classList.contains('hidden')) loadServerProperties();
        const consoleSection = document.getElementById('admin-console');
        if (consoleSection && !consoleSection.classList.contains('hidden')) {
            adminConsoleLastContent = null;
            refreshAdminConsoleLogs();
        }
    });
}

// Pop-in Nouveau Modpack
if (btnOpenNewModpack && adminNewModpackModal) {
    btnOpenNewModpack.addEventListener('click', () => {
        adminNewModpackModal.classList.remove('hidden');
        if (inputNewModpack) inputNewModpack.focus();
    });
}
if (btnCancelNewModpack && adminNewModpackModal) {
    btnCancelNewModpack.addEventListener('click', () => {
        adminNewModpackModal.classList.add('hidden');
    });
}
if (adminNewModpackModal) {
    adminNewModpackModal.addEventListener('click', (e) => {
        if (e.target === adminNewModpackModal) {
            adminNewModpackModal.classList.add('hidden');
        }
    });
}

// Create Modpack Logic
if (btnForceUnlockModpack) {
    btnForceUnlockModpack.addEventListener('click', async () => {
        const targetPack = (adminModpackSelect && adminModpackSelect.value) || getCurrentModpackName();
        if (!hasAvailableModpack || !targetPack) {
            return alert(t('modpack.noneCreated'));
        }
        if (!confirm(t('admin.modpackUnlockConfirm', { name: targetPack }))) {
            return;
        }
        const originalText = btnForceUnlockModpack.textContent;
        btnForceUnlockModpack.disabled = true;
        btnForceUnlockModpack.textContent = t('common.deleting');
        try {
            const res = await ipcRenderer.invoke('force-unlock-modpack', targetPack);
            if (!res || !res.success) {
                alert(t('common.errorPrefix', { message: (res && res.message) || t('admin.modpackUnlockFailed') }));
            } else if (res.removedFiles && res.removedFiles.length > 0) {
                alert(t('admin.modpackUnlockDone', { name: targetPack, files: res.removedFiles.join(', ') }));
            } else {
                alert(t('admin.modpackUnlockNone', { name: targetPack }));
            }
            checkP2PStatus();
        } catch (e) {
            alert(t('common.errorPrefix', { message: e.message }));
        } finally {
            btnForceUnlockModpack.textContent = originalText;
            btnForceUnlockModpack.disabled = !hasAvailableModpack;
        }
    });
}

if(btnCreateModpack) {
    btnCreateModpack.addEventListener('click', async () => {
        const name = inputNewModpack.value.trim();
        const loader = inputNewModpackLoader ? inputNewModpackLoader.value : 'forge';
        if (!name) return alert(t('modpack.invalidName'));
        // Prevent spaces/weird chars if needed, but sftp handles usually
        if (!/^[a-zA-Z0-9_-]+$/.test(name)) return alert(t('modpack.invalidNameRule'));
        
        if (!confirm(t('admin.newModpackConfirm', { name, loader: loader.toUpperCase() }))) return;
        
        btnCreateModpack.disabled = true;
        try {
            const res = await ipcRenderer.invoke('create-modpack', { name, loader });
            if(res.success) {
                alert(t('admin.newModpackCreated'));
                inputNewModpack.value = '';
                if (adminNewModpackModal) adminNewModpackModal.classList.add('hidden');
                await loadModpacks();
                if (mainModpackSelect) mainModpackSelect.value = name;
                if (adminModpackSelect) adminModpackSelect.value = name;
                await selectModpack(name);
                updateUninstallState();
                loadVersions();
                loadModsList();
            } else {
                alert(t('common.errorPrefix', { message: res.message }));
            }
        } catch(e) { alert(t('common.errorPrefix', { message: e.message })); }
        btnCreateModpack.disabled = false;
    });
}

function applyLoaderLabel(loader) {
    const lblForgeVer = document.getElementById('lbl-forge-ver');
    if (!lblForgeVer) return;
    if (loader === 'neoforge') {
        lblForgeVer.textContent = t('admin.modpackNeoforgeVer');
        if (mpForgeVer) mpForgeVer.placeholder = 'Ex: 20.4.236';
    } else {
        lblForgeVer.textContent = t('admin.modpackForgeVer');
        if (mpForgeVer) mpForgeVer.placeholder = 'Ex: 47.1.0';
    }
}

if (mpLoaderSelect) {
    mpLoaderSelect.addEventListener('change', (e) => {
        applyLoaderLabel(e.target.value);
    });
}

if (btnDeleteRemoteModpack) {
    btnDeleteRemoteModpack.addEventListener('click', async () => {
        const targetPack = (adminModpackSelect && adminModpackSelect.value) || getCurrentModpackName();
        if (!hasAvailableModpack || !targetPack) {
            return alert(t('modpack.noneCreated'));
        }
        if (!confirm(t('admin.modpackDeleteConfirm', { name: targetPack }))) {
            return;
        }
        const typed = prompt(t('admin.modpackDeletePrompt', { name: targetPack }));
        if (typed !== targetPack) {
            if (typed !== null) alert(t('admin.modpackDeleteCancelled'));
            return;
        }
        const originalText = btnDeleteRemoteModpack.textContent;
        btnDeleteRemoteModpack.disabled = true;
        btnDeleteRemoteModpack.textContent = t('common.deleting');
        try {
            const res = await ipcRenderer.invoke('delete-remote-modpack', targetPack);
            if (!res || !res.success) {
                alert(t('common.errorPrefix', { message: (res && res.message) || t('admin.modpackDeleteFailed') }));
                return;
            }
            alert(t('admin.modpackDeleteDone', { name: res.name }));
            await loadModpacks();
            loadVersions();
            loadModsList();
            loadAdminDiskSpace().catch(() => {});
        } catch (e) {
            alert(t('common.errorPrefix', { message: e.message }));
        } finally {
            btnDeleteRemoteModpack.textContent = originalText;
            btnDeleteRemoteModpack.disabled = !hasAvailableModpack;
        }
    });
}

async function loadVersions() {
    try {
        const versions = await ipcRenderer.invoke('get-all-versions');
        if(mpMcVer) mpMcVer.value = versions.mc || '';
        if(mpForgeVer) mpForgeVer.value = versions.forge || '';
        if(mpModpackVer) mpModpackVer.value = versions.modpack || '';
        const loader = versions.loader === 'neoforge' ? 'neoforge' : 'forge';
        if (mpLoaderSelect) mpLoaderSelect.value = loader;
        applyLoaderLabel(loader);
    } catch(e) { console.error(e); }
}

btnAdminClose.addEventListener('click', () => {
    stopAdminConsolePolling();
    if (adminNewModpackModal) adminNewModpackModal.classList.add('hidden');
    adminView.classList.add('hidden');
    syncModalBodyClass();
    ipcRenderer.send('admin-session-lock');
});

// 2. Tabs
adminTabs.forEach(btn => {
    btn.addEventListener('click', () => {
        // UI Active State
        adminTabs.forEach(b => {
            b.classList.remove('active', 'bg-white/10', 'font-semibold', 'text-white');
            b.classList.add('text-white/50');
        });
        btn.classList.add('active', 'bg-white/10', 'font-semibold', 'text-white');
        btn.classList.remove('text-white/50');
        
        // Show Section
        const target = btn.dataset.tab;
        adminSections.forEach(sec => {
            sec.classList.add('hidden');
            sec.classList.remove('animate-fade-in');
        });

        const targetEl = document.getElementById(target);
        // Trigger reflow to restart animation
        void targetEl.offsetWidth;
        targetEl.classList.remove('hidden');
        targetEl.classList.add('animate-fade-in');
    });
});

// 4. Actions

// Save Password (only sends allowed non-secret field to main.js)
btnAdmSave.addEventListener('click', async () => {
    const newPass = admAdminPass.value || 'admin';
    
    try {
        await ipcRenderer.invoke('save-config', { adminPassword: newPass });
        await ipcRenderer.invoke('save-remote-admin-pass', newPass);
        alert(t('admin.secPassSaved'));
    } catch(e) {
        alert(t('admin.secPassError', { message: e.message }));
    }
});

// Export Sealed Config (.kore) from active SSH-key config
const btnExportSealedConfig = document.getElementById('btn-export-sealed-config');
const inputAdmExportCode = document.getElementById('adm-export-code');

if (btnExportSealedConfig) {
    btnExportSealedConfig.addEventListener('click', async () => {
        btnExportSealedConfig.disabled = true;
        const originalText = btnExportSealedConfig.textContent;
        btnExportSealedConfig.textContent = t('common.exporting');
        try {
            const activationCode = inputAdmExportCode ? inputAdmExportCode.value.trim() : '';
            const res = await ipcRenderer.invoke('export-sealed-config', { activationCode });
            if (res.success) {
                if (inputAdmExportCode) inputAdmExportCode.value = '';
                const codeNote = res.requiresCode
                    ? t('admin.secExportSuccessCode')
                    : t('admin.secExportSuccessOpen');
                alert(t('admin.secExportDone', { note: codeNote }));
            } else if (!res.cancelled) {
                alert(t('common.errorPrefix', { message: res.message }));
            }
        } catch (e) {
            alert(t('common.errorPrefix', { message: e.message }));
        } finally {
            btnExportSealedConfig.disabled = false;
            btnExportSealedConfig.textContent = originalText;
        }
    });
}

// Maintenance Mode Actions
let isMaintenanceActive = false;
async function refreshMaintenanceButton() {
    if (!btnToggleMaintenance) return;
    const maintenanceStatus = await ipcRenderer.invoke('check-maintenance-status');
    isMaintenanceActive = maintenanceStatus && maintenanceStatus.active;
    if (isMaintenanceActive) {
        btnToggleMaintenance.textContent = t('admin.secMaintDisable');
        btnToggleMaintenance.classList.replace('bg-red-600', 'bg-green-600');
        btnToggleMaintenance.classList.replace('hover:bg-red-700', 'hover:bg-green-700');
        btnToggleMaintenance.classList.replace('shadow-red-500/20', 'shadow-green-500/20');
        if (maintenanceTimeInput) {
            maintenanceTimeInput.value = maintenanceStatus.time || "";
            maintenanceTimeInput.disabled = true;
            maintenanceTimeInput.classList.add('opacity-50');
        }
    } else {
        btnToggleMaintenance.textContent = t('admin.secMaintEnable');
        btnToggleMaintenance.classList.replace('bg-green-600', 'bg-red-600');
        btnToggleMaintenance.classList.replace('hover:bg-green-700', 'hover:bg-red-700');
        btnToggleMaintenance.classList.replace('shadow-green-500/20', 'shadow-red-500/20');
        if (maintenanceTimeInput) {
            maintenanceTimeInput.disabled = false;
            maintenanceTimeInput.classList.remove('opacity-50');
        }
    }
}

if (btnToggleMaintenance) {
    btnToggleMaintenance.addEventListener('click', async () => {
        btnToggleMaintenance.disabled = true;
        const time = maintenanceTimeInput ? maintenanceTimeInput.value : "";
        try {
            const result = await ipcRenderer.invoke('toggle-maintenance', { active: !isMaintenanceActive, time: time });
            if (result.success) {
                await refreshMaintenanceButton();
                if (!isMaintenanceActive && maintenanceTimeInput) maintenanceTimeInput.value = ""; // Clear input if it was deactivated
                alert(isMaintenanceActive ? t('admin.secMaintEnabledMsg') : t('admin.secMaintDisabledMsg'));
            } else {
                alert(t('common.errorPrefix', { message: result.message }));
            }
        } catch (e) {
            alert(t('common.errorPrefix', { message: e.message }));
        }
        btnToggleMaintenance.disabled = false;
    });
}

// Force Reverse SSH Relay Actions
let isForceSshActive = false;
async function refreshForceSshButton() {
    if (!btnToggleForceSsh) return;
    try {
        const status = await ipcRenderer.invoke('check-force-ssh-relay');
        isForceSshActive = Boolean(status && status.active);
    } catch (e) {
        isForceSshActive = false;
    }

    if (isForceSshActive) {
        btnToggleForceSsh.textContent = t('admin.secRelayDisable');
        btnToggleForceSsh.classList.remove('bg-indigo-600', 'hover:bg-indigo-700', 'shadow-indigo-500/20');
        btnToggleForceSsh.classList.add('bg-amber-600', 'hover:bg-amber-700', 'shadow-amber-500/20');
        if (forceSshBadge) {
            forceSshBadge.textContent = t('admin.secRelayBadgeForced');
            forceSshBadge.className = "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300";
        }
    } else {
        btnToggleForceSsh.textContent = t('admin.secRelayEnable');
        btnToggleForceSsh.classList.remove('bg-amber-600', 'hover:bg-amber-700', 'shadow-amber-500/20');
        btnToggleForceSsh.classList.add('bg-indigo-600', 'hover:bg-indigo-700', 'shadow-indigo-500/20');
        if (forceSshBadge) {
            forceSshBadge.textContent = t('admin.secRelayBadgeAuto');
            forceSshBadge.className = "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-white/10 text-slate-300";
        }
    }
}

if (btnToggleForceSsh) {
    btnToggleForceSsh.addEventListener('click', async () => {
        btnToggleForceSsh.disabled = true;
        try {
            const result = await ipcRenderer.invoke('toggle-force-ssh-relay', { active: !isForceSshActive });
            if (result.success) {
                await refreshForceSshButton();
                alert(isForceSshActive
                    ? t('admin.secRelayEnabledMsg')
                    : t('admin.secRelayDisabledMsg'));
            } else {
                alert(t('common.errorPrefix', { message: result.message }));
            }
        } catch (e) {
            alert(t('common.errorPrefix', { message: e.message }));
        }
        btnToggleForceSsh.disabled = false;
    });
}

// Bypass Maintenance Overlay
if (btnMaintenanceBypass) {
    maintenancePassInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') btnMaintenanceBypass.click();
    });

    btnMaintenanceBypass.addEventListener('click', async () => {
        const pass = maintenancePassInput.value;
        if (!pass) return alert(t('admin.enterPassword'));
        btnMaintenanceBypass.disabled = true;
        try {
            const isValid = await ipcRenderer.invoke('verify-admin-pass', pass);
            if (isValid) {
                maintenanceBypassed = true;
                maintenanceView.classList.add('hidden');
            } else {
                alert(t('admin.wrongPassword'));
                maintenancePassInput.value = '';
                maintenancePassInput.focus();
            }
        } catch (e) {
            alert(t('common.errorPrefix', { message: e.message }));
        }
        btnMaintenanceBypass.disabled = false;
    });
}

// Manual Save Upload
const btnUploadCustomSave = document.getElementById('btn-upload-custom-save');
const mpSaveUpload = document.getElementById('mp-save-upload');

btnUploadCustomSave.addEventListener('click', async () => {
    if (!hasAvailableModpack) return alert(t('modpack.noneCreated'));
    const files = mpSaveUpload.files;
    if (files.length === 0) return alert(t('admin.savesSelectFolder'));
    
    // For webkitdirectory, getFilePath(files[0]) gives the full path to a file inside (Electron 32+ webUtils compatible).
    const absolute = getFilePath(files[0]); // "C:\Path\Folder\Sub\File.txt"
    const sourcePath = _koreBridge.dirname(absolute); 
    
    if (!confirm(t('admin.savesUploadConfirm', { path: sourcePath }))) return;

    btnUploadCustomSave.disabled = true;
    btnUploadCustomSave.innerHTML = t('common.sending');
    try {
        await ipcRenderer.invoke('upload-custom-save', sourcePath);
        alert(t('admin.savesUploadSuccess'));
        loadSavesList();
        loadAdminDiskSpace().catch(() => {});
    } catch(e) { alert(t('common.errorPrefix', { message: e.message })); }
    btnUploadCustomSave.disabled = false;
    btnUploadCustomSave.innerHTML = t('common.send');
});

// Update Modpack Versions
btnUpdateVersions.addEventListener('click', async () => {
    if (!hasAvailableModpack) return alert(t('modpack.noneCreated'));
    const mc = mpMcVer.value.trim();
    const forge = mpForgeVer.value.trim();
    const modpack = mpModpackVer.value.trim(); // ADDED
    const loader = mpLoaderSelect ? mpLoaderSelect.value : null;
    
    if (!mc || !forge || !modpack) return alert(t('admin.modpackFillAllVersions'));
    
    btnUpdateVersions.disabled = true;
    try {
        await ipcRenderer.invoke('update-modpack-info', { mc, forge, modpack, loader });
        alert(t('admin.modpackVersionsSaved'));
    } catch(e) { alert(t('common.errorPrefix', { message: e.message })); }
    btnUpdateVersions.disabled = false;
});

// MODS MANAGER (Client & Serveur)
const btnRefreshMods = document.getElementById('btn-refresh-mods');
const modsList = document.getElementById('mp-mods-list');
const tabModsClient = document.getElementById('tab-mods-client');
const tabModsServer = document.getElementById('tab-mods-server');
const mpModsContext = document.getElementById('mp-mods-context');

let activeModsTarget = 'client'; // 'client' | 'server'

function updateModsTargetUI() {
    if (tabModsClient && tabModsServer) {
        if (activeModsTarget === 'client') {
            tabModsClient.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
            tabModsServer.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
        } else {
            tabModsServer.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
            tabModsClient.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
        }
    }
    if (btnUploadMods && !btnUploadMods.disabled) {
        btnUploadMods.textContent = activeModsTarget === 'server' ? t('admin.modsUploadServer') : t('admin.modsUploadClient');
    }
}

if (tabModsClient) {
    tabModsClient.addEventListener('click', () => {
        if (activeModsTarget === 'client') return;
        activeModsTarget = 'client';
        updateModsTargetUI();
        loadModsList();
    });
}

if (tabModsServer) {
    tabModsServer.addEventListener('click', () => {
        if (activeModsTarget === 'server') return;
        activeModsTarget = 'server';
        updateModsTargetUI();
        loadModsList();
    });
}

async function loadModsList() {
    if (!hasAvailableModpack) {
        if (mpModsContext) mpModsContext.textContent = '';
        if (modsList) modsList.innerHTML = `<p class="text-center text-slate-400 text-xs pt-4">${t('admin.modsEmptyNoPack')}</p>`;
        return;
    }
    modsList.innerHTML = `<p class="text-center text-white/30 text-xs italic pt-4">${t('common.loadingDots')}</p>`;
    try {
        let list = [];
        if (activeModsTarget === 'server') {
            const res = await ipcRenderer.invoke('list-remote-server-mods');
            list = (res && Array.isArray(res.mods)) ? res.mods : [];
            if (mpModsContext) {
                mpModsContext.textContent = res && res.saveVersion > 0
                    ? `sauvegarde${res.saveVersion} (${list.length})`
                    : 'Aucune sauvegarde';
            }
            if (!res || res.saveVersion <= 0) {
                modsList.innerHTML = `<p class="text-center text-amber-300/80 text-xs pt-4">${t('admin.modsEmptyNoSave')}</p>`;
                return;
            }
        } else {
            list = await ipcRenderer.invoke('list-remote-mods');
            if (mpModsContext) mpModsContext.textContent = `(${list.length})`;
        }

        modsList.innerHTML = '';
        if (list.length === 0) {
            const emptyMsg = activeModsTarget === 'server' ? t('admin.modsNoneServer') : t('admin.modsNoneClient');
            const p = document.createElement('p');
            p.className = 'text-center text-white/30 text-xs pt-4';
            p.textContent = emptyMsg;
            modsList.appendChild(p);
            return;
        }

        const targetLabel = activeModsTarget === 'server' ? t('admin.modsTargetServer') : t('admin.modsTargetClient');
        const deleteChannel = activeModsTarget === 'server' ? 'delete-remote-server-mod' : 'delete-remote-mod';

        list.forEach(file => {
            const div = document.createElement('div');
            div.className = 'mod-row-item flex justify-between items-center bg-white/5 px-3 py-2 rounded-lg hover:bg-white/10 transition-colors group';
            div.dataset.modName = String(file).toLowerCase();

            const nameSpan = document.createElement('span');
            nameSpan.className = 'text-xs text-white truncate max-w-[420px]';
            nameSpan.title = file;
            nameSpan.textContent = file;

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'text-red-400 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity';
            delBtn.title = t('admin.modsDeleteTitle', { file });
            delBtn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>';

            delBtn.addEventListener('click', async () => {
                if (!confirm(t('admin.modsDeleteConfirm', { file, target: targetLabel }))) return;
                try {
                    await ipcRenderer.invoke(deleteChannel, file);
                    div.remove();
                } catch (e) {
                    alert(t('common.errorPrefix', { message: e.message }));
                }
            });

            div.appendChild(nameSpan);
            div.appendChild(delBtn);
            modsList.appendChild(div);
        });
        applyModsFilter();
    } catch (e) {
        modsList.innerHTML = '';
        const errP = document.createElement('p');
        errP.className = 'text-red-400 text-xs text-center pt-4';
        errP.textContent = t('common.errorPrefix', { message: e.message });
        modsList.appendChild(errP);
    }
}

function applyModsFilter() {
    if (!modsList) return;
    const query = mpModsSearch ? mpModsSearch.value.trim().toLowerCase() : '';
    const rows = modsList.querySelectorAll('.mod-row-item');
    rows.forEach(row => {
        const name = row.dataset.modName || '';
        row.classList.toggle('hidden', Boolean(query && !name.includes(query)));
    });
}

if (mpModsSearch) {
    mpModsSearch.addEventListener('input', applyModsFilter);
}

// Config serveur switcher (Réglages rapides / Fichier brut)
function setServerPropsTab(mode) {
    if (!tabPropsQuick || !tabPropsRaw || !panelPropsQuick || !panelPropsRaw) return;
    if (mode === 'raw') {
        tabPropsRaw.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
        tabPropsQuick.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
        panelPropsQuick.classList.add('hidden');
        panelPropsRaw.classList.remove('hidden');
    } else {
        tabPropsQuick.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
        tabPropsRaw.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
        panelPropsRaw.classList.add('hidden');
        panelPropsQuick.classList.remove('hidden');
    }
}
if (tabPropsQuick) tabPropsQuick.addEventListener('click', () => setServerPropsTab('quick'));
if (tabPropsRaw) tabPropsRaw.addEventListener('click', () => setServerPropsTab('raw'));

btnRefreshMods.addEventListener('click', loadModsList);

// Auto-load tab content when switching tabs in Admin Panel
adminTabs.forEach(btn => {
    btn.addEventListener('click', () => {
        if (btn.dataset.tab !== 'admin-console') {
            stopAdminConsolePolling();
        }
        loadActiveAdminTabContent(btn.dataset.tab);
    });
});

// --- VERSIONED SAVES MANAGER (Rollback & Purge) ---
const admSavesList = document.getElementById('adm-saves-list');
const admSavesBadge = document.getElementById('adm-saves-badge');
const btnRefreshSaves = document.getElementById('btn-refresh-saves');

async function loadSavesList() {
    if (!admSavesList) return;
    if (!hasAvailableModpack) {
        if (admSavesBadge) admSavesBadge.classList.add('hidden');
        admSavesList.innerHTML = `<p class="text-center text-slate-400 text-xs pt-4">${t('admin.savesNoPack')}</p>`;
        return;
    }
    admSavesList.innerHTML = `<p class="text-center text-white/30 text-xs italic pt-4">${t('common.loadingDots')}</p>`;
    try {
        const res = await ipcRenderer.invoke('list-remote-saves');
        if (!res || !res.success) {
            throw new Error((res && res.message) || 'Impossible de lister les sauvegardes.');
        }
        const saves = Array.isArray(res.saves) ? res.saves : [];
        if (admSavesBadge) {
            if (res.activeVersion > 0) {
                admSavesBadge.textContent = t('admin.savesActiveBadge', { version: res.activeVersion });
                admSavesBadge.classList.remove('hidden');
            } else {
                admSavesBadge.classList.add('hidden');
            }
        }
        admSavesList.innerHTML = '';
        if (saves.length === 0) {
            const p = document.createElement('p');
            p.className = 'text-center text-slate-400 text-xs pt-4';
            p.textContent = t('admin.savesEmpty');
            admSavesList.appendChild(p);
            return;
        }

        saves.forEach(save => {
            const row = document.createElement('div');
            row.className = 'flex justify-between items-center gap-3 bg-white/5 p-2 rounded-lg hover:bg-white/10 transition-colors';

            const left = document.createElement('div');
            left.className = 'flex items-center gap-2 min-w-0';

            const nameSpan = document.createElement('span');
            nameSpan.className = 'text-xs text-white font-mono font-semibold';
            nameSpan.textContent = save.name;
            left.appendChild(nameSpan);

            if (save.isActive) {
                const activeBadge = document.createElement('span');
                activeBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
                activeBadge.textContent = t('admin.savesActive');
                left.appendChild(activeBadge);
            }

            const metaSpan = document.createElement('span');
            metaSpan.className = 'text-[11px] font-mono text-slate-400 truncate tabular-nums';
            const parts = [];
            if (save.sizeBytes !== null) parts.push(formatFileSizeBytes(save.sizeBytes));
            if (save.fileCount !== null) parts.push(`${save.fileCount} fich.`);
            if (save.modifyTime) {
                parts.push(new Date(save.modifyTime).toLocaleDateString(window.KoreI18n ? window.KoreI18n.getDateLocale() : 'en-US', { day: '2-digit', month: '2-digit', year: '2-digit' }));
            }
            metaSpan.textContent = parts.join(' • ');
            left.appendChild(metaSpan);

            const right = document.createElement('div');
            right.className = 'flex items-center gap-1.5 shrink-0';

            if (!save.isActive) {
                const rollbackBtn = document.createElement('button');
                rollbackBtn.type = 'button';
                rollbackBtn.className = 'px-2.5 py-1 rounded-lg bg-indigo-500/20 hover:bg-indigo-600 text-indigo-200 hover:text-white text-[11px] font-semibold transition-colors';
                rollbackBtn.textContent = t('admin.savesActivate');
                rollbackBtn.title = t('admin.savesRollbackTitle', { name: save.name });
                rollbackBtn.addEventListener('click', async () => {
                    if (!confirm(t('admin.savesRollbackConfirm', { name: save.name }))) return;
                    rollbackBtn.disabled = true;
                    try {
                        const r = await ipcRenderer.invoke('rollback-remote-save', save.id);
                        if (!r || !r.success) {
                            alert(t('common.errorPrefix', { message: (r && r.message) || t('admin.savesRollbackFailed') }));
                            rollbackBtn.disabled = false;
                            return;
                        }
                        alert(t('admin.savesRollbackDone', { name: save.name }));
                        await loadSavesList();
                    } catch (e) {
                        alert(t('common.errorPrefix', { message: e.message }));
                        rollbackBtn.disabled = false;
                    }
                });
                right.appendChild(rollbackBtn);

                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'p-1 rounded-lg text-red-400 hover:text-white hover:bg-red-500/30 transition-colors';
                delBtn.title = t('admin.modsDeleteTitle', { file: save.name });
                delBtn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>';
                delBtn.addEventListener('click', async () => {
                    if (!confirm(t('admin.savesDeleteConfirm', { name: save.name }))) return;
                    delBtn.disabled = true;
                    try {
                        const r = await ipcRenderer.invoke('delete-remote-save', save.id);
                        if (!r || !r.success) {
                            alert(t('common.errorPrefix', { message: (r && r.message) || t('admin.savesDeleteFailed') }));
                            delBtn.disabled = false;
                            return;
                        }
                        await loadSavesList();
                        loadAdminDiskSpace().catch(() => {});
                    } catch (e) {
                        alert(t('common.errorPrefix', { message: e.message }));
                        delBtn.disabled = false;
                    }
                });
                right.appendChild(delBtn);
            }

            row.appendChild(left);
            row.appendChild(right);
            admSavesList.appendChild(row);
        });
    } catch (e) {
        admSavesList.innerHTML = '';
        const errP = document.createElement('p');
        errP.className = 'text-red-400 text-xs text-center pt-4';
        errP.textContent = t('common.errorPrefix', { message: e.message });
        admSavesList.appendChild(errP);
    }
}

if (btnRefreshSaves) {
    btnRefreshSaves.addEventListener('click', loadSavesList);
}

// --- SERVER.PROPERTIES EDITOR (Synced quick controls + raw editor) ---
const srvPropsContext = document.getElementById('srv-props-context');
const srvPropsEditor = document.getElementById('srv-props-editor');
const btnRefreshServerProps = document.getElementById('btn-refresh-server-props');
const btnSaveServerProps = document.getElementById('btn-save-server-props');
const spDifficulty = document.getElementById('sp-difficulty');
const spGamemode = document.getElementById('sp-gamemode');
const spMaxPlayers = document.getElementById('sp-max-players');
const spViewDistance = document.getElementById('sp-view-distance');
const spPvp = document.getElementById('sp-pvp');
const spAllowFlight = document.getElementById('sp-allow-flight');
const spOnlineMode = document.getElementById('sp-online-mode');
const spMotd = document.getElementById('sp-motd');

let isSyncingProps = false;
let currentPropsAvailable = false;

function parsePropsMap(text) {
    const map = {};
    String(text || '').split(/\r?\n/).forEach(line => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) return;
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        map[key] = val;
    });
    return map;
}

function setPropValueInText(text, key, value) {
    const lines = String(text || '').split(/\r?\n/);
    const regex = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`);
    let found = false;
    const updated = lines.map(line => {
        if (regex.test(line)) {
            found = true;
            return `${key}=${value}`;
        }
        return line;
    });
    if (!found) {
        if (updated.length > 0 && updated[updated.length - 1] !== '') updated.push(`${key}=${value}`);
        else updated[Math.max(0, updated.length - 1)] = `${key}=${value}`;
    }
    return updated.join('\n');
}

function syncQuickControlsFromEditor() {
    if (!srvPropsEditor || isSyncingProps) return;
    isSyncingProps = true;
    try {
        const map = parsePropsMap(srvPropsEditor.value);
        if (spDifficulty && map['difficulty']) spDifficulty.value = map['difficulty'];
        if (spGamemode && map['gamemode']) spGamemode.value = map['gamemode'];
        if (spMaxPlayers) spMaxPlayers.value = map['max-players'] || '';
        if (spViewDistance) spViewDistance.value = map['view-distance'] || '';
        if (spPvp) spPvp.checked = map['pvp'] !== 'false';
        if (spAllowFlight) spAllowFlight.checked = map['allow-flight'] === 'true';
        if (spOnlineMode) spOnlineMode.checked = map['online-mode'] !== 'false';
        if (spMotd) spMotd.value = map['motd'] || '';
    } finally {
        isSyncingProps = false;
    }
}

function bindQuickProp(el, key, reader) {
    if (!el) return;
    const evt = (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'number')) ? 'input' : 'change';
    el.addEventListener(evt, () => {
        if (!srvPropsEditor || isSyncingProps) return;
        isSyncingProps = true;
        try {
            srvPropsEditor.value = setPropValueInText(srvPropsEditor.value, key, reader(el));
        } finally {
            isSyncingProps = false;
        }
    });
}

bindQuickProp(spDifficulty, 'difficulty', (el) => el.value);
bindQuickProp(spGamemode, 'gamemode', (el) => el.value);
bindQuickProp(spMaxPlayers, 'max-players', (el) => el.value.trim());
bindQuickProp(spViewDistance, 'view-distance', (el) => el.value.trim());
bindQuickProp(spPvp, 'pvp', (el) => (el.checked ? 'true' : 'false'));
bindQuickProp(spAllowFlight, 'allow-flight', (el) => (el.checked ? 'true' : 'false'));
bindQuickProp(spOnlineMode, 'online-mode', (el) => (el.checked ? 'true' : 'false'));
bindQuickProp(spMotd, 'motd', (el) => el.value);

if (srvPropsEditor) {
    srvPropsEditor.addEventListener('input', syncQuickControlsFromEditor);
}

function setServerPropsEnabled(enabled) {
    currentPropsAvailable = Boolean(enabled);
    [spDifficulty, spGamemode, spMaxPlayers, spViewDistance, spPvp, spAllowFlight, spOnlineMode, spMotd, srvPropsEditor, btnSaveServerProps].forEach(el => {
        if (el) el.disabled = !enabled;
    });
}

async function loadServerProperties() {
    if (!srvPropsEditor) return;
    if (!hasAvailableModpack) {
        if (srvPropsContext) srvPropsContext.textContent = t('modpack.noneShort');
        srvPropsEditor.value = '';
        setServerPropsEnabled(false);
        return;
    }
    if (srvPropsContext) srvPropsContext.textContent = t('common.loading');
    setServerPropsEnabled(false);
    try {
        const res = await ipcRenderer.invoke('read-server-properties');
        if (!res || !res.success) {
            throw new Error((res && res.message) || 'Impossible de lire server.properties.');
        }
        if (res.saveVersion <= 0) {
            if (srvPropsContext) srvPropsContext.textContent = t('admin.propsNoSave');
            srvPropsEditor.value = '';
            setServerPropsEnabled(false);
            return;
        }
        if (srvPropsContext) {
            srvPropsContext.textContent = `${getCurrentModpackName() || ''} • sauvegarde${res.saveVersion}${res.exists ? '' : t('common.newTag')}`;
        }
        srvPropsEditor.value = res.content || '';
        syncQuickControlsFromEditor();
        setServerPropsEnabled(true);
    } catch (e) {
        if (srvPropsContext) srvPropsContext.textContent = t('common.error');
        alert(t('admin.propsReadError', { message: e.message }));
    }
}

if (btnRefreshServerProps) {
    btnRefreshServerProps.addEventListener('click', loadServerProperties);
}

if (btnSaveServerProps) {
    btnSaveServerProps.addEventListener('click', async () => {
        if (!currentPropsAvailable || !srvPropsEditor) return;
        const originalText = btnSaveServerProps.textContent;
        btnSaveServerProps.disabled = true;
        btnSaveServerProps.textContent = t('common.saving');
        try {
            const res = await ipcRenderer.invoke('save-server-properties', srvPropsEditor.value);
            if (!res || !res.success) {
                alert(t('common.errorPrefix', { message: (res && res.message) || t('admin.propsSaveFailed') }));
                return;
            }
            alert(t('admin.propsSaveDone', { version: res.saveVersion }));
        } catch (e) {
            alert(t('common.errorPrefix', { message: e.message }));
        } finally {
            btnSaveServerProps.textContent = originalText;
            btnSaveServerProps.disabled = !currentPropsAvailable;
        }
    });
}

// --- LAUNCHER UPDATES MANAGER (launcher_update/) ---
const luFilesList = document.getElementById('lu-files-list');
const luLatestBadge = document.getElementById('lu-latest-badge');
const btnRefreshUpdates = document.getElementById('btn-refresh-updates');
const luFileUpload = document.getElementById('lu-file-upload');
const btnUploadLauncherUpdate = document.getElementById('btn-upload-launcher-update');
const luUploadProgress = document.getElementById('lu-upload-progress');
const luUploadLabel = document.getElementById('lu-upload-label');
const luUploadStats = document.getElementById('lu-upload-stats');
const luUploadPercent = document.getElementById('lu-upload-percent');
const luUploadBar = document.getElementById('lu-upload-bar');

function formatFileSizeBytes(bytes) {
    const val = Number(bytes) || 0;
    if (val >= 1024 * 1024 * 1024 * 1024) return `${(val / (1024 * 1024 * 1024 * 1024)).toFixed(2)} ${t('units.tb')}`;
    if (val >= 1024 * 1024 * 1024) return `${(val / (1024 * 1024 * 1024)).toFixed(1)} ${t('units.gb')}`;
    if (val >= 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(1)} ${t('units.mb')}`;
    if (val >= 1024) return `${Math.round(val / 1024)} ${t('units.kb')}`;
    return `${val} ${t('units.b')}`;
}

async function loadLauncherUpdatesList() {
    if (!luFilesList) return;
    luFilesList.innerHTML = `<p class="text-center text-white/30 text-xs italic pt-4">${t('common.loadingDots')}</p>`;
    try {
        const res = await ipcRenderer.invoke('list-launcher-updates');
        if (!res || !res.success) {
            throw new Error((res && res.message) || 'Impossible de lire launcher_update/.');
        }

        const files = Array.isArray(res.files) ? res.files : [];
        if (luLatestBadge) {
            if (res.latestVersion) {
                luLatestBadge.textContent = t('admin.updLatestBadge', { version: res.latestVersion });
                luLatestBadge.classList.remove('hidden');
            } else {
                luLatestBadge.classList.add('hidden');
            }
        }

        luFilesList.innerHTML = '';
        if (files.length === 0) {
            const p = document.createElement('p');
            p.className = 'text-center text-slate-400 text-xs pt-4';
            p.textContent = t('admin.updEmpty');
            luFilesList.appendChild(p);
            return;
        }

        files.forEach(file => {
            const row = document.createElement('div');
            row.className = 'flex justify-between items-center gap-3 bg-white/5 p-2 rounded-lg hover:bg-white/10 transition-colors group';

            const left = document.createElement('div');
            left.className = 'flex items-center gap-2 min-w-0';

            const nameSpan = document.createElement('span');
            nameSpan.className = 'text-xs text-white font-mono truncate max-w-[230px]';
            nameSpan.title = file.name;
            nameSpan.textContent = file.name;
            left.appendChild(nameSpan);

            const badge = document.createElement('span');
            if (file.name === res.latestFilename && file.version) {
                badge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
                badge.textContent = t('admin.updActiveBadge', { version: file.version });
            } else if (file.isValidFormat && file.version) {
                badge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300';
                badge.textContent = `v${file.version}`;
            } else {
                badge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300';
                badge.textContent = t('admin.updUnrecognized');
            }
            left.appendChild(badge);

            const right = document.createElement('div');
            right.className = 'flex items-center gap-2.5 shrink-0';

            const sizeSpan = document.createElement('span');
            sizeSpan.className = 'text-[11px] font-mono text-slate-400 tabular-nums';
            sizeSpan.textContent = formatFileSizeBytes(file.size);
            right.appendChild(sizeSpan);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'text-red-400 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity';
            delBtn.title = t('admin.modsDeleteTitle', { file: file.name });
            delBtn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>';

            delBtn.addEventListener('click', async () => {
                if (!confirm(t('admin.updDeleteConfirm', { name: file.name }))) return;
                delBtn.disabled = true;
                try {
                    const delRes = await ipcRenderer.invoke('delete-launcher-update', file.name);
                    if (!delRes || !delRes.success) {
                        alert(t('common.errorPrefix', { message: (delRes && delRes.message) || t('admin.savesDeleteFailed') }));
                        delBtn.disabled = false;
                        return;
                    }
                    await loadLauncherUpdatesList();
                    loadAdminDiskSpace().catch(() => {});
                } catch (e) {
                    alert(t('common.errorPrefix', { message: e.message }));
                    delBtn.disabled = false;
                }
            });

            right.appendChild(delBtn);
            row.appendChild(left);
            row.appendChild(right);
            luFilesList.appendChild(row);
        });
    } catch (e) {
        luFilesList.innerHTML = '';
        const errP = document.createElement('p');
        errP.className = 'text-red-400 text-xs text-center pt-4';
        errP.textContent = t('common.errorPrefix', { message: e.message });
        luFilesList.appendChild(errP);
    }
}

if (btnRefreshUpdates) {
    btnRefreshUpdates.addEventListener('click', loadLauncherUpdatesList);
}

ipcRenderer.on('launcher-update-upload-progress', (e, data) => {
    if (!luUploadProgress || !data) return;
    luUploadProgress.classList.remove('hidden');
    const percent = Math.max(0, Math.min(100, Number(data.percent) || 0));
    if (luUploadLabel) luUploadLabel.textContent = t('admin.updUploadLabel', { filename: data.filename || t('admin.updExecutableFallback') });
    if (luUploadPercent) luUploadPercent.textContent = `${percent}%`;
    if (luUploadBar) luUploadBar.style.width = `${percent}%`;
    if (luUploadStats) {
        const speedMb = ((Number(data.speedBytesPerSec) || 0) / (1024 * 1024)).toFixed(1);
        luUploadStats.textContent = `${formatFileSizeBytes(data.transferred)} / ${formatFileSizeBytes(data.total)} • ${speedMb} ${t('units.mbPerSec')}`;
    }
});

if (btnUploadLauncherUpdate) {
    btnUploadLauncherUpdate.addEventListener('click', async () => {
        const file = luFileUpload && luFileUpload.files && luFileUpload.files[0];
        if (!file) return alert(t('admin.updSelectExe'));

        const filePath = getFilePath(file);
        if (!filePath) return alert(t('admin.updPathError'));

        const filename = file.name || filePath.split(/[\\/]/).pop();
        if (!filename.toLowerCase().endsWith('.exe')) {
            return alert(t('admin.updExeOnly'));
        }

        if (!/^KORE-Setup-([\d\.]+)\.exe$/.test(filename)) {
            const proceed = confirm(
                `Le nom "${filename}" ne respecte pas le format attendu "KORE-Setup-X.Y.Z.exe".\n` +
                t('admin.updNameWarning')
            );
            if (!proceed) return;
        }

        const originalText = btnUploadLauncherUpdate.textContent;
        btnUploadLauncherUpdate.disabled = true;
        if (luFileUpload) luFileUpload.disabled = true;
        btnUploadLauncherUpdate.textContent = t('common.sending');
        if (luUploadProgress) luUploadProgress.classList.remove('hidden');
        if (luUploadPercent) luUploadPercent.textContent = '0%';
        if (luUploadBar) luUploadBar.style.width = '0%';
        if (luUploadLabel) luUploadLabel.textContent = t('admin.updPreparing', { filename });
        if (luUploadStats) luUploadStats.textContent = '';

        try {
            const res = await ipcRenderer.invoke('upload-launcher-update', filePath);
            if (!res || !res.success) {
                alert(t('admin.modsUploadError', { message: (res && res.message) || t('admin.updUploadFailed') }));
            } else {
                alert(t('admin.updUploadDone', { filename: res.filename }));
                if (luFileUpload) luFileUpload.value = '';
                await loadLauncherUpdatesList();
                loadAdminDiskSpace().catch(() => {});
            }
        } catch (e) {
            alert(t('admin.modsUploadError', { message: e.message }));
        } finally {
            btnUploadLauncherUpdate.disabled = false;
            if (luFileUpload) luFileUpload.disabled = false;
            btnUploadLauncherUpdate.textContent = originalText;
            setTimeout(() => {
                if (luUploadProgress && !btnUploadLauncherUpdate.disabled) {
                    luUploadProgress.classList.add('hidden');
                }
            }, 2000);
        }
    });
}

async function handleModsUpload(mode) {
    if (!hasAvailableModpack) return alert(t('modpack.noneCreated'));
    const files = mpModsUpload.files;
    if (files.length === 0) return alert(t('admin.modsNoFiles'));

    const filePaths = Array.from(files).map(f => getFilePath(f)).filter(Boolean);
    if (filePaths.length === 0) return alert(t('admin.modsPathError'));

    btnUploadMods.disabled = true;
    btnUploadMods.textContent = t('common.sending');

    try {
        if (mode === 'server') {
            await ipcRenderer.invoke('upload-server-mods', filePaths);
            alert(t('admin.modsUploadServerSuccess'));
        } else {
            await ipcRenderer.invoke('upload-mods', filePaths);
            alert(t('admin.modsUploadClientSuccess'));
        }
        mpModsUpload.value = '';
        loadModsList();
    } catch (e) {
        alert(t('admin.modsUploadError', { message: e.message }));
    }

    btnUploadMods.disabled = false;
    updateModsTargetUI();
}

// Upload Mods (Client ou Serveur selon l'onglet actif)
btnUploadMods.addEventListener('click', () => handleModsUpload(activeModsTarget));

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
    if (!adminConsoleOutput || chunk === undefined || chunk === null) return;
    const isNearBottom = (adminConsoleOutput.scrollHeight - adminConsoleOutput.scrollTop - adminConsoleOutput.clientHeight) < 40;
    const placeholder = adminConsoleOutput.querySelector('[data-console-placeholder="1"]');
    if (placeholder) placeholder.remove();
    const lines = String(chunk).split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
        adminConsoleOutput.appendChild(createAdminConsoleLineEl(line));
    }
    while (adminConsoleOutput.childElementCount > 300) {
        adminConsoleOutput.firstElementChild.remove();
    }
    if (isNearBottom) {
        adminConsoleOutput.scrollTop = adminConsoleOutput.scrollHeight;
    }
}

function renderAdminConsolePlaceholder(message) {
    if (!adminConsoleOutput) return;
    adminConsoleOutput.innerHTML = '';
    const p = document.createElement('p');
    p.dataset.consolePlaceholder = '1';
    p.className = 'text-slate-500 italic';
    p.textContent = message;
    adminConsoleOutput.appendChild(p);
}

function renderAdminConsoleLines(content, fallbackMsg) {
    if (!adminConsoleOutput) return;
    const lines = String(content || '').split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) {
        renderAdminConsolePlaceholder(fallbackMsg || t('admin.consoleWaiting'));
        return;
    }
    const isNearBottom = (adminConsoleOutput.scrollHeight - adminConsoleOutput.scrollTop - adminConsoleOutput.clientHeight) < 40;
    adminConsoleOutput.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const line of lines) {
        frag.appendChild(createAdminConsoleLineEl(line));
    }
    adminConsoleOutput.appendChild(frag);
    if (isNearBottom || adminConsoleLastContent === null) {
        adminConsoleOutput.scrollTop = adminConsoleOutput.scrollHeight;
    }
}

function updateAdminConsoleStatus(status, modpackName) {
    adminConsoleMode = status || 'offline';
    if (adminConsoleModpack) {
        adminConsoleModpack.textContent = modpackName ? `(${modpackName})` : '';
    }
    if (!adminConsoleStatusBadge) return;
    if (status === 'local-host') {
        adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
        adminConsoleStatusBadge.textContent = t('admin.consoleLocalHost');
    } else if (status === 'remote-host') {
        adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300';
        adminConsoleStatusBadge.textContent = t('admin.consoleRemoteHost');
    } else if (status === 'remote-no-logs') {
        adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300';
        adminConsoleStatusBadge.textContent = t('admin.consoleLogsUnavailable');
    } else if (status === 'no-modpack') {
        adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white/10 text-slate-300';
        adminConsoleStatusBadge.textContent = t('modpack.noneShort');
    } else {
        adminConsoleStatusBadge.className = 'shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white/10 text-slate-300';
        adminConsoleStatusBadge.textContent = t('admin.consoleOffline');
    }
}

async function refreshAdminConsoleLogs() {
    if (!adminConsoleOutput) return;
    try {
        const res = await ipcRenderer.invoke('get-remote-console-logs');
        if (!res || !res.success) {
            updateAdminConsoleStatus('offline', getCurrentModpackName());
            renderAdminConsolePlaceholder(t('admin.consoleReadError', { message: (res && res.message) || t('common.unknown') }));
            return;
        }
        updateAdminConsoleStatus(res.status, res.modpack);
        if (res.status === 'no-modpack') {
            renderAdminConsolePlaceholder(t('modpack.noneSelected'));
            adminConsoleLastContent = '';
            return;
        }
        if (res.status === 'offline') {
            renderAdminConsolePlaceholder(t('admin.consoleNotHosted'));
            adminConsoleLastContent = '';
            return;
        }
        if (res.status === 'remote-no-logs') {
            renderAdminConsolePlaceholder(t('admin.consoleNoLogsYet'));
            adminConsoleLastContent = '';
            return;
        }
        if (res.content !== adminConsoleLastContent) {
            renderAdminConsoleLines(res.content, 'En attente de logs serveur...');
            adminConsoleLastContent = res.content;
        }
    } catch (e) {
        updateAdminConsoleStatus('offline', getCurrentModpackName());
        renderAdminConsolePlaceholder(t('common.errorPrefix', { message: e.message }));
    }
}

function stopAdminConsolePolling() {
    if (adminConsolePollTimer) {
        clearInterval(adminConsolePollTimer);
        adminConsolePollTimer = null;
    }
}

function startAdminConsolePolling() {
    stopAdminConsolePolling();
    adminConsoleLastContent = null;
    refreshAdminConsoleLogs();
    adminConsolePollTimer = setInterval(() => {
        const consoleEl = document.getElementById('admin-console');
        if (!adminView || adminView.classList.contains('hidden') || !consoleEl || consoleEl.classList.contains('hidden')) {
            stopAdminConsolePolling();
            return;
        }
        refreshAdminConsoleLogs();
    }, 2500);
}

if (btnRefreshAdminConsole) {
    btnRefreshAdminConsole.addEventListener('click', () => {
        adminConsoleLastContent = null;
        refreshAdminConsoleLogs();
    });
}
if (btnClearAdminConsole) {
    btnClearAdminConsole.addEventListener('click', () => {
        renderAdminConsolePlaceholder(t('admin.consoleCleared'));
        adminConsoleLastContent = '';
    });
}

formRemoteConsole.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!hasAvailableModpack) return alert(t('modpack.noneCreated'));
    const cmd = inputRemoteCmd.value.trim();
    if (!cmd) return;
    
    // Disable input while sending
    inputRemoteCmd.disabled = true;
    try {
        const res = await ipcRenderer.invoke('send-remote-command', cmd);
        if (!res || res.mode !== 'local') {
            appendAdminConsoleChunk(t('admin.consoleSentRemote', { cmd }));
        }
        inputRemoteCmd.value = '';
        setTimeout(() => {
            if (adminConsolePollTimer) refreshAdminConsoleLogs();
        }, 600);
    } catch(err) {
        appendAdminConsoleChunk(t('admin.consoleSendError', { message: err.message }));
    }
    inputRemoteCmd.disabled = false;
    inputRemoteCmd.focus();
});

// --- P2P Network Logic Listeners ---
let p2pStatusInterval = null;

function getCurrentModpackName() {
    return mainModpackSelect ? mainModpackSelect.value : null;
}

async function checkP2PStatus() {
    const activeModpackName = getCurrentModpackName();
    if (!activeModpackName) {
        if (btnP2pJoin) btnP2pJoin.disabled = true;
        const btnText = document.getElementById('p2p-join-btn-text');
        if (btnText) btnText.textContent = t('modpack.noneAvailable');
        return;
    }

    try {
        const topicCode = await ipcRenderer.invoke('check-p2p-status', activeModpackName);
        const btnText = document.getElementById('p2p-join-btn-text');
        if (topicCode) {
            btnP2pJoin.disabled = false;
            if (btnText) {
                if (topicCode === "localhost-bypass") {
                    btnText.textContent = t('p2p.joinOwn');
                } else {
                    btnText.textContent = t('p2p.joinSession');
                }
            }
        } else {
            btnP2pJoin.disabled = true;
            if (btnText) btnText.textContent = t('p2p.noSession');
        }
    } catch(e) {
        console.error("Erreur check p2p:", e);
    }
}

// Start polling P2P status when dashboard is active
function startP2PPolling() {
    if (p2pStatusInterval) clearInterval(p2pStatusInterval);
    checkP2PStatus();
    p2pStatusInterval = setInterval(checkP2PStatus, 5000);
}

if (btnP2pJoin) {
    btnP2pJoin.addEventListener('click', async () => {
        const activeModpackName = getCurrentModpackName();
        if (!activeModpackName) return;

        p2pJoinStatus.classList.remove('hidden');
        if (p2pSuccessMsg) p2pSuccessMsg.classList.add('hidden');
        p2pJoinMsg.textContent = t('p2p.checkingSsh');
        p2pJoinMsg.className = "text-indigo-300 text-sm font-semibold animate-pulse";
        btnP2pJoin.disabled = true;

        const sshOk = await ensureSshBeforeAction();
        if (!sshOk) {
            p2pJoinStatus.classList.add('hidden');
            checkP2PStatus();
            return;
        }

        p2pJoinMsg.textContent = t('p2p.connectingHost');

        try {
            const res = await ipcRenderer.invoke('start-p2p-join', activeModpackName);
            p2pJoinMsg.className = "text-green-400 text-sm font-semibold text-center";

            if (res.method === 'Localhost') {
                p2pJoinMsg.textContent = t('p2p.connectedLocalhost');
            } else if (res.method === 'P2P') {
                p2pJoinMsg.textContent = t('p2p.connectedDirect');
            } else {
                p2pJoinMsg.textContent = res.forced
                    ? t('p2p.connectedRelayForced')
                    : t('p2p.connectedRelayFallback');
            }

            if (p2pSuccessMsg) {
                p2pSuccessMsg.classList.remove('hidden');
                setTimeout(() => p2pSuccessMsg.classList.add('hidden'), 10000);
            }

            // Log de l'adresse dans la console de debug globale
            const fullAddress = res.port ? `${res.host}:${res.port}` : res.host;
            appendGlobalLog(t('p2p.logConnected', { address: fullAddress }));

        } catch (error) {
            p2pJoinMsg.className = "text-red-400 text-sm font-semibold text-center";
            p2pJoinMsg.textContent = t('p2p.failedPrefix', { message: error.message });
        } finally {
            checkP2PStatus(); // Re-enable if still valid
        }
    });
}

// --- BOOTSTRAP AU DÉMARRAGE (Accueil direct après le splash + contrôle SSH) ---
function updateLanguageToggleUI() {
    const lang = window.KoreI18n ? window.KoreI18n.getLang() : 'en';
    const btnFr = document.getElementById('btn-lang-fr');
    const btnEn = document.getElementById('btn-lang-en');
    const btnSshLang = document.getElementById('btn-ssh-lang-toggle');
    const activeCls = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 text-white transition-colors';
    const idleCls = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition-colors';
    if (btnFr) btnFr.className = lang === 'fr' ? activeCls : idleCls;
    if (btnEn) btnEn.className = lang === 'en' ? activeCls : idleCls;
    if (btnSshLang) btnSshLang.textContent = lang === 'fr' ? 'EN' : 'FR';
}

async function switchLanguage(lang) {
    const target = lang === 'fr' ? 'fr' : 'en';
    try {
        await ipcRenderer.invoke('set-language', target);
    } catch (_) {}
    if (window.KoreI18n) {
        window.KoreI18n.setLang(target);
    }
    updateLanguageToggleUI();
    // Refresh dynamic UI text in-place
    updateAuthUI(currentProfile);
    updatePlayButtonState();
    updateStartServerButtonState();
    refreshSshSecurityBadges();
    updateModsTargetUI();
    updateUninstallState();
    checkP2PStatus();
    if (mpLoaderSelect) applyLoaderLabel(mpLoaderSelect.value);
    const sshOverlay = document.getElementById('ssh-required-view');
    if (sshOverlay && !sshOverlay.classList.contains('hidden')) {
        checkAndApplySshGate();
    }
    if (adminView && !adminView.classList.contains('hidden')) {
        refreshMaintenanceButton();
        refreshForceSshButton();
        loadAdminDiskSpace();
        loadActiveAdminTabContent(getActiveAdminTabId());
    }
}

const btnLangFr = document.getElementById('btn-lang-fr');
const btnLangEn = document.getElementById('btn-lang-en');
const btnSshLangToggle = document.getElementById('btn-ssh-lang-toggle');
if (btnLangFr) btnLangFr.addEventListener('click', () => switchLanguage('fr'));
if (btnLangEn) btnLangEn.addEventListener('click', () => switchLanguage('en'));
if (btnSshLangToggle) btnSshLangToggle.addEventListener('click', () => {
    const next = (window.KoreI18n && window.KoreI18n.getLang() === 'fr') ? 'en' : 'fr';
    switchLanguage(next);
});

async function bootstrapLauncher() {
    try {
        const bundle = await ipcRenderer.invoke('get-i18n');
        if (window.KoreI18n) {
            window.KoreI18n.init(bundle);
            window.KoreI18n.applyToDom(document);
        }
    } catch (_) {}
    updateLanguageToggleUI();
    updateAuthUI(null);
    loadAppVersion();
    refreshSshSecurityBadges();
    checkAndApplySshGate();
}

bootstrapLauncher();
