# Sauvegarde et restauration

## Contenu d'une sauvegarde
Archive `nivard-sauvegarde-AAAAMMJJ-HHMMSS.tar` contenant :
- `base.dump` : base PostgreSQL complète (format `pg_dump` custom) ;
- `fichiers.tar.gz` : logo, pièces jointes, PDF ;
- `manifeste.json` : empreintes SHA-256 vérifiées avant toute restauration.

Les commandes fonctionnent à l'identique sous Windows, Linux et macOS. Sous Windows, voir aussi [INSTALLATION_WINDOWS.md](INSTALLATION_WINDOWS.md) (fichier `Sauvegarder-NIVARD.bat`, tâche planifiée).

Les 30 dernières archives sont conservées, les plus anciennes supprimées.

## Sauvegarder
```bash
npm run sauvegarde                     # dans BACKUP_DIR (défaut ./sauvegardes)
npm run sauvegarde -- /chemin/dest     # ailleurs
```
Automatique chaque nuit sur un serveur Linux (crontab de l'utilisateur `nivard`) :
```
15 2 * * * cd /opt/nivard/app && npm run -s sauvegarde -- /opt/nivard/backups >> /opt/nivard/backups/backup.log 2>&1
```
**Règle 3-2-1** : copier aussi les archives hors du serveur (stockage objet chiffré, NAS du bureau, disque externe). Une sauvegarde restée sur le même serveur ne protège pas d'une panne de ce serveur.

## Restaurer
```bash
sudo systemctl stop nivard
npm run restauration -- /opt/nivard/backups/nivard-sauvegarde-....tar   # taper RESTAURER pour confirmer
sudo systemctl start nivard
```
La restauration vérifie les empreintes (une archive altérée est refusée sans rien modifier), puis remplace la base (en une seule transaction) et le dossier de fichiers.

## Tester la restauration (à faire chaque trimestre)
1. Restaurer la dernière archive sur une base de test : créer une base vide `nivard_essai`, puis `DATABASE_URL=postgres://…/nivard_essai STORAGE_DIR=/tmp/essai npm run restauration -- archive.tar --oui`
2. Lancer l'application sur cette base et vérifier : connexion, paramètres, logo, derniers documents.

Ce scénario est aussi couvert par le test automatisé « Sauvegarde et restauration (scénario 12) ».
