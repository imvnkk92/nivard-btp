# NIVARD BTP Gestion

Logiciel de gestion BTP pour SARL NIVARD : devis, chiffrage, chantiers, achats, facturation, appels d'offres.
Version **0.9.0 — Lots 1 à 7 livrés** (socle et sécurité, clients et bibliothèque de prix, devis, chantiers et heures, achats et facturation, DPGF/CCTP, veille AO, comparateur, DOE, tableau de bord). En recette : voir les limites dans [docs/ETAT.md](docs/ETAT.md).

## Stack
Node.js 22 · TypeScript · Fastify · PostgreSQL 16 · React + Vite · Vitest. Détails et justification : [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Mise à jour depuis une version précédente (Windows)
1. Arrêtez le logiciel (fermez la fenêtre noire) et lancez `Sauvegarder-NIVARD.bat`.
2. Remplacez les fichiers du dossier par ceux de la nouvelle version, **sauf** `.env`, `storage\` et `sauvegardes\`.
3. Lancez `Demarrer-NIVARD.bat` : il installe les nouveaux composants (première fois : quelques minutes) et met la base à jour automatiquement.

## Installation sur un PC Windows (usage local)

Suivre **[docs/INSTALLATION_WINDOWS.md](docs/INSTALLATION_WINDOWS.md)** : installer Node.js et PostgreSQL, puis double-cliquer sur `Installer-NIVARD.bat`, et ensuite `Demarrer-NIVARD.bat` au quotidien.

## Installation (poste de développement)

Prérequis : Node.js ≥ 22, PostgreSQL ≥ 14 (avec `pg_dump`/`pg_restore` pour les sauvegardes).

```bash
# 1. Base de données (dans psql, en superutilisateur)
CREATE ROLE nivard LOGIN PASSWORD 'un-mot-de-passe-solide' CREATEDB;
CREATE DATABASE nivard OWNER nivard;
CREATE DATABASE nivard_test OWNER nivard;   -- base de test, vidée par les tests

# 2. Projet
npm install
cp .env.example .env          # puis renseigner DATABASE_URL et TEST_DATABASE_URL
npm run migrate               # crée les tables
npm run create-admin -- vous@exemple.fr "Prénom Nom"   # mot de passe demandé, masqué
# (ou tout en une fois, de façon guidée : npm run installation)

# 3. Lancer
npm run build                 # compile l'interface
npm run dev                   # serveur sur http://localhost:3000
# (ou, pour développer l'interface avec rechargement : npm run dev + npm run dev:web → http://localhost:5173)
```

## Commandes

| Commande | Rôle |
|---|---|
| `npm test` | Tests automatisés (base `TEST_DATABASE_URL`, jamais la base principale) |
| `npm run typecheck` | Vérification des types serveur + interface |
| `npm run migrate` | Applique les nouvelles migrations |
| `npm start` | Lance le logiciel (mode configuré dans `.env`) |
| `npm run installation` | Installation guidée : base, `.env`, administrateur |
| `npm run sauvegarde` | Sauvegarde base + fichiers dans `./sauvegardes` |
| `npm run restauration -- fichier.tar` | Restauration (confirmation demandée) |

Documentation : [Guide utilisateur](docs/GUIDE_UTILISATEUR.md) · [Méthode de chiffrage](docs/CHIFFRAGE.md) · [Déploiement](docs/DEPLOIEMENT.md) · [Sauvegarde](docs/SAUVEGARDE.md) · [Services externes](docs/SERVICES_EXTERNES.md)
