# État des fonctionnalités — v0.9.0 (Lots 1 à 7)

Légende : ✅ opérationnel et testé · 🟡 partiel · ⬜ non développé

## Lot 1 — Socle (opérationnel)

| Fonction | État | Preuve |
|---|---|---|
| Connexion / déconnexion, sessions révocables | ✅ | tests « Authentification » |
| Verrouillage après 5 échecs (15 min) + limitation par IP | ✅ | tests dédiés |
| Mot de passe provisoire à changer obligatoirement | ✅ | test « changement obligatoire » |
| 5 rôles + permissions par fonctionnalité modifiables | ✅ | test « matrice d'accès », « accorder un droit » |
| Protection du dernier administrateur | ✅ | test dédié |
| Désactivation d'un compte = sessions coupées | ✅ | test dédié |
| Paramètres entreprise (identité, coordonnées, banque, décennale, mentions, conditions, chiffrage par défaut) | ✅ | tests + parcours navigateur |
| Contrôle SIRET (Luhn), IBAN (mod 97), TVA intracom., BIC, e-mail | ✅ | tests « Validateurs » |
| Logo : import PNG/JPEG contrôlé par signature binaire | ✅ | test « faux PNG refusé » |
| Taux de TVA configurables (désactivation, jamais suppression) | ✅ | test TVA |
| Numérotation chronologique sans trou, concurrente, annuelle | ✅ | test 30 attributions simultanées, rollback |
| Journal d'audit inaltérable, données sensibles masquées | ✅ | tests dédiés |
| Migrations versionnées avec contrôle d'empreinte | ✅ | tests dédiés |
| Sauvegarde / restauration base + fichiers, multiplateforme, archive altérée refusée, rétention 30 | ✅ | 3 tests « Sauvegarde et restauration » |
| Installation guidée locale (`npm run installation`) | ✅ | exécutée sur base vierge : base, `.env` (droits 600), admin, connexion OK |
| Lanceurs Windows (`Installer`, `Demarrer`, `Sauvegarder-NIVARD.bat`) | 🟡 | écrits mais non exécutés sur Windows (environnement de développement Linux) : à valider au premier usage |
| Interface responsive (PC / tablette / téléphone) | ✅ | captures 1366 px et 390 px, sans débordement |

## Lot 2 — Clients, bibliothèque de prix, moteur de calcul (opérationnel)

Tests : 74 automatisés au total (dont 11 sur le moteur de calcul et 29 sur le lot 2) + parcours navigateur complet.

| Fonction | État | Preuve |
|---|---|---|
| Moteur : DS, FC, FG, PR, PV, marge €, taux de marque, taux de majoration, coefficient | ✅ | 11 tests, valeurs recalculées à la main (100 € → 125 €) |
| 3 méthodes : marge, coefficient, prix imposé ; alertes vente à perte / marge faible / prix manquant | ✅ | tests moteur + API |
| Simulation d'un autre prix de vente, sans enregistrer | ✅ | parcours navigateur (80 € → marge 7,23 €) |
| Bibliothèque : création, modification, duplication, archivage, recherche, filtres, tri, pagination | ✅ | tests API ; 5 000 ouvrages : recherche en 5 ms |
| Historique daté et inaltérable des prix | ✅ | tests (historisé seulement si le prix change) |
| Recalcul de la bibliothèque quand les paramètres par défaut changent | ✅ | test dédié |
| Modification en masse (± % matériaux, marge, fiabilité, archivage) | ✅ | test dédié |
| Import / export Excel (onglets Ouvrages + Composants), simulation puis validation, tout ou rien | ✅ | tests : aller-retour à l'identique, rapport d'erreurs par ligne |
| Coûts et marges masqués aux rôles sans le droit « Voir les déboursés » | ✅ | test conducteur / consultation |
| Clients : 8 types, prospects, SIRET contrôlé, contacts multiples, adresses de chantier | ✅ | tests |
| Suivi client : notes, appels, comptes rendus, relances datées + liste « à faire » sur l'accueil | ✅ | tests + navigateur |
| Pièces jointes clients (contrôle du type réel, téléchargement forcé) | ✅ | test (exécutable refusé) |
| Détection de doublons, import CSV/Excel (Excel FR « ; » et accents), export Excel | ✅ | tests |
| Fournisseurs (fiche complète, délais de paiement, compte comptable) | ✅ | tests lot 5 |

