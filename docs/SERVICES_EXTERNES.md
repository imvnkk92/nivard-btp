# Services externes : besoins, coûts, limites

Les montants sont indicatifs (octobre 2026) et **à vérifier** avant tout engagement.

| Service | Nécessaire ? | Coût indicatif | Statut |
|---|---|---|---|
| Hébergement VPS | Oui (ou PC du bureau) | 6–15 € HT/mois | À choisir |
| Nom de domaine + certificat HTTPS | Oui si accès Internet | ~10 €/an ; certificat Let's Encrypt gratuit | À choisir |
| Stockage externe des sauvegardes | Fortement recommandé | 1–5 €/mois | À choisir |
| Envoi d'e-mails (devis, relances) | Lot 3/5, optionnel | Gratuit via la messagerie existante (SMTP) ou 0–15 €/mois | Non développé |
| **Plateforme agréée de facturation électronique (PA)** | Oui, obligation légale | Variable selon l'offre (plusieurs proposent un niveau gratuit pour les TPE) | Non développé — voir ci-dessous |
| API BOAMP (annonces marchés publics) | Recommandé | Gratuit (open data DILA, Licence Ouverte, via Opendatasoft) | Développé ; **à valider au premier lancement réel** (écran Appels d'offres › Sources) |
| DECP (données essentielles de la commande publique) | Optionnel (veille concurrentielle) | Open data | Non développé (marchés attribués, pas les consultations en cours) |
| Profils acheteurs (PLACE, Maximilien, AWS-Achat…) | Oui | Gratuit (compte entreprise) ; pas d'API publique générale connue | Alertes e-mail de chaque plateforme + dossier créé dans le logiciel. Aucun accès automatisé (pas de contournement des conditions d'utilisation) |
| Tarifs fournisseurs (Cedeo, PDB, Point.P, SFIC) | Oui | Pas d'API publique connue | **Import des fichiers tarifs** (Excel/CSV) fournis par le commercial ou exportés de l'espace pro + saisie manuelle. Aucune connexion automatique aux espaces pros |
| Bases de prix sous licence (Batiprix…) | Optionnel | Abonnement éditeur | Import uniquement des données détenues légalement |
| OCR de documents scannés | Optionnel | Tesseract (gratuit, local) | Non développé : les PDF scannés sont signalés |

## Facturation électronique — point d'attention
La réforme impose la réception des factures électroniques à toutes les entreprises depuis le 1er septembre 2026, et l'émission aux PME et micro-entreprises à partir du 1er septembre 2027 (calendrier à vérifier sur impots.gouv.fr). SARL NIVARD doit donc **dès maintenant** disposer d'une plateforme agréée pour recevoir ses factures fournisseurs.
L'application préparera les données structurées (format Factur-X) et l'échange avec la plateforme choisie ; elle ne remplace pas une plateforme agréée et n'est pas déclarée conforme tant que l'intégration n'est pas réalisée et vérifiée.

## Identifiants de connecteurs
Si un connecteur nécessite un jour des identifiants, ils sont chiffrés (AES-256-GCM) avec la clé `CONNECTOR_KEY` du fichier `.env`, générée à l'installation (ou ajoutée automatiquement par `npm run migrate` lors d'une mise à jour). Ne la modifiez pas et ne la partagez pas ; elle n'est jamais incluse dans le code.
