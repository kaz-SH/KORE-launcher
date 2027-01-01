# KORE Launcher

**🇫🇷 Français** · [🇬🇧 English](./README.en.md)

[![Licence : AGPL v3](https://img.shields.io/badge/Licence-AGPL%20v3-blue.svg)](./LICENSE) [![CI](https://github.com/kaz-SH/KORE-launcher/actions/workflows/ci.yml/badge.svg)](https://github.com/kaz-SH/KORE-launcher/actions/workflows/ci.yml)

> **ℹ️ Transparence & Contributions** : l'intégralité du code de ce projet a été **générée par IA**. Il est donc tout à fait normal qu'il reste quelques bugs ou imperfections — si vous souhaitez signaler un problème ou **contribuer**, c'est avec grand plaisir !

**KORE Launcher** est un launcher Minecraft moddé pensé pour jouer entre amis **sans payer d'hébergement serveur 24/7** et **sans configuration technique pour les joueurs**.

---

> **📖 Documentation complète** : retrouvez une version plus claire et à jour de la documentation sur **[kaz-sh.github.io/KORE](https://kaz-sh.github.io/KORE/)**.

## Pourquoi choisir KORE Launcher ?

Contrairement aux launchers classiques qui demandent de louer un serveur dédié, de partager manuellement des `.zip` de mods ou d'ouvrir les ports de sa box, **KORE repose sur quatre piliers** :

* **Host Anywhere (0 €/mois)** : n'importe quel joueur du groupe peut héberger le serveur Minecraft sur son propre PC (à tour de rôle). La puissance de calcul vient du PC de l'hôte ; le stockage centralisé tourne sur un petit NAS ou une VM gratuite **Oracle Cloud Always Free** (~10 Mo de RAM).
* **Synchronisation automatique & transferts différentiels** : chaque joueur reçoit automatiquement les mêmes mods, la même version Minecraft et le bon modloader (Forge / NeoForge). Grâce aux **téléchargements et envois différentiels** (cache MD5 local + liens physiques SFTP `hardlink@openssh.com`), seul le tout premier transfert est long — les suivants ne transfèrent que les fichiers modifiés et sont quasi instantanés. Les sauvegardes sont versionnées (`sauvegarde1`, `sauvegarde2`, …) avec verrouillage anti-conflit (`start.txt`).
* **Zéro code, zéro terminal pour les joueurs** : une fois le stockage mis en place par l'administrateur, un joueur installe le launcher, importe un unique fichier `.kore`, se connecte et clique sur **Rejoindre** puis **Lancer**. Le réseau (**P2P Hyperswarm** + **Relais Reverse SSH** de secours) est entièrement automatique.
* **Sécurité par défaut** : authentification SSH par **clé privée Ed25519** distribuée dans un fichier scellé **`.kore`** (AES-256-GCM, code d'activation optionnel), stockage local chiffré par **Windows DPAPI**, moteur SFTP **100 % en mémoire** (sans WinSCP ni secret sur disque) et processus de rendu isolé.

---

## 📚 Documentation

La documentation complète (installation joueur, mise en place administrateur Oracle Cloud + Docker, panel admin, architecture et dépannage) est disponible sur le site officiel :

👉 **[https://kaz-sh.github.io/KORE/](https://kaz-sh.github.io/KORE/)**

---

## Modèle de menace & limites

**KORE Launcher est conçu pour un groupe d'amis de confiance**, pas pour un serveur public ouvert à des inconnus :

* **Clé SSH partagée** : tous les joueurs du même groupe utilisent la clé `kore_sftp` enfermée dans un chroot `internal-sftp` (`ChrootDirectory /srv/kore`, aucun shell interactif). Un membre malveillant disposant du fichier `.kore` conserve néanmoins les droits SFTP associés à ce compte (sauvegardes, `mdp.txt`, `launcher_update/`).
* **Scellement `.kore`** : sans code d'activation ni variable d'environnement `KORE_SEAL_SECRET` personnalisée, la clé de domaine par défaut présente dans le dépôt sert avant tout à éviter les fuites accidentelles (fichiers en clair sur le PC ou dans un salon Discord). Pour un chiffrement fort, définissez un **code d'activation** lors de l'export.
* **Sécurité locale & Electron** : une fois importée, la configuration est stockée localement via **Windows DPAPI** (`safeStorage`) + AES-256-GCM, le moteur SFTP tourne **100 % en mémoire**, le renderer est isolé (`contextIsolation`, `sandbox`, whitelist IPC dans `src/preload/main.js`) et Tailwind CSS est compilé localement (aucun script CDN distant).

---

## 🏗️ Architecture & Tests

* **`src/main/`** : processus principal Electron et handlers IPC par domaine (`src/main/ipc/`).
* **`src/preload/`** : ponts `contextBridge` à whitelist stricte (`main.js`, `prompt.js`).
* **`src/renderer/`** : partials HTML (`index.template.html`, `views/`), styles (**Tailwind CSS v3** compilé localement) et modules ES (`js/`, `js/admin/`) bundlés avec **esbuild** via `npm run build:ui`.
* **`src/sftp/`** : moteur SFTP natif en mémoire, empreintes MD5 avec cache local et synchro différentielle (`hardlink@openssh.com`).
* **`src/security/`** : coffre local DPAPI + AES-256-GCM et scellement `.kore`.
* **`src/network/`** : P2P Hyperswarm Dual-Stack + relais Reverse SSH.
* **Tests unitaires** : `npm test` (`node:test` natif, sans dépendance externe) — crypto/scellement `.kore`, checksums & diff, classification erreurs SSH, keepalive Docker et contrat IPC.
* **Tests end-to-end (E2E)** : `npm run test:e2e` (Playwright + serveur SSH/SFTP Ed25519 local en mémoire) — démarrage Electron réel, isolation preload, connexion, réglages, panel admin et édition `server.properties`.

---

## 📄 Licence

**KORE Launcher** — Copyright © 2026 **kaz-SH**

Ce projet est publié sous licence **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)**.

En utilisant, modifiant, redistribuant ou hébergeant ce projet, vous vous engagez à respecter les conditions de la licence AGPL-3.0 :

* **Mentions de licence et de copyright** : conserver une copie des fichiers [`LICENSE`](./LICENSE) et [`NOTICE`](./NOTICE) ainsi que les en-têtes de copyright.
* **Documentation des modifications** : indiquer clairement les changements effectués (et leur date) dans tout fichier modifié.
* **Divulgation du code source & même licence (Copyleft)** : toute redistribution, œuvre dérivée ou projet plus large intégrant du code de KORE Launcher doit rendre son code source complet disponible sous licence **AGPL-3.0** (ou ultérieure).
* **Utilisation réseau = distribution (Section 13)** : toute personne déployant ou hébergeant une version modifiée accessible via le réseau (y compris le serveur Docker) doit permettre aux utilisateurs qui interagissent avec ce service de récupérer le code source complet modifié.
* **Absence de garantie** : ce logiciel est fourni « tel quel », sans aucune garantie ni responsabilité (voir [`LICENSE`](./LICENSE)).

### Bibliothèques tierces

KORE Launcher n'utilise aucune dépendance npm sous licence AGPL, GPL ou LGPL : toutes les bibliothèques sont sous licences permissives compatibles avec l'AGPL-3.0 (leurs notices sont conservées dans `node_modules/` et `LICENSES.chromium.html`).

* **MIT** : `electron`, `electron-builder`, `hyperswarm`, `hyperdht`, `minecraft-launcher-core`, `msmc`, `prismarine-nbt`, `ssh2`, `tree-kill`, TailwindCSS
* **Apache-2.0** : `ssh2-sftp-client`
* **BSD-2-Clause** : `multiplex`
* **ISC** : `semver`
* **SIL OFL 1.1** : Plus Jakarta Sans
* **Base Docker (`node:22-alpine`)** : Node.js (MIT), OpenSSH (BSD), curl (MIT/curl), outils système Alpine/BusyBox (GPL-2.0-only) — détail complet dans [`NOTICE`](./NOTICE).
