// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

(function (ui) {
    'use strict';

    const t = ui.t;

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

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const W = overlay.clientWidth || 900;
        const H = overlay.clientHeight || 600;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);

        const engineRect = engine.getBoundingClientRect();
        const overlayRect = overlay.getBoundingClientRect();
        const beamY = engineRect.height > 0
            ? (engineRect.top - overlayRect.top) + (engineRect.height * 0.5)
            : H * 0.44;
        const cx = W * 0.5;

        let phase = 0;
        let collisionTime = 0;
        let collisionTriggered = false;
        const startTime = performance.now();

        const beamParticles = [];
        const spawnBeamParticle = (dir, highEnergy) => {
            const speed = (highEnergy ? 14 : 7) + Math.random() * (highEnergy ? 16 : 8);
            return {
                x: dir > 0 ? -Math.random() * 140 : W + Math.random() * 140,
                dir,
                speed,
                length: (highEnergy ? 48 : 22) + Math.random() * (highEnergy ? 95 : 40),
                amp: 1.5 + Math.random() * (highEnergy ? 6.5 : 4.5),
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

        const collisionTracks = [];
        const calorimeterHits = [];
        const detectorOuterR = 235;

        const triggerCollision = (now) => {
            if (collisionTriggered) return;
            collisionTriggered = true;
            collisionTime = now;
            collisionTracks.length = 0;
            calorimeterHits.length = 0;

            const trackCount = 38;
            for (let i = 0; i < trackCount; i++) {
                const angle = (i / trackCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
                const kindRoll = Math.random();
                let speed, curvature, maxLife, color, width;

                if (kindRoll < 0.22) {
                    speed = 7.5 + Math.random() * 4.5;
                    curvature = (Math.random() > 0.5 ? 1 : -1) * (0.002 + Math.random() * 0.004);
                    maxLife = 68 + Math.random() * 25;
                    color = '#e0f2fe';
                    width = 1.5;
                } else if (kindRoll < 0.72) {
                    speed = 4.2 + Math.random() * 3.8;
                    curvature = (Math.random() > 0.5 ? 1 : -1) * (0.014 + Math.random() * 0.022);
                    maxLife = 58 + Math.random() * 32;
                    color = Math.random() > 0.45 ? '#818cf8' : '#38bdf8';
                    width = 1.15;
                } else {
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

            const ambientAlpha = Math.min(1, elapsed / 0.6);
            const bgGlow = ctx.createRadialGradient(cx, beamY, 10, cx, beamY, 290);
            bgGlow.addColorStop(0, `rgba(99, 102, 241, ${(phase >= 2 ? 0.14 : 0.07) * ambientAlpha})`);
            bgGlow.addColorStop(0.55, `rgba(56, 189, 248, ${0.035 * ambientAlpha})`);
            bgGlow.addColorStop(1, 'rgba(7, 9, 14, 0)');
            ctx.fillStyle = bgGlow;
            ctx.fillRect(0, 0, W, H);

            drawDetectorGrid(ambientAlpha * (phase >= 3 ? 0.65 : 1));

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

            const highEnergy = phase >= 1;
            const speedBoost = phase === 0 ? 0.55 : (phase === 1 ? 1.15 : 1.55);

            for (let i = 0; i < beamParticles.length; i++) {
                const p = beamParticles[i];
                p.x += p.dir * p.speed * speedBoost;

                if ((p.dir > 0 && p.x - p.length > W + 40) || (p.dir < 0 && p.x + p.length < -40)) {
                    beamParticles[i] = spawnBeamParticle(p.dir, highEnergy);
                    continue;
                }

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

                ctx.fillStyle = '#ffffff';
                ctx.globalAlpha = p.alpha * 0.85;
                ctx.beginPath();
                ctx.arc(p.x, yHead, p.width * 0.75, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalAlpha = 1;

            if (collisionTriggered) {
                const dtCollision = (now - collisionTime) / 1000;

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

                    const waveAlpha = Math.max(0, 1 - dtCollision / 0.85);
                    ctx.beginPath();
                    ctx.arc(cx, beamY, 12 + dtCollision * 310, 0, Math.PI * 2);
                    ctx.strokeStyle = `rgba(199, 210, 254, ${0.42 * waveAlpha})`;
                    ctx.lineWidth = 1.5;
                    ctx.stroke();
                }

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

            if (telemetry && phase < 3) {
                const energy = Math.min(13.6, (elapsed / 1.45) * 13.6);
                telemetry.textContent = `LHC • ${energy.toFixed(1)} TeV`;
            }

            if (!isFinished) {
                rafId = requestAnimationFrame(renderFrame);
            }
        };

        rafId = requestAnimationFrame(renderFrame);

        if (status) status.textContent = t('splash.calibrating').toUpperCase();

        schedule(() => {
            phase = 1;
            engine.classList.add('glitching');
            if (status) {
                status.textContent = t('splash.injecting').toUpperCase();
                status.style.color = '#94a3b8';
            }
        }, 520);

        schedule(() => {
            phase = 2;
            triggerCollision(performance.now());
            engine.classList.add('expanded');
            if (status) {
                status.textContent = t('splash.collision').toUpperCase();
                status.style.color = '#38bdf8';
            }
        }, 1150);

        schedule(() => {
            phase = 3;
            engine.classList.remove('glitching');
            if (status) {
                status.textContent = t('splash.ready');
                status.style.color = '#818cf8';
            }
            if (telemetry) telemetry.textContent = t('splash.telemetryStable');
        }, 2000);

        schedule(() => {
            document.removeEventListener('keydown', onEsc);
            finishSplash();
        }, 4200);
    }

    ui.startSplashSequence = startSplashSequence;
    startSplashSequence();
})(window.KoreUI);