## Lot 3 — Devis et PDF

| Fonction | État | Preuve |
|---|---|---|
| Devis par lots / sous-lots / ouvrages / textes, options hors total, remises ligne et globale, acompte | ✅ | tests « Devis », « Totaux de devis » |
| Ouvrage de la bibliothèque copié (prix et déboursé figés dans le devis) | ✅ | test : modifier la bibliothèque ne change pas le devis |
| TVA multi-taux, arrondis par ligne puis par taux, mentions légales | ✅ | tests de totaux recalculés à la main |
| Versions (V1, V2…), version envoyée figée en base (trigger), PDF archivé identique | ✅ | tests « version figée », PDF relu |
| Acceptation (signataire, date, signature scannée), refus, expiration, duplication, avenants numérotés | ✅ | tests |
| Feuille de chiffrage interne (coûts, marges) réservée aux profils autorisés | ✅ | test conducteur → 403 |
| Écran devis : éditeur de lignes, totaux et marge en direct, alertes (sous le coût, sans prix) | ✅ | parcours navigateur |

## Lot 4 — Chantiers, planning, heures

| Fonction | État | Preuve |
|---|---|---|
| Chantier créé à l'acceptation (budget par poste et heures repris du devis), ou manuellement | ✅ | tests « Chantiers » |
| Budget / réel / engagé, marge prévue et projetée, alertes (dépassement, hors budget, heures, marge) | ✅ | tests |
| Alerte « budget incomplet » quand des lignes vendues n'ont pas de coût prévu | ✅ | test dédié |
| Tâches, jalons, retards ; vues Liste, Kanban (glisser-déposer) et Planning (Gantt) | ✅ | parcours navigateur |
| Heures : saisie rapide mobile, coût figé, heures sup. majorées, 24 h/jour max, validation / refus, export Excel | ✅ | tests + navigateur 390 px |
| Journal de chantier : comptes rendus, incidents, réserves (levée), photos avant/pendant/après, documents | ✅ | tests + navigateur |

## Lot 5 — Achats et facturation

| Fonction | État | Preuve |
|---|---|---|
| Demandes de prix multi-fournisseurs, comparatif (réponses incomplètes signalées), attribution → commande brouillon | ✅ | tests « Achats » |
| Commandes : envoi seulement après confirmation explicite, réceptions partielles (reliquat contrôlé), PDF | ✅ | tests |
| Factures fournisseurs (doublon refusé), écarts prix prévu / acheté, hausses de prix signalées | ✅ | tests |
| Factures d'acompte, de situation, finales, libres ; avoirs total/partiel ; numérotation à la validation | ✅ | tests « Facturation » |
| Facture validée inaltérable (trigger) ; contrôles : n° TVA, adresse client, chronologie, plafond des avoirs | ✅ | tests |
| Situations de travaux cumulatives (pas de recul), déduction des acomptes au prorata, retenue de garantie | ✅ | tests recalculés à la main |
| Règlements partiels, solde, relances niveaux 1 à 3 (lettres PDF), libération de la retenue | ✅ | tests |
| Export comptable CSV au format FEC (journaux VT, HA, BQ) | 🟡 | colonnes FEC produites et testées ; **à faire valider par l'expert-comptable** avant import |

## Lot 6 — DPGF, BPU, DQE, CCTP

