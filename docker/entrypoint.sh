#!/bin/sh
# Copyright (C) 2026 kaz-SH
# SPDX-License-Identifier: AGPL-3.0-or-later
set -eu

SSH_RESTRICTIONS='no-pty,no-agent-forwarding,no-X11-forwarding,permitlisten="127.0.0.1:*",permitopen="127.0.0.1:*"'
AUTH_KEYS_FILE="/home/kore_sftp/.ssh/authorized_keys"
PUBLIC_PORT="${KORE_PUBLIC_PORT:-2222}"
ADMIN_PASS="${KORE_ADMIN_PASSWORD:-admin}"

echo "=== Initialisation du serveur KORE SFTP / Relais SSH ==="

# 1. Clés d'hôte SSH persistantes (évite les alertes de changement d'empreinte au redémarrage)
mkdir -p /etc/ssh/host_keys
if [ ! -f /etc/ssh/host_keys/ssh_host_ed25519_key ]; then
    ssh-keygen -q -t ed25519 -N "" -f /etc/ssh/host_keys/ssh_host_ed25519_key
fi
if [ ! -f /etc/ssh/host_keys/ssh_host_rsa_key ]; then
    ssh-keygen -q -t rsa -b 4096 -N "" -f /etc/ssh/host_keys/ssh_host_rsa_key
fi
chmod 600 /etc/ssh/host_keys/ssh_host_*_key

# 2. Arborescence KORE dans la prison Chroot (/srv/kore -> root:root 755 obligatoire)
chown root:root /srv/kore
chmod 755 /srv/kore

mkdir -p /srv/kore/serveur/modpacks \
         /srv/kore/serveur/launcher_update

if [ ! -f /srv/kore/serveur/mdp.txt ]; then
    printf '%s' "$ADMIN_PASS" > /srv/kore/serveur/mdp.txt
fi

chown -R kore_sftp:kore_sftp /srv/kore/serveur
chmod -R u+rwX,go-rwx /srv/kore/serveur

# 3. Provisionnement de la clé SSH et génération automatique de kore-config.kore au 1er démarrage
mkdir -p /home/kore_sftp/.ssh /keys /output

install_authorized_key() {
    RAW_KEY="$1"
    case "$RAW_KEY" in
        *no-pty*)
            printf '%s\n' "$RAW_KEY" > "$AUTH_KEYS_FILE"
            ;;
        *)
            printf '%s %s\n' "$SSH_RESTRICTIONS" "$RAW_KEY" > "$AUTH_KEYS_FILE"
            ;;
    esac
}

if [ -n "${KORE_SSH_PUBLIC_KEY:-}" ]; then
    echo "[KORE] Installation de la clé publique fournie via KORE_SSH_PUBLIC_KEY."
    install_authorized_key "$KORE_SSH_PUBLIC_KEY"
elif [ -s /keys/authorized_keys ]; then
    echo "[KORE] Utilisation du fichier /keys/authorized_keys monté."
    cp /keys/authorized_keys "$AUTH_KEYS_FILE"
elif [ -s /keys/kore_ed25519.pub ]; then
    echo "[KORE] Réutilisation de la clé publique persistante (/keys/kore_ed25519.pub)."
    install_authorized_key "$(cat /keys/kore_ed25519.pub)"
else
    echo "[KORE] Premier démarrage : génération d'une paire Ed25519 et scellement de kore-config.kore..."
    TMP_KEY="/tmp/kore_init_ed25519"
    rm -f "$TMP_KEY" "${TMP_KEY}.pub"
    ssh-keygen -q -t ed25519 -N "" -C "kore-docker" -f "$TMP_KEY"

    cp "${TMP_KEY}.pub" /keys/kore_ed25519.pub
    install_authorized_key "$(cat "${TMP_KEY}.pub")"

    DETECTED_HOST="${KORE_HOST:-}"
    if [ -z "$DETECTED_HOST" ]; then
        DETECTED_HOST="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"
    fi
    if [ -z "$DETECTED_HOST" ]; then
        DETECTED_HOST="VOTRE_IP_PUBLIQUE"
        echo "[KORE] AVERTISSEMENT : impossible de détecter l'IP publique automatiquement. Définissez KORE_HOST dans .env."
    fi

    if [ -n "${KORE_ACTIVATION_CODE:-}" ]; then
        node /usr/local/bin/seal-kore.js \
            --host "$DETECTED_HOST" \
            --port "$PUBLIC_PORT" \
            --username kore_sftp \
            --remote-root /serveur \
            --key-file "$TMP_KEY" \
            --code "$KORE_ACTIVATION_CODE" \
            --out /output/kore-config.kore
    else
        node /usr/local/bin/seal-kore.js \
            --host "$DETECTED_HOST" \
            --port "$PUBLIC_PORT" \
            --username kore_sftp \
            --remote-root /serveur \
            --key-file "$TMP_KEY" \
            --out /output/kore-config.kore
    fi

    # Suppression immédiate de la clé privée en clair (elle n'existe plus que scellée dans kore-config.kore)
    dd if=/dev/urandom of="$TMP_KEY" bs=4096 count=1 conv=notrunc 2>/dev/null || true
    rm -f "$TMP_KEY" "${TMP_KEY}.pub"

    echo "=================================================================="
    echo " [KORE] Fichier scellé prêt : ./output/kore-config.kore"
    echo " [KORE] Hôte : ${DETECTED_HOST}:${PUBLIC_PORT} (remoteRoot: /serveur)"
    echo " [KORE] Récupérez ce fichier puis supprimez-le du dossier output/."
    echo "=================================================================="
fi

chown -R kore_sftp:kore_sftp /home/kore_sftp/.ssh
chmod 700 /home/kore_sftp/.ssh
chmod 600 "$AUTH_KEYS_FILE"

# 4. Optionnel : keepalive CPU (désactivé par défaut ; pause automatique dès qu'un launcher SFTP est connecté)
case "$(printf '%s' "${KORE_KEEPALIVE:-}" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|on)
        echo "[KORE] Keepalive CPU activé (cible: ${KORE_KEEPALIVE_LOAD:-30} %, pause auto dès connexion SFTP)."
        if command -v nice >/dev/null 2>&1; then
            nice -n 19 node /usr/local/bin/keepalive.js &
        else
            node /usr/local/bin/keepalive.js &
        fi
        ;;
esac

echo "[KORE] Démarrage du serveur OpenSSH (Chroot /srv/kore, clé SSH uniquement)..."
exec /usr/sbin/sshd -D -e
