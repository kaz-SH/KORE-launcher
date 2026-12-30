// Copyright (C) 2026 kaz-SH
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const fs = require('fs');
const path = require('path');
const nbt = require('prismarine-nbt');
const shsp = require('../sftp/ShspManager');
const { log } = require('./state');

function updateServersDat(modpackName, address) {
    try {
        const localMinecraftDir = shsp.getLocalMinecraftPath(modpackName);
        if (!fs.existsSync(localMinecraftDir)) {
            fs.mkdirSync(localMinecraftDir, { recursive: true });
        }

        const serversDatPath = path.join(localMinecraftDir, 'servers.dat');

        const data = {
            name: '',
            type: 'compound',
            value: {
                servers: {
                    type: 'list',
                    value: {
                        type: 'compound',
                        value: address ? [
                            {
                                name: { type: 'string', value: 'Serveur KORE' },
                                ip: { type: 'string', value: address }
                            }
                        ] : []
                    }
                }
            }
        };

        const buffer = nbt.writeUncompressed(data);
        fs.writeFileSync(serversDatPath, buffer);
        if (address) {
            log(`[Injection] L'adresse ${address} a été écrite dans servers.dat`);
        } else {
            log('[Injection] servers.dat nettoyé (liste vide)');
        }
    } catch (e) {
        console.error('Erreur écriture servers.dat:', e);
        log(`[Erreur] Impossible d'injecter l'adresse dans servers.dat: ${e.message}`);
    }
}

module.exports = { updateServersDat };