| Fonction | État | Preuve |
|---|---|---|
| Import Excel (.xlsx) : détection des en-têtes, lots, sous-totaux ; quantités du fichier conservées | ✅ | tests « Import DPGF » |
| Rapprochement avec la bibliothèque (score, unité), contrôles : unité inconnue/différente, « m » ambigu, prix sous coût, total incohérent | ✅ | tests |
| Validation ligne à ligne ; copie complétée qui préserve la mise en forme et les formules d'origine | ✅ | test : formules conservées, totaux recalculés |
| Tableau de contrôle Excel ; création du devis depuis le DPGF | ✅ | tests |
| CCTP (PDF texte / Word) découpé en articles avec page ; rapprochement DPGF ↔ CCTP (lignes non décrites, articles non chiffrés) | ✅ | tests |
| Analyse du RC/CCAP : date limite, visite, critères, pièces, pénalités… avec n° de page ; « à vérifier » si non trouvé | ✅ | tests |
| PDF scannés (sans texte) | 🟡 | détectés et signalés ; **pas d'OCR** |

## Lot 7 — Veille AO, mémoire technique, comparateur, DOE, tableau de bord

| Fonction | État | Preuve |
|---|---|---|
| Veille BOAMP : profils (mots-clés, départements, CPV, montants), dédoublonnage, score expliqué (pas de « probabilité de gain ») | 🟡 | testé avec des réponses simulées ; **jamais exécuté contre le vrai BOAMP** (accès bloqué dans l'environnement de développement) : à valider au premier lancement |
| DECP, PLACE, Maximilien | ⬜ | affichés « accès non disponible » : alertes e-mail des plateformes + saisie du dossier |
| Dossier AO : statuts, check-list issue du RC, dépôt déclaré par l'utilisateur uniquement (jamais automatique) | ✅ | tests |
| Mémoire technique Word/PDF à partir du profil, des références validées et des contraintes sourcées ; « [À COMPLÉTER] » sinon | ✅ | test (rien d'inventé) |
| Comparateur fournisseurs : statut et date de chaque prix, clé d'équivalence, conditionnement, pertes, livraison/franco, écart au prévu | ✅ | tests |
| Connexion aux espaces pros (Cedeo, PDB, SFIC, Point.P) | ⬜ | aucune API publique connue : **import de fichiers tarifs** et saisie manuelle |
| Commande depuis le comparateur : brouillon seulement ; mise à jour de la bibliothèque sur action explicite, ancien prix historisé | ✅ | tests |
| PV de réception, liste des réserves, fiches de journal, bons de livraison, DOE assemblé (PDF) | ✅ | tests (texte des PDF relu) |
| Tableau de bord : CA signé / facturé / encaissé, reste à encaisser, retards, rentabilité par chantier, trésorerie à venir, échéances AO | ✅ | tests + navigateur |

## Limites connues et points à valider
| Point | Détail |
|---|---|
| 🟡 Lanceurs Windows (`.bat`) | Écrits mais jamais exécutés sur Windows (développement sous Linux) : à valider à l'installation |
| 🟡 Veille BOAMP réelle | Noms de champs de l'API à confirmer au premier lancement ; l'écran « Sources » affiche l'erreur exacte en cas d'échec |
| ⬜ Facturation électronique (plateforme agréée, Factur-X) | Non développée : obligation de réception depuis le 01/09/2026, d'émission en 2027 (à vérifier) — voir SERVICES_EXTERNES.md |
| ⬜ Envoi d'e-mails depuis le logiciel | Les PDF sont produits ; l'envoi se fait depuis votre messagerie |
| ⬜ OCR des documents scannés | Non développé |
| 🟡 Bibliothèque de départ | Vide volontairement (aucun prix inventé) : à constituer par import ou saisie |

Tests : **171 tests automatisés** (API, calculs, PDF relus, triggers d'immuabilité) + parcours navigateur complet (devis → chantier → heures → acompte → situation → commande → AO), PC et mobile.
