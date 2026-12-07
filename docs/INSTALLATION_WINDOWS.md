# Installation locale sur un PC Windows

Le logiciel tourne sur votre PC : les données restent chez vous, aucun abonnement. Il faut que le PC soit allumé et que le logiciel soit démarré pour l'utiliser.

## 1. Prérequis (une seule fois, ~15 min)

1. **Node.js** — https://nodejs.org → version **LTS** (22 ou plus récente), installation par défaut.
2. **PostgreSQL** — https://www.postgresql.org/download/windows/ → installeur EDB, version 16 ou plus récente.
   - Notez le **mot de passe du compte `postgres`** demandé pendant l'installation : il servira une fois, à l'étape 3.
   - Port : laisser **5432**. Stack Builder : inutile, décochez-le à la fin.

## 2. Copier le logiciel

Décompressez l'archive dans **`C:\NIVARD`** (on obtient `C:\NIVARD\nivard-btp\…`).
Évitez Bureau / Documents s'ils sont synchronisés par OneDrive : la synchronisation de milliers de petits fichiers ralentit tout.

## 3. Installer (une seule fois)

Double-cliquez sur **`Installer-NIVARD.bat`**, puis répondez aux questions :
- mot de passe du compte `postgres` (étape 1) ;
- votre e-mail, nom et mot de passe d'administrateur du logiciel.

Le script crée une base dédiée avec un utilisateur `nivard` à mot de passe aléatoire (le compte `postgres` n'est plus utilisé ensuite) et écrit le fichier `.env`.

## 4. Utiliser au quotidien

Double-cliquez sur **`Demarrer-NIVARD.bat`** : une fenêtre noire s'ouvre (laissez-la ouverte) et le navigateur affiche http://localhost:3000.
Fermer cette fenêtre arrête le logiciel.

Astuce : clic droit sur `Demarrer-NIVARD.bat` › *Afficher d'autres options* › *Envoyer vers › Bureau (créer un raccourci)*.

## 5. Sauvegardes (important)

- Manuelle : double-clic sur **`Sauvegarder-NIVARD.bat`** → archive dans `C:\NIVARD\nivard-btp\sauvegardes\`.
- **Automatique chaque jour à 12 h 30** (invite de commandes, une fois) :
  ```
  schtasks /Create /TN "NIVARD sauvegarde" /SC DAILY /ST 12:30 /TR "\"C:\NIVARD\nivard-btp\Sauvegarder-NIVARD.bat\" auto"
  ```
  Heure choisie pour un moment où le PC est généralement allumé.
- **Copie hors du PC** : une sauvegarde restée sur le même ordinateur ne protège ni du vol ni de la panne. Copiez régulièrement le dossier `sauvegardes` sur un disque externe ou un stockage en ligne, ou indiquez directement un dossier synchronisé dans `.env` : `BACKUP_DIR=C:\Users\<vous>\OneDrive\NIVARD-sauvegardes`.
  Les archives contiennent les données clients : n'utilisez qu'un stockage à votre nom, protégé par une double authentification.
- Restaurer : fermez le logiciel, puis dans une invite de commandes ouverte dans `C:\NIVARD\nivard-btp` :
  ```
  npm run restauration -- sauvegardes\nivard-sauvegarde-AAAAMMJJ-HHMMSS.tar
  ```
  Tapez `RESTAURER` pour confirmer. L'archive est vérifiée avant toute modification.

Les 30 dernières sauvegardes sont conservées automatiquement.

## 6. Sécurité du PC (portable)

- Activez **BitLocker** (chiffrement du disque) : en cas de vol, les données clients restent illisibles.
- Session Windows protégée par mot de passe ou code PIN, verrouillage automatique.

## 7. Accès depuis une tablette ou un téléphone (même Wi-Fi, facultatif)

1. Dans `.env`, remplacez `HOST=127.0.0.1` par `HOST=0.0.0.0`, puis redémarrez.
2. Au premier lancement, Windows demande l'autorisation du pare-feu : autorisez **uniquement les réseaux privés**.
3. La fenêtre du logiciel affiche l'adresse à taper sur la tablette (ex. `http://192.168.1.20:3000`).

Uniquement sur le Wi-Fi du bureau ou de la maison, jamais sur un Wi-Fi public : en local, la connexion n'est pas chiffrée (HTTPS). Pour un accès depuis les chantiers, il faudra passer à un hébergement en ligne (voir DEPLOIEMENT.md).

## 8. Mettre à jour le logiciel

1. Faites une sauvegarde.
2. Remplacez les fichiers du dossier par ceux de la nouvelle version **sauf** `.env`, `storage\` et `sauvegardes\`.
3. Dans une invite de commandes ouverte dans le dossier : `npm install` puis `npm run build` puis `npm run migrate`.
4. Relancez `Demarrer-NIVARD.bat`.

## Dépannage

| Message | Solution |
|---|---|
| « Node.js n'est pas installé » | Installer Node.js LTS puis rouvrir le fichier .bat |
| « Connexion à PostgreSQL impossible » | Vérifier le mot de passe `postgres` ; Services Windows › `postgresql-x64-16` › Démarrer |
| « pg_dump introuvable » | Dans `.env` : `PG_BIN_DIR=C:\Program Files\PostgreSQL\16\bin` (adapter le numéro de version) |
| « EADDRINUSE » / port déjà utilisé | Le logiciel tourne déjà dans une autre fenêtre, ou changer `PORT=3001` dans `.env` |
| Compte verrouillé | Attendre 15 min, ou un administrateur clique « Déverrouiller » dans Utilisateurs |
| Mot de passe administrateur oublié | Invite de commandes dans le dossier : `npm run create-admin -- votre@email.fr "Nom Prénom"` |
