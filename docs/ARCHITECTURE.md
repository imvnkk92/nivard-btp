# Architecture — NIVARD BTP Gestion

## Choix techniques et justification

| Élément | Choix | Raison |
|---|---|---|
| Application | Web responsive, un seul serveur | Utilisable au bureau, sur tablette et téléphone sans installer d'application |
| Serveur | Node.js 22 + TypeScript + Fastify | Léger, rapide, typage strict, peu de dépendances |
| Base | PostgreSQL 16 | Transactions, contraintes, `NUMERIC` exact, sauvegardes `pg_dump` fiables, gratuit |
| Accès base | SQL paramétré (`pg`) + migrations SQL numérotées | Aucune concaténation de données dans le SQL → pas d'injection ; schéma lisible et versionné |
| Validation | `zod` sur chaque entrée d'API | Messages d'erreur en français, champ par champ |
| Interface | React + Vite, CSS maison | Pas de bibliothèque d'interface lourde ni payante |
| Calculs | `decimal.js` (à partir du lot 2) + `NUMERIC` en base, renvoyé en chaîne | Aucune erreur d'arrondi flottant |
| Mots de passe | argon2id (paramètres OWASP) | Standard actuel |
| Sessions | Jeton aléatoire 256 bits en cookie httpOnly/SameSite=Strict ; seul son SHA-256 est stocké | Révocation immédiate (déconnexion, désactivation, changement de mot de passe) |
| CSRF | SameSite=Strict + en-tête `X-Nivard-Csrf` obligatoire sur les requêtes modifiantes | Double protection |
| Fichiers | Hors dossier web, nom aléatoire, type vérifié par signature binaire, taille limitée | Pas d'exécution ni d'usurpation de type |

Hypothèses documentées : numérotation `PRÉFIXE+ANNÉE-NNNN` remise à zéro chaque année ; hébergement sur un VPS ; 2 à 10 utilisateurs.

## Organisation du code

```
migrations/          Migrations SQL (jamais modifiées une fois appliquées : empreinte contrôlée)
server/src/
  app.ts             Assemblage : sécurité, authentification, permissions, erreurs
  auth.ts            Mots de passe, sessions, verrouillage
  permissions.ts     Catalogue des permissions + matrice par défaut
  sequences.ts       Numérotation chronologique sans trou
  files.ts           Stockage sécurisé des fichiers
  audit.ts           Journal d'audit (masquage des données sensibles)
  validators.ts      SIRET, IBAN, TVA intracommunautaire
  prices.ts          Service bibliothèque : validation, calcul, historique, recalcul
  excel.ts           Lecture/écriture Excel et CSV
shared/pricing.ts    Moteur de chiffrage (commun serveur + interface)
  routes/            API REST par module
  cli/               migrate, create-admin
web/src/             Interface React
tests/               Tests automatisés (Vitest)
server/src/backup.ts Sauvegarde / restauration multiplateforme
*.bat                Lanceurs Windows (installer, démarrer, sauvegarder)
```

## Règles de traçabilité (valables pour tous les lots)

1. **Journal d'audit inaltérable** : un déclencheur PostgreSQL interdit UPDATE/DELETE.
2. **Documents figés** : un devis accepté ou une facture validée n'est jamais modifié. Correction par nouvelle version, avenant ou avoir.
3. **Numéro attribué à la validation**, dans la même transaction (verrou de ligne) → séquence unique et sans trou, même en accès simultané. Les brouillons n'ont pas de numéro.
4. **Prix figés** : un devis copie les prix de la bibliothèque au moment du chiffrage ; une mise à jour de la bibliothèque ne modifie jamais un document existant.
5. **Référentiels jamais supprimés** (TVA, unités) : désactivation seulement.

## Schéma de données — socle (lot 1, en place)

`app_user`, `role_permission`, `user_session`, `audit_log`, `stored_file`, `company_settings` (une ligne), `vat_rate`, `unit`, `trade` (corps d'état), `document_sequence`, `document_sequence_config`, `schema_migration`.

## Schéma par lot (migrations 001 à 007, toutes en place)

| Lot | Migration | Tables | Points clés |
|---|---|---|---|
| 2 | 002 | `client`, `client_contact`, `client_site_address`, `client_activity`, `client_attachment`, `supplier`, `price_item`, `price_component`, `price_history` | Moteur de déboursés pur (`shared/pricing.ts`) : DS → FC → FG → PR → PV par **taux de marque** (PV = PR ÷ (1 − marge)), coefficient ou PV cible |
| 3 | 003 | `quote`, `quote_version` (figée par trigger une fois envoyée), `quote_line` (copie figée prix + déboursé), `quote_event` | Totaux partagés client/serveur (`shared/quote.ts`), arrondi par ligne puis par taux ; PDF serveur archivé |
| 4 | 004 | `site`, `site_budget` (devis, avenants, ajustements), `site_task`, `employee`, `timesheet` (déclaré / validé / refusé, coût figé), `site_expense`, `site_entry` (journal, réserves, photos, documents, DOE) | Coût réel vs budget vs engagé ; alerte budget incomplet |
| 5 | 005 | `supplier_price`, `price_request(_reply)`, `purchase_order(_line)`, `delivery_note/line`, `supplier_invoice`, `invoice(_line)` (figée par trigger), `progress_statement/line`, `payment` (sans UPDATE), `invoice_reminder`, vue `invoice_balance` | Situations cumulatives, déduction d'acomptes au prorata, retenue de garantie, avoirs plafonnés, export FEC |
| 6 | 006 | `tender`, `tender_document` (texte par page, analyse), `cctp_article`, `dpgf_import`, `dpgf_line`, `dpgf_export` | Fichier source conservé intact, copie complétée versionnée |
| 7 | 007 | `company_profile`, `company_reference`, `connector` (statut explicite, secret chiffré AES-256-GCM), `tender_watch`, `tender_notice` (groupes de republication) | Connecteurs indépendants ; aucun dépôt ni commande automatiques |

## Interface
`web/src/pages/` : une page par module (Quotes/QuoteEditor, Sites/SiteDetail, Timesheets, Purchases, Comparator, Invoices, Tenders, Dpgf, Dashboard…). Composants communs dans `web/src/ui.tsx`, libellés de statuts dans `web/src/labels.ts`. Les calculs affichés en direct (totaux de devis et factures) utilisent le même code que le serveur (`shared/`).
