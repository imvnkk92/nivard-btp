# Déploiement en production (serveur en ligne)

> Usage actuel : **en local sur un PC Windows** → voir [INSTALLATION_WINDOWS.md](INSTALLATION_WINDOWS.md). Ce document sert le jour où l'accès depuis les chantiers sera nécessaire.

## Option recommandée : un VPS Linux (Debian 12 / Ubuntu 24.04)
Coût indicatif : 6 à 15 € HT/mois (2 vCPU, 4 Go RAM, 80 Go disque) chez un hébergeur français (OVHcloud, Scaleway…). Tarifs à vérifier au moment de la commande.

### 1. Système
```bash
sudo apt update && sudo apt install -y postgresql nginx certbot python3-certbot-nginx
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
sudo adduser --system --group --home /opt/nivard nivard
```

### 2. Base de données
```bash
sudo -u postgres psql -c "CREATE ROLE nivard LOGIN PASSWORD '<mot de passe long et aléatoire>';"
sudo -u postgres psql -c "CREATE DATABASE nivard OWNER nivard;"
```
Ne **pas** créer la base de test sur le serveur de production.

### 3. Application
```bash
sudo -u nivard git clone <dépôt> /opt/nivard/app   # ou copie de l'archive
cd /opt/nivard/app && sudo -u nivard npm ci && sudo -u nivard npm run build
sudo -u nivard cp .env.example .env && sudo -u nivard chmod 600 .env
```
`.env` en production : `NODE_ENV=production`, `HOST=127.0.0.1`, `COOKIE_SECURE=true`, `DATABASE_URL=…`, `STORAGE_DIR=/opt/nivard/storage`.
```bash
sudo -u nivard npm run migrate
sudo -u nivard npm run create-admin -- vous@exemple.fr "Prénom Nom"
```

### 4. Service systemd (`/etc/systemd/system/nivard.service`)
```ini
[Unit]
Description=NIVARD BTP Gestion
After=network.target postgresql.service
[Service]
User=nivard
WorkingDirectory=/opt/nivard/app
ExecStart=/usr/bin/npm start
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/nivard/storage /opt/nivard/backups
[Install]
WantedBy=multi-user.target
```
`sudo systemctl enable --now nivard`

### 5. HTTPS (obligatoire)
Nginx en proxy vers `127.0.0.1:3000`, `client_max_body_size 30m;`, puis `sudo certbot --nginx -d gestion.votre-domaine.fr`.
Le serveur refuse de démarrer en production si `COOKIE_SECURE` n'est pas `true` (sauf `ALLOW_HTTP=true`, réservé à l'usage local).

### 6. Sauvegarde automatique
Voir [SAUVEGARDE.md](SAUVEGARDE.md) — tâche cron quotidienne + copie hors du serveur.

### 7. Mise à jour
```bash
cd /opt/nivard/app && npm run sauvegarde && git pull && npm ci && npm run build && npm run migrate && sudo systemctl restart nivard
```

## Pare-feu
Ouvrir uniquement 22 (SSH par clé), 80 et 443. PostgreSQL n'écoute que localement.
