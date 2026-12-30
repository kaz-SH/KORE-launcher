# Guide personnel — Docker & Build multi-arch (Windows)

Ce mémo regroupe toutes les étapes à suivre **de zéro** après une réinstallation de Windows pour installer WSL 2, installer Docker Desktop, compiler l'image multi-architecture (`amd64` + `arm64`) du serveur KORE et la publier sur GitHub Container Registry (`ghcr.io`).

---

## 1. Installer WSL 2 (Windows Subsystem for Linux)

Docker Desktop s'appuie sur **WSL 2** pour faire tourner des conteneurs Linux sous Windows.

1. Ouvrez **PowerShell en administrateur** *(clic droit sur le menu Démarrer → Terminal / PowerShell en tant qu'administrateur)*.
2. Lancez l'installation de WSL :
   ```powershell
   wsl --install
   ```
   *(Si WSL est déjà présent mais ancien : `wsl --update`.)*
3. **Redémarrez l'ordinateur** lorsque Windows vous le demande.
4. Après redémarrage, vérifiez dans PowerShell :
   ```powershell
   wsl --set-default-version 2
   wsl --status
   ```
   Vous devez voir **Version par défaut : 2**.

> **Astuce si la virtualisation est refusée** : activez *Intel VT-x* / *AMD-V (SVM)* dans le BIOS/UEFI, et vérifiez que *Sous-système Windows pour Linux* et *Plateforme de machine virtuelle* sont cochés dans **Activer ou désactiver des fonctionnalités Windows**.

---

## 2. Installer Docker Desktop

Deux possibilités :

* **Via `winget` (rapide)** dans PowerShell :
  ```powershell
  winget install -e --id Docker.DockerDesktop
  ```
* **Ou manuellement** : téléchargez l'installateur depuis [docker.com/products/docker-desktop](https://www.docker.com/products/docker-desktop/).

Pendant l'installation :
1. Laissez cochée l'option **Use WSL 2 instead of Hyper-V**.
2. Terminez l'installation puis **redémarrez** si demandé.
3. Lancez **Docker Desktop** et attendez que le bandeau en bas à gauche affiche **`Engine running`** (vert).
4. Vérifiez dans PowerShell que Docker et Buildx répondent :
   ```powershell
   docker --version
   docker buildx version
   ```

---

## 3. Où se placer dans PowerShell (pour lire le `Dockerfile`)

Point essentiel : **ne lancez pas le build depuis `C:\Users\...` ou un dossier parent**, sinon Docker ne trouvera pas le `Dockerfile`.

Placez-vous à la **racine du dépôt Git** (le dossier qui contient `package.json`, `README.md` et le sous-dossier `docker/`) :

```powershell
cd C:\chemin\vers\KORE-launcher
```
*(Adaptez selon le nom du dossier cloné, par exemple `cd "$HOME\Documents\GitHub\SHSP"`.)*

Vérifiez que les fichiers Docker sont bien présents :
```powershell
ls docker
```
Vous devez voir : `Dockerfile`, `entrypoint.sh`, `sshd_config`, `seal-kore.js`, `docker-compose.yml` et `.env.example`.

> **Comment Docker trouve le `Dockerfile` ?**
> Le dernier argument de la commande `docker buildx build` indique le **contexte de build** (le dossier contenant le `Dockerfile`) :
> * Si vous êtes à la **racine du projet** → terminez la commande par **`./docker`**.
> * Si vous avez fait `cd docker` et que vous êtes **déjà dans le dossier `docker/`** → terminez la commande par **`.`**.
>
> *Garder la racine + `./docker` est recommandé pour éviter toute erreur.*

---

## 4. Se connecter à GitHub Container Registry (`ghcr.io`)

*(Nécessaire pour publier l'image dans votre espace GitHub Packages.)*

1. Sur GitHub : **Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token (classic)**.
2. Cochez les permissions :
   * **`write:packages`**
   * **`read:packages`** *(coché automatiquement avec `write:packages`)*
3. Copiez le token affiché (il commence par `ghp_...`).
   * **Sécurité** : ne commitez **jamais** ce token dans un fichier du dépôt. Si vous le perdez, supprimez-le simplement dans GitHub et générez-en un nouveau.
4. Dans PowerShell, connectez Docker à `ghcr.io` :
   ```powershell
   $env:GHCR_TOKEN = "VOTRE_TOKEN_GITHUB"
   echo $env:GHCR_TOKEN | docker login ghcr.io -u kaz-sh --password-stdin
   ```
   Vous devez voir **`Login Succeeded`**.

---

## 5. Créer le builder multi-architecture (`amd64` + `arm64`)

Le builder standard de Docker ne compile qu'une seule architecture à la fois. Un builder **Buildx** (`docker-container`) permet de générer en une seule commande une image compatible **PC/VPS x86 (`linux/amd64`)** **et** **Oracle Ampere ARM (`linux/arm64`)**.

* **Première fois sur ce PC** *(ou après un `docker buildx rm kore-builder`)* :
  ```powershell
  docker buildx create --name kore-builder --use
  docker buildx inspect --bootstrap
  ```
* **Les fois suivantes** *(si `kore-builder` existe déjà)* :
  ```powershell
  docker buildx use kore-builder
  ```

*(Pour lister vos builders existants : `docker buildx ls`.)*

---

## 6. Compiler et publier l'image Docker

Assurez-vous d'être à la **racine du projet** (avec `./docker` accessible) et que **Docker Desktop** est démarré :

```powershell
docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/kaz-sh/kore-server:latest --push ./docker
```

Ce que fait chaque option :
* `docker buildx build` : lance le build via le builder multi-arch actif (`kore-builder`).
* `--platform linux/amd64,linux/arm64` : compile les deux versions (Intel/AMD et ARM Oracle Ampere).
* `-t ghcr.io/kaz-sh/kore-server:latest` : nom et tag de l'image publiée.
* `--push` : envoie directement l'image compilée sur GitHub Container Registry *(obligatoire pour un build multi-arch, elle n'est pas chargée en local dans Docker Desktop)*.
* `./docker` : dossier où se trouvent le `Dockerfile` et les fichiers copiés dedans (`entrypoint.sh`, `sshd_config`, `seal-kore.js`).

> **Première publication uniquement** : sur GitHub, ouvrez l'onglet **Packages** → `kore-server` → **Package settings → Change visibility → Public** pour que n'importe qui (et votre VM Oracle) puisse télécharger l'image sans se connecter.

---

## 7. Mettre à jour une VM Oracle après republication

Télécharger la nouvelle image ne modifie pas un conteneur déjà en cours d'exécution : il faut supprimer le conteneur puis le recréer. Les **volumes Docker nommés** (`kore_serveur`, `kore_keys`, `kore_host_keys`) conservent vos données et vos clés.

Connecté en SSH sur la VM Oracle :
```bash
sudo docker pull ghcr.io/kaz-sh/kore-server:latest
sudo docker rm -f kore
```
Puis relancez la commande `sudo docker run ...` de l'Étape 4.2 dans [`README.md`](../README.md).

*(Si un ancien dossier vide `Default` traînait sur un serveur créé avant la suppression du modpack par défaut : `sudo docker exec kore rm -rf /srv/kore/serveur/modpacks/Default`.)*

---

## 8. Nettoyage de l'espace disque (Windows)

Le cache de build de `kore-builder` reste modeste (~300 à 600 Mo pour `node:22-alpine`), mais vous pouvez vérifier ou libérer l'espace quand vous voulez :

* **Voir l'espace utilisé par le cache Buildx** :
  ```powershell
  docker buildx du
  ```
* **Voir l'espace global utilisé par Docker** :
  ```powershell
  docker system df
  ```
* **Vider tout le cache de build** *(garde `kore-builder` prêt pour la prochaine fois ; les bases seront simplement retéléchargées)* :
  ```powershell
  docker buildx prune -a
  ```
* **Supprimer complètement le builder et son cache** :
  ```powershell
  docker buildx rm kore-builder
  ```

---

## 9. Aide-mémoire des fichiers dans `docker/`

| Fichier | Rôle |
|---|---|
| `docker/Dockerfile` | Recette de l'image (`node:22-alpine`, OpenSSH, création de `kore_sftp`, copie des scripts, conversion fins de ligne CRLF→LF). |
| `docker/entrypoint.sh` | Exécuté au démarrage du conteneur : génère/préserve les clés d'hôte SSH, crée `/srv/kore/serveur/{modpacks,launcher_update,mdp.txt}` (sans modpack `Default`), provisionne la clé Ed25519 et scelle `kore-config.kore` au 1er lancement, puis démarre `sshd`. |
| `docker/sshd_config` | Configuration OpenSSH sécurisée (`ChrootDirectory /srv/kore`, `ForceCommand internal-sftp`, clé publique uniquement, relais Reverse SSH limité à `127.0.0.1:*`). |
| `docker/seal-kore.js` | Utilitaire Node exécuté uniquement au 1er démarrage pour chiffrer `kore-config.kore` en AES-256-GCM. |
| `docker/docker-compose.yml` | Alternative prête à l'emploi pour lancer le serveur avec `docker compose`. |
| `docker/.env.example` | Modèle des variables d'environnement (`KORE_HOST`, `KORE_PUBLIC_PORT`, `KORE_ADMIN_PASSWORD`, `KORE_ACTIVATION_CODE`). |

---

## Résumé express (copier-coller après une réinstallation)

```powershell
# 1. En PowerShell Admin (puis redémarrer)
wsl --install
winget install -e --id Docker.DockerDesktop

# 2. Après redémarrage & lancement de Docker Desktop ("Engine running")
cd C:\chemin\vers\KORE-launcher
$env:GHCR_TOKEN = "VOTRE_TOKEN_GITHUB"
echo $env:GHCR_TOKEN | docker login ghcr.io -u kaz-sh --password-stdin
docker buildx create --name kore-builder --use
docker buildx inspect --bootstrap
docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/kaz-sh/kore-server:latest --push ./docker
```
